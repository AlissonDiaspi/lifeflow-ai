'use client';
import Link from 'next/link';
import {
  CalendarDays,
  CheckSquare2,
  FileText,
  Inbox,
  Layers3,
  MessageCircle,
  Plus,
  Sparkles,
} from 'lucide-react';
import { useUser } from '@/components/providers';
import {
  Badge,
  Checkmark,
  Empty,
  Failure,
  Panel,
  PanelTitle,
  Skeleton,
  Status,
} from '@/components/ui';
import { dateLabel, useResource, useWrite } from '@/lib/api';
import type { Account, Document, Mail, Task } from '@/lib/types';
export function Dashboard() {
  const user = useUser();
  const tasks = useResource<Task[]>('tasks');
  const documents = useResource<Document[]>('documents');
  const accounts = useResource<Account[]>('integrations/gmail/accounts');
  const account = accounts.data?.find((a) => a.isActive !== false);
  const pending = useResource<Mail[]>(
    account ? `integrations/gmail/accounts/${account.id}/pending?limit=20` : null,
  );
  const write = useWrite(['tasks']);
  const open = tasks.data?.filter((t) => !['DONE', 'CANCELLED'].includes(t.status)) ?? [];
  const done = tasks.data?.filter((t) => t.status === 'DONE').length ?? 0;
  const total = tasks.data?.filter((t) => t.status !== 'CANCELLED').length ?? 0;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const today = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'America/Bahia',
  }).format(new Date());
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">SEU DIA, COM MAIS CLAREZA</div>
          <h1>
            Olá, {user?.name.split(' ')[0]} <span className="muted">— bom ter você aqui.</span>
          </h1>
          <p
            className="muted"
            style={{ marginTop: 9, textTransform: 'capitalize', fontSize: '.875rem' }}
          >
            {today}
          </p>
        </div>
        <Link href="/app/tarefas?nova=1" className="button primary">
          <Plus size={17} /> Nova tarefa
        </Link>
      </div>
      <section className="dashboard-hero">
        <div>
          <div className="eyebrow">UM POUCO DE FOCO FAZ DIFERENÇA</div>
          <h2>
            Menos coisas na cabeça.
            <br />
            <em>Mais espaço para o seu dia.</em>
          </h2>
          <p>
            Comece pelo que importa. Suas tarefas, ideias e compromissos encontram um lugar aqui.
          </p>
          <div className="inline-actions">
            <Link href="/app/tarefas" className="button primary">
              <CheckSquare2 size={16} /> Ver minhas prioridades
            </Link>
            <Link href="/app/chat" className="button ghost">
              <Sparkles size={16} /> Abrir assistente
            </Link>
          </div>
        </div>
        <div className="hero-graphic" aria-hidden="true">
          <Layers3 size={53} strokeWidth={1.2} />
          <i />
        </div>
      </section>
      <div className="stats-grid">
        {[
          {
            title: 'Tarefas em aberto',
            value: tasks.isSuccess ? open.length : '—',
            sub: 'Na página recente · até 50',
            icon: CheckSquare2,
            href: '/app/tarefas',
          },
          {
            title: 'Pendências de e-mail',
            value: account
              ? pending.isSuccess
                ? pending.data.length
                : '—'
              : accounts.isSuccess
                ? '—'
                : '…',
            sub: account ? 'Amostra local · até 20' : 'Conecte sua conta Gmail',
            icon: Inbox,
            href: '/app/emails',
          },
          {
            title: 'Documentos',
            value: documents.isSuccess ? documents.data.length : '—',
            sub: 'Na página recente · até 50',
            icon: FileText,
            href: '/app/documentos',
          },
          {
            title: 'Contas Gmail',
            value: accounts.isSuccess
              ? accounts.data.filter((a) => a.isActive !== false).length
              : '—',
            sub: 'Conexões autorizadas por você',
            icon: Layers3,
            href: '/app/integracoes',
          },
        ].map(({ title, value, sub, icon: Icon, href }) => (
          <Link className="stat-card" href={href} key={title}>
            <div className="stat-top">
              <span>{title}</span>
              <Icon size={19} strokeWidth={1.6} />
            </div>
            <strong>{value}</strong>
            <small>{sub}</small>
          </Link>
        ))}
      </div>
      <div className="dashboard-grid">
        <div className="stack">
          <Panel>
            <PanelTitle title="Seu próximo passo" subtitle="As prioridades da sua lista recente">
              <Link href="/app/tarefas">Ver todas</Link>
            </PanelTitle>
            {tasks.isPending ? (
              <Skeleton />
            ) : tasks.isError ? (
              <Failure error={tasks.error} retry={tasks.refetch} />
            ) : !open.length ? (
              <Empty
                icon={CheckSquare2}
                title="Um começo com espaço livre"
                description="Tire uma ideia da cabeça e transforme no seu próximo passo."
              >
                <Link className="button secondary" href="/app/tarefas?nova=1">
                  <Plus size={16} /> Criar primeira tarefa
                </Link>
              </Empty>
            ) : (
              [...open]
                .sort(
                  (a, b) =>
                    ({ URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 })[a.priority] -
                    { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 }[b.priority],
                )
                .slice(0, 5)
                .map((t) => (
                  <div className="dashboard-task" key={t.id}>
                    <button
                      className="task-check"
                      disabled={write.isPending}
                      aria-label={`Concluir ${t.title}`}
                      onClick={() =>
                        write.mutate({
                          path: `tasks/${t.id}`,
                          method: 'PATCH',
                          data: { version: t.version, status: 'DONE' },
                          success: 'Mais um passo concluído.',
                        })
                      }
                    >
                      <Checkmark checked={false} />
                    </button>
                    <div>
                      <Link href={`/app/tarefas?task=${t.id}`}>
                        <strong>{t.title}</strong>
                      </Link>
                      <small>
                        {t.dueAt ? dateLabel(t.dueAt, true) : 'No seu ritmo'}
                        {t.category ? ` · ${t.category.name}` : ''}
                      </small>
                    </div>
                    <Status value={t.priority} />
                  </div>
                ))
            )}
          </Panel>
          <Panel>
            <PanelTitle
              title="O que merece atenção"
              subtitle="Pendências já identificadas nos seus e-mails"
            >
              <Link href="/app/emails?aba=pendencias">Abrir caixa</Link>
            </PanelTitle>
            {accounts.isError ? (
              <Failure error={accounts.error} retry={accounts.refetch} />
            ) : !account ? (
              <Empty
                icon={Inbox}
                title="Conecte as peças do seu dia"
                description="Traga seu Gmail para acompanhar mensagens e pendências em um só lugar."
              >
                <Link className="button secondary" href="/app/integracoes">
                  Conectar Gmail
                </Link>
              </Empty>
            ) : pending.isPending ? (
              <Skeleton rows={3} />
            ) : pending.isError ? (
              <Failure error={pending.error} retry={pending.refetch} />
            ) : !pending.data.length ? (
              <Empty
                icon={Inbox}
                title="Nenhuma pendência identificada"
                description="A lista considera as mensagens sincronizadas e analisadas, não toda a sua caixa."
              />
            ) : (
              pending.data.slice(0, 4).map((m) => (
                <Link
                  key={m.id}
                  href={`/app/emails?mensagem=${m.id}&conta=${account.id}`}
                  className="list-row"
                >
                  <span className="art-icon blue">
                    <Inbox size={19} />
                  </span>
                  <div className="list-row-main">
                    <strong>{m.subject || 'Sem assunto'}</strong>
                    <p>{m.aiSummary || m.actionDescription || 'Abra a mensagem para revisar.'}</p>
                  </div>
                  {m.deadlineAt && <Badge tone="amber">{dateLabel(m.deadlineAt)}</Badge>}
                </Link>
              ))
            )}
          </Panel>
        </div>
        <div className="stack">
          <Panel>
            <PanelTitle title="Seu ritmo" subtitle="Progresso das tarefas na página recente" />
            <div className="progress-panel">
              <div
                className="progress-ring"
                style={{ '--progress': `${percent}%` } as React.CSSProperties}
              >
                <strong>{tasks.isSuccess ? `${percent}%` : '—'}</strong>
              </div>
              <div>
                <h3>{total ? `${done} de ${total} concluídas` : 'Cada passo conta'}</h3>
                <p>
                  {total
                    ? 'O importante é seguir no seu ritmo.'
                    : 'Suas conquistas vão aparecer aqui.'}
                </p>
              </div>
            </div>
          </Panel>
          <Panel>
            <PanelTitle
              title="O que vamos fazer?"
              subtitle="Caminhos rápidos para organizar o dia"
            />
            <div className="quick-actions">
              {[
                { icon: MessageCircle, title: 'Conversar com a IA', href: '/app/chat' },
                { icon: FileText, title: 'Guardar um documento', href: '/app/documentos' },
                { icon: CalendarDays, title: 'Consultar minha agenda', href: '/app/calendario' },
                { icon: Layers3, title: 'Criar uma rotina', href: '/app/rotinas' },
              ].map(({ icon: Icon, title, href }) => (
                <Link key={href} className="quick-action" href={href}>
                  <Icon size={21} strokeWidth={1.5} />
                  <span>{title}</span>
                </Link>
              ))}
            </div>
          </Panel>
          <div className="panel panel-pad">
            <span className="eyebrow">UM ESPAÇO QUE É SEU</span>
            <h3>Organize com tranquilidade.</h3>
            <p style={{ fontSize: '.875rem', marginTop: 9 }}>
              Você decide o que conectar e o que aprovar. Conteúdo privado não é enviado ao Gemini
              gratuito.
            </p>
            <Link
              href="/app/privacidade"
              className="button ghost"
              style={{ paddingLeft: 0, marginTop: 10 }}
            >
              Conhecer meus controles
            </Link>
          </div>
        </div>
      </div>
    </>
  );
}
