import { api } from './api';
import type { Account, Mail, Memory, SearchHit, Task } from './types';

const examples = {
  plan: [
    'planeje meu dia',
    'planejamento agenda calendario horarios compromissos',
    'organize minha rotina',
    'monte um plano',
    'o que fazer hoje',
    'organizar dia amanha',
    'planejar tarefas emails dia',
  ],
  mail: [
    'emails gmail correio inbox',
    'mensagens recentes',
    'caixa entrada',
    'exige atencao responder',
  ],
  tasks: ['tarefas pendentes', 'proximas atividades', 'pendencias afazeres'],
  documents: ['documentos arquivos pdf', 'encontre trecho documento'],
  memories: ['memorias preferencias', 'lembra sobre mim', 'memoria'],
};
type Intent = keyof typeof examples;
const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/e-mails?/g, 'emails');
function tokens(s: string) {
  return new Set(
    (normalize(s).match(/[a-z]+/g) ?? [])
      .filter(
        (w) =>
          w.length > 2 &&
          !['meu', 'minha', 'meus', 'minhas', 'que', 'com', 'para', 'sobre', 'uma', 'nos'].includes(
            w,
          ),
      )
      .map((w) => w.slice(0, 5)),
  );
}
// Nearest example using cosine similarity on binary word features.
export function intent(input: string) {
  // Quoted search terms are content, even when they name a different source.
  const words = tokens(input.replace(/["“][^"”]*["”]/g, ''));
  let best: Intent | undefined;
  let score = 0;
  for (const key of Object.keys(examples) as Intent[]) {
    for (const phrase of examples[key]) {
      const sample = tokens(phrase);
      const similarity =
        [...sample].filter((w) => words.has(w)).length / Math.sqrt(sample.size * words.size);
      if (similarity > score) {
        best = key;
        score = similarity;
      }
    }
  }
  return best;
}

export function targetDay(input: string, timeZone: string, now = new Date()) {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
  const day = new Date(date + 'T00:00:00Z');
  const phrase = normalize(input);
  day.setUTCDate(
    day.getUTCDate() +
      (phrase.includes('depois de amanha') ? 2 : phrase.includes('amanha') ? 1 : 0),
  );
  return day.toISOString().slice(0, 10);
}

export type LocalAnswer = {
  title: string;
  lines?: string[];
  plan?: unknown;
  links?: { href: string; label: string }[];
};
function scoreMail(m: Mail) {
  return (
    Number(!!m.requiresReply) * 4 +
    Number(!!m.deadlineAt) * 3 +
    Number(['URGENT', 'HIGH'].includes(m.priority ?? '')) * 2 +
    Number(/prazo|urgente|vencimento|responda|confirmar/i.test(m.subject ?? ''))
  );
}
async function inbox() {
  const accounts = await api<Account[]>('integrations/gmail/accounts');
  const account = accounts.find((a) => a.isActive !== false);
  if (!account) return [];
  const { items } = await api<{ items: Mail[] }>(
    'integrations/gmail/accounts/' + account.id + '/local/messages?limit=20',
  );
  return items
    .sort((a, b) => scoreMail(b) - scoreMail(a))
    .slice(0, 4)
    .map((m) => ({
      label: (scoreMail(m) ? 'Revisar · ' : '') + (m.subject || 'Sem assunto'),
      href: '/app/emails?conta=' + account.id + '&mensagem=' + m.id,
    }));
}
export async function askLocal(input: string): Promise<LocalAnswer> {
  const kind = intent(input);
  if (kind === 'plan') {
    const { timezone } = await api<{ timezone: string }>('tasks/settings');
    const day = targetDay(input, timezone);
    const [plan, links] = await Promise.all([
      api<{
        sources: { calendar: { errorCode?: string } };
        emailDeadlines: unknown[];
        plan: { days: { slots: { title: string }[] }[] };
      }>('assistant/plan', { method: 'POST', data: { day } }),
      inbox().catch(() => null),
    ]);
    const first = plan.plan.days[0]?.slots[0];
    const lines = [
      first
        ? 'Comece por ' + first.title + '.'
        : 'Não há blocos de tarefas alocados para esse dia.',
    ];
    if (plan.sources.calendar.errorCode === 'CALENDAR_RECONNECT_REQUIRED')
      lines.push('Reconecte o Google Calendar em Integrações para conferir os horários.');
    if (plan.emailDeadlines.length)
      lines.push(
        'Confira os prazos abaixo. Se algum ainda estiver pendente, defina a próxima ação antes de abrir os demais e-mails.',
      );
    if (links === null) lines.push('A consulta aos e-mails recentes falhou.');
    else if (links.length)
      lines.push(
        'Reserve 10 minutos para revisar estas mensagens recentes, se houver tempo livre.',
      );
    return {
      title: 'Seu plano para ' + day.split('-').reverse().join('/'),
      lines,
      plan,
      links: links ?? [],
    };
  }
  if (kind === 'mail') {
    const links = await inbox();
    return {
      title: links.length
        ? 'Para revisar entre os últimos 20 e-mails sincronizados'
        : 'Conecte ou sincronize o Gmail para ver mensagens.',
      links,
    };
  }
  if (kind === 'tasks') {
    const tasks = (
      await Promise.all(
        ['IN_PROGRESS', 'TODO'].map((status) => api<Task[]>('tasks?offset=0&status=' + status)),
      )
    )
      .flat()
      .sort((a, b) => (a.dueAt ?? 'z').localeCompare(b.dueAt ?? 'z'));
    return {
      title: tasks.length ? 'Próximas tarefas abertas' : 'Nenhuma tarefa aberta encontrada.',
      links: tasks.slice(0, 8).map((t) => ({ label: t.title, href: '/app/tarefas?task=' + t.id })),
    };
  }
  if (kind === 'documents' || kind === 'memories') {
    const query = (
      input.match(/["“]([^"”]+)["”]/)?.[1] ??
      input.split(/\s(?:sobre|por|contendo)\s/i)[1] ??
      ''
    ).trim();
    if (query.length < 2)
      return {
        title: 'Qual termo devo procurar?',
        lines: ['Use aspas, por exemplo, documentos "projeto" ou memórias "viagem".'],
      };
    const hits = await api<(SearchHit & Partial<Memory>)[]>(kind + '/search', {
      method: 'POST',
      data: { query, mode: 'text' },
    });
    return {
      title: hits.length ? 'Trechos encontrados' : 'Nenhum resultado para esse termo.',
      lines: hits
        .slice(0, 5)
        .map((h) => (h.content || h.text || h.snippet || h.title || '').slice(0, 450)),
    };
  }
  return {
    title: 'Posso organizar seu dia, listar tarefas e e-mails ou buscar em documentos e memórias.',
    lines: ['Experimente “Planeje meu dia” ou “Quais são minhas próximas tarefas?”.'],
  };
}
