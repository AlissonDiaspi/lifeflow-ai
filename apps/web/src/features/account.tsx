'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bell,
  Brain,
  CalendarDays,
  Check,
  CheckSquare2,
  Clock3,
  Inbox,
  Laptop,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  Workflow,
} from 'lucide-react';
import { useAI, useUser } from '@/components/providers';
import {
  Badge,
  Button,
  Confirm,
  Empty,
  Failure,
  Field,
  Modal,
  PageHeading,
  Panel,
  PanelTitle,
  Skeleton,
} from '@/components/ui';
import { dateLabel, responseError, useResource, useWrite } from '@/lib/api';
import type { Account, Calendar, Notice, Session } from '@/lib/types';
import { Toggle } from './knowledge';
export function Integrations() {
  const gmail = useResource<Account[]>('integrations/gmail/accounts');
  const calendar = useResource<Account[]>('integrations/calendar/accounts');
  const collections = useResource<Calendar[]>('calendar/calendars');
  const [connecting, setConnecting] = useState<string | null>(null);
  const [popup, setPopup] = useState<Window | null>(null);
  const [revocation, setRevocation] = useState('');
  const write = useWrite<Record<string, unknown>>(['integrations', 'calendar']);
  const ai = useAI();
  const cache = useQueryClient();
  useEffect(() => {
    if (!popup) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (popup.closed) {
        setPopup(null);
        void cache.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === 'resource' &&
            typeof q.queryKey[1] === 'string' &&
            (q.queryKey[1].startsWith('integrations/') || q.queryKey[1] === 'calendar/calendars'),
        });
        clearInterval(timer);
      } else if (Date.now() - started > 180000) {
        setPopup(null);
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [popup, cache]);
  async function connect(provider: string) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    setConnecting(provider);
    try {
      const result = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      if (!result.ok) throw await responseError(result);
      const data = (await result.json()) as { url: string };
      if (tab) {
        tab.location.href = data.url;
        setPopup(tab);
      } else window.location.assign(data.url);
      toast.info('Autorize no Google. Ao ver a confirmação, feche a janela e atualize as contas.');
    } catch (e) {
      tab?.close();
      toast.error((e as Error).message);
    } finally {
      setConnecting(null);
    }
  }
  async function disconnect(provider: string, id: string) {
    const r = await write.mutateAsync({
      path: `integrations/${provider}/accounts/${id}`,
      method: 'DELETE',
      success: 'Conexão local removida.',
    });
    setRevocation(
      r.googleRevocation === 'completed'
        ? 'A revogação no Google foi confirmada.'
        : r.googleRevocation === 'not_requested_shared_google_grant'
          ? 'O acesso desta integração foi removido. O consentimento Google compartilhado com outra integração foi preservado.'
          : 'O acesso local foi removido. A revogação remota não foi confirmada; revise as permissões na sua conta Google.',
    );
  }
  return (
    <>
      <PageHeading
        eyebrow="CONECTE O QUE FAZ SENTIDO"
        title="Integrações"
        description="Seu espaço fica mais útil com as conexões que você escolhe."
      >
        <Button
          variant="secondary"
          onClick={() => {
            void gmail.refetch();
            void calendar.refetch();
            void collections.refetch();
          }}
        >
          <RefreshCw size={16} /> Atualizar contas
        </Button>
      </PageHeading>
      {revocation && <div className="success-box">{revocation}</div>}
      <div className="settings-grid">
        {[
          {
            provider: 'gmail',
            title: 'Gmail',
            text: 'Consulte mensagens sincronizadas, acompanhe pendências e prepare rascunhos. Você aprova cada envio.',
            icon: Inbox,
            color: 'blue',
            resource: gmail,
          },
          {
            provider: 'calendar',
            title: 'Google Calendar',
            text: 'Veja seus compromissos, encontre horários e revise propostas antes de gravar no Google.',
            icon: CalendarDays,
            color: 'amber',
            resource: calendar,
          },
        ].map(({ provider, title, text, icon: Icon, color, resource }) => (
          <section className="integration-card" key={provider}>
            <div className="integration-head">
              <span className={`art-icon ${color}`}>
                <Icon size={26} />
              </span>
              <Badge tone={resource.data?.some((a) => a.isActive !== false) ? 'green' : 'neutral'}>
                {resource.data?.some((a) => a.isActive !== false) ? 'Conectado' : 'Não conectado'}
              </Badge>
            </div>
            <h2>{title}</h2>
            <p>{text}</p>
            {resource.isPending ? (
              <Skeleton rows={1} />
            ) : resource.isError ? (
              <Failure error={resource.error} retry={resource.refetch} />
            ) : (
              resource.data
                .filter((a) => a.isActive !== false)
                .map((a) => (
                  <div className="integration-account" key={a.id}>
                    <Check size={16} style={{ color: 'var(--accent)' }} />
                    <div>
                      <strong>{a.email}</strong>
                      <small>Conta autorizada</small>
                    </div>
                    <Confirm
                      title={`Desconectar ${title}?`}
                      description="O acesso local será removido. Uma permissão Google compartilhada com outra integração pode ser preservada."
                      busy={write.isPending}
                      onConfirm={() => disconnect(provider, a.id)}
                    >
                      <Button variant="ghost" aria-label={`Desconectar ${a.email}`}>
                        <Unplug size={16} />
                      </Button>
                    </Confirm>
                  </div>
                ))
            )}
            <Button
              variant="secondary"
              busy={connecting === provider}
              disabled={connecting !== null}
              onClick={() => void connect(provider)}
            >
              <Plug size={16} /> Conectar {title}
            </Button>
            <p style={{ fontSize: '.75rem' }}>
              A autorização abre no Google. Ao concluir, feche a janela de confirmação e atualize as
              contas aqui.
            </p>
            {provider === 'calendar' &&
              resource.data
                ?.filter((a) => a.isActive !== false)
                .map((a) => (
                  <Button
                    key={a.id}
                    variant="ghost"
                    busy={write.isPending}
                    onClick={() =>
                      write.mutate({
                        path: `calendar/accounts/${a.id}/calendars/refresh`,
                        success: 'Lista de calendários atualizada.',
                      })
                    }
                  >
                    <RefreshCw size={15} /> Buscar calendários de {a.email}
                  </Button>
                ))}
          </section>
        ))}
      </div>
      <div className="two-col" style={{ marginTop: 22 }}>
        <Panel className="panel-pad">
          <PanelTitle
            title="Calendários no planejamento"
            subtitle="A seleção define quais agendas entram nas consultas de disponibilidade."
          />
          {collections.isPending ? (
            <Skeleton rows={2} />
          ) : collections.isError ? (
            <Failure error={collections.error} retry={collections.refetch} />
          ) : !collections.data.length ? (
            <p className="muted" style={{ fontSize: '.875rem' }}>
              Conecte o Calendar e use “Buscar calendários” para carregar suas agendas.
            </p>
          ) : (
            collections.data.map((c) => (
              <div className="toggle-row" key={c.id}>
                <div>
                  <strong>{c.summary}</strong>
                  <p>
                    {c.timezone} · {c.primary ? 'Principal' : 'Adicional'}
                  </p>
                </div>
                <Toggle
                  label={`Incluir ${c.summary} no planejamento`}
                  checked={c.enabled}
                  disabled={write.isPending}
                  onChange={(enabled) =>
                    write.mutate({
                      path: `calendar/calendars/${c.id}`,
                      method: 'PATCH',
                      data: { enabled },
                      success: 'Seleção atualizada.',
                    })
                  }
                />
              </div>
            ))
          )}
        </Panel>
        <Panel className="panel-pad">
          <PanelTitle
            title="Gemini"
            subtitle="A modalidade configurada define quais dados podem ser processados."
          />
          <div className="inline-actions" style={{ marginBottom: 16 }}>
            <span className="art-icon green">
              <Sparkles size={24} />
            </span>
            <Badge tone={ai.allowed ? 'green' : 'neutral'}>
              {ai.allowed ? 'Processamento privado habilitado' : 'Conteúdo privado bloqueado'}
            </Badge>
          </div>
          <p style={{ fontSize: '.9375rem', lineHeight: 1.8 }}>
            A modalidade gratuita confirmada não recebe seus e-mails, documentos, memórias ou
            conversas privadas. Busca textual, organização local e rascunhos manuais continuam
            disponíveis.
          </p>
          <p style={{ fontSize: '.8125rem', marginTop: 14 }}>
            O limite configurado continua em 20 requisições por dia. Esta tela não consulta o modelo
            e não ativa cobrança.
          </p>
          <Link
            href="/app/privacidade"
            className="button ghost"
            style={{ marginTop: 15, paddingLeft: 0 }}
          >
            Entender meus controles
          </Link>
        </Panel>
      </div>
    </>
  );
}
export function Onboarding() {
  const user = useUser();
  const gmail = useResource<Account[]>('integrations/gmail/accounts');
  const calendar = useResource<Account[]>('integrations/calendar/accounts');
  return (
    <div className="onboarding">
      <div className="onboarding-head">
        <span className="art-icon green">
          <LayersIcon />
        </span>
        <span className="eyebrow">O SEU ESPAÇO COMEÇA COM VOCÊ</span>
        <h1>Bem-vindo, {user?.name.split(' ')[0]}.</h1>
        <p>
          Você não precisa organizar tudo agora. Conecte uma coisa, crie um primeiro passo e
          encontre seu ritmo.
        </p>
      </div>
      <Panel>
        {[
          {
            icon: Inbox,
            title: 'Traga sua caixa de entrada',
            text: 'Conecte o Gmail com autorização da sua conta.',
            href: '/app/integracoes',
            done: !!gmail.data?.some((a) => a.isActive !== false),
            button: 'Conectar Gmail',
          },
          {
            icon: CalendarDays,
            title: 'Encontre espaço no seu tempo',
            text: 'Conecte o Calendar e escolha as agendas do planejamento.',
            href: '/app/integracoes',
            done: !!calendar.data?.some((a) => a.isActive !== false),
            button: 'Conectar agenda',
          },
          {
            icon: CheckSquare2,
            title: 'Escolha um próximo passo',
            text: 'Comece com uma tarefa pequena e clara.',
            href: '/app/tarefas?nova=1',
            done: false,
            button: 'Criar uma tarefa',
          },
          {
            icon: ShieldCheck,
            title: 'Defina seus limites',
            text: 'Revise privacidade, memórias e sessões da sua conta.',
            href: '/app/privacidade',
            done: false,
            button: 'Revisar controles',
          },
        ].map(({ icon: Icon, title, text, href, done, button }) => (
          <div className="onboarding-step" key={title}>
            <span className={`art-icon ${done ? 'green' : 'blue'}`}>
              {done ? <Check size={24} /> : <Icon size={24} />}
            </span>
            <div>
              <h2>{title}</h2>
              <p>{text}</p>
            </div>
            <Link href={href} className="button secondary">
              {done ? 'Gerenciar conexão' : button}
            </Link>
          </div>
        ))}
      </Panel>
      <div className="onboarding-footer">
        <Link href="/app" className="button primary">
          Ir para meu espaço
        </Link>
      </div>
    </div>
  );
}
function LayersIcon() {
  return <Sparkles size={30} strokeWidth={1.4} />;
}
type Productivity = {
  timezone: string;
  workStart: string;
  workEnd: string;
  workdays: number[];
  dailyMinutes: number;
};
function ProductivityForm({ settings }: { settings: Productivity }) {
  const write = useWrite(['tasks/settings']);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          await write.mutateAsync({
            path: 'tasks/settings',
            method: 'PATCH',
            data: {
              timezone: String(f.get('timezone')),
              workStart: String(f.get('workStart')),
              workEnd: String(f.get('workEnd')),
              dailyMinutes: Number(f.get('dailyMinutes')),
              workdays: f.getAll('workdays').map(Number),
            },
            success: 'Preferências de produtividade salvas.',
          });
        } catch {
          /* Preserve values. */
        }
      }}
    >
      <Field label="Fuso horário">
        <input name="timezone" required maxLength={80} defaultValue={settings.timezone} />
      </Field>
      <div className="field-row">
        <Field label="Início do dia de trabalho">
          <input name="workStart" type="time" required defaultValue={settings.workStart} />
        </Field>
        <Field label="Fim do dia de trabalho">
          <input name="workEnd" type="time" required defaultValue={settings.workEnd} />
        </Field>
      </div>
      <Field label="Capacidade diária (minutos)">
        <input
          name="dailyMinutes"
          type="number"
          min={15}
          max={720}
          required
          defaultValue={settings.dailyMinutes}
        />
      </Field>
      <fieldset style={{ border: 0, padding: 0, marginBottom: 20 }}>
        <legend style={{ fontSize: '.875rem', fontWeight: 600 }}>Dias de trabalho</legend>
        <div className="inline-actions">
          {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((day, i) => (
            <label
              key={day}
              className="checkbox-label"
              style={{ fontSize: '.8125rem', marginBlock: 10 }}
            >
              <input
                name="workdays"
                type="checkbox"
                value={i}
                defaultChecked={settings.workdays.includes(i)}
              />
              {day}
            </label>
          ))}
        </div>
      </fieldset>
      <Button type="submit" busy={write.isPending}>
        Salvar preferências
      </Button>
    </form>
  );
}
export function Settings() {
  const user = useUser();
  const { theme, setTheme } = useTheme();
  const settings = useResource<Productivity>('tasks/settings');
  return (
    <>
      <PageHeading
        eyebrow="DO SEU JEITO"
        title="Configurações"
        description="Ajuste seu espaço ao ritmo da sua vida."
      />
      <div className="settings-grid">
        <div className="stack">
          <Panel className="panel-pad">
            <PanelTitle title="Sua conta" subtitle="Informações da conta autenticada." />
            <Field label="Nome">
              <input readOnly value={user?.name ?? ''} />
            </Field>
            <Field label="E-mail">
              <input readOnly value={user?.email ?? ''} />
            </Field>
            <p className="muted" style={{ fontSize: '.8125rem' }}>
              O backend atual não oferece edição de perfil ou recuperação de senha. Seus dados de
              acesso não são alterados por esta tela.
            </p>
            <Link href="/app/privacidade" className="button secondary" style={{ marginTop: 18 }}>
              <ShieldCheck size={16} /> Gerenciar sessões e privacidade
            </Link>
          </Panel>
          <Panel className="panel-pad">
            <PanelTitle title="Aparência" subtitle="Uma tela confortável para o seu momento." />
            <Field label="Tema">
              <select value={theme ?? 'light'} onChange={(e) => setTheme(e.target.value)}>
                <option value="light">Claro</option>
                <option value="dark">Escuro</option>
                <option value="system">Acompanhar o sistema</option>
              </select>
            </Field>
            <p style={{ fontSize: '.8125rem' }}>
              A preferência de tema é guardada neste navegador. Conteúdo privado e credenciais não
              são armazenados junto dela.
            </p>
          </Panel>
        </div>
        <Panel className="panel-pad">
          <PanelTitle
            title="Seu ritmo de trabalho"
            subtitle="Essas preferências orientam o planejamento determinístico."
          />
          {settings.isPending ? (
            <Skeleton />
          ) : settings.isError ? (
            <Failure error={settings.error} retry={settings.refetch} />
          ) : (
            <ProductivityForm key={JSON.stringify(settings.data)} settings={settings.data} />
          )}
        </Panel>
      </div>
    </>
  );
}
export function Privacy() {
  const user = useUser();
  const sessions = useResource<Session[]>('account/sessions');
  const [erase, setErase] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const write = useWrite(['account/sessions']);
  const router = useRouter();
  const cache = useQueryClient();
  const [receipt, setReceipt] = useState<string | null>(null);
  return (
    <>
      <PageHeading
        eyebrow="CLAREZA SOBRE OS SEUS DADOS"
        title="Privacidade e controle"
        description="Conexões, sessões e exclusão. Sem decisões escondidas."
      />
      <div className="privacy-grid">
        <div className="stack">
          <Panel className="panel-pad privacy-copy">
            <PanelTitle title="Seu espaço, suas escolhas" />
            <h3>O que fica no LifeFlow</h3>
            <p>
              Mensagens sincronizadas, documentos, tarefas, memórias e histórico são guardados pelo
              backend, com acesso vinculado à sua conta. A interface não salva esses conteúdos em
              localStorage.
            </p>
            <h3>O que vai para a IA</h3>
            <p>
              Na modalidade gratuita confirmada do Gemini, o envio de conteúdo privado está
              bloqueado. Isso inclui gerar novos resumos, respostas e embeddings privados.
            </p>
            <h3>Ações que pedem confirmação</h3>
            <p>
              Rascunhos não são envios. E-mails e alterações no Calendar precisam de aprovação
              explícita. Falhas sem confirmação devem ser consultadas antes de repetir.
            </p>
            <div className="inline-actions">
              <Link href="/app/integracoes" className="button secondary">
                <Plug size={16} /> Gerenciar conexões
              </Link>
              <Link href="/app/memorias" className="button secondary">
                <Brain size={16} /> Revisar memórias
              </Link>
            </div>
          </Panel>
          <Panel className="panel-pad danger-zone">
            <PanelTitle
              title="Excluir minha conta"
              subtitle="Requer sua senha e confirmação explícita."
            />
            <p style={{ fontSize: '.875rem', marginBottom: 18 }}>
              A conta fica inacessível imediatamente. Após uma janela de segurança, o worker remove
              dados locais, arquivos e checkpoints. Eventos e mensagens já enviados no Google não
              são apagados.
            </p>
            <Button variant="danger" onClick={() => setErase(true)}>
              <Trash2 size={16} /> Solicitar exclusão
            </Button>
          </Panel>
        </div>
        <Panel className="panel-pad">
          <PanelTitle title="Sessões ativas" subtitle="Revogue acessos que você não reconhece.">
            <Button
              variant="ghost"
              onClick={() => void sessions.refetch()}
              aria-label="Atualizar sessões"
            >
              <RefreshCw size={16} />
            </Button>
          </PanelTitle>
          {sessions.isPending ? (
            <Skeleton rows={2} />
          ) : sessions.isError ? (
            <Failure error={sessions.error} retry={sessions.refetch} />
          ) : (
            sessions.data.map((s, i) => (
              <div className="session-row" key={s.id}>
                <Laptop size={23} color="var(--muted)" />
                <div>
                  <strong>{s.id === user?.sessionId ? 'Esta sessão' : `Sessão ${i + 1}`}</strong>
                  <p>
                    Iniciada em {dateLabel(s.createdAt, true)}
                    <br />
                    Expira em {dateLabel(s.expiresAt, true)}
                  </p>
                </div>
                <Confirm
                  title={
                    s.id === user?.sessionId ? 'Encerrar esta sessão?' : 'Revogar esta sessão?'
                  }
                  description="Este acesso será invalidado. Se for sua sessão atual, você precisará entrar novamente."
                  busy={write.isPending}
                  onConfirm={async () => {
                    await write.mutateAsync({
                      path: `account/sessions/${s.id}`,
                      method: 'DELETE',
                      success: 'Sessão revogada.',
                    });
                    if (s.id === user?.sessionId) {
                      cache.clear();
                      router.replace('/login');
                    }
                  }}
                >
                  <Button variant="ghost">Revogar</Button>
                </Confirm>
              </div>
            ))
          )}
        </Panel>
      </div>
      <Modal
        open={erase}
        onOpenChange={(v) => {
          if (!write.isPending) setErase(v);
        }}
        title={receipt ? 'Exclusão solicitada' : 'Você quer excluir sua conta?'}
        description={
          receipt
            ? 'O acesso foi desativado. A limpeza de dados é assíncrona.'
            : 'Esta operação não pode ser desfeita pelo frontend.'
        }
      >
        {receipt ? (
          <>
            <div className="success-box">Solicitação recebida. Referência: {receipt}</div>
            <p>
              O processamento depende do worker de privacidade. A revogação remota no Google pode
              não ser confirmada; você também pode revisar os acessos na sua conta Google.
            </p>
            <Button
              style={{ marginTop: 20 }}
              onClick={() => {
                cache.clear();
                router.replace('/login');
                router.refresh();
              }}
            >
              Voltar ao login
            </Button>
          </>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const result = await write.mutateAsync({
                  path: 'account/deletion',
                  data: { password, confirmation: 'DELETE_MY_ACCOUNT' },
                });
                setPassword('');
                setConfirmation('');
                setReceipt(String(result.deletionRequestId ?? 'recebida'));
                sessionStorage.setItem(
                  'lf-deletion-receipt',
                  String(result.deletionRequestId ?? 'recebida'),
                );
                router.replace('/conta-excluida');
              } catch {
                /* No automatic deletion retry. */
              }
            }}
          >
            <p className="warning-box">
              A conta será desativada agora. Conteúdo local entra na fila de exclusão. Operações
              externas em andamento podem impedir a solicitação.
            </p>
            <Field label="Sua senha atual">
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <Field label="Digite EXCLUIR MINHA CONTA">
              <input
                required
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                autoComplete="off"
              />
            </Field>
            <div className="form-actions">
              <Button variant="secondary" type="button" onClick={() => setErase(false)}>
                Manter minha conta
              </Button>
              <Button
                variant="danger"
                type="submit"
                disabled={confirmation !== 'EXCLUIR MINHA CONTA'}
                busy={write.isPending}
              >
                Excluir minha conta e dados
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
export function Notifications() {
  const tasks = useResource<Notice[]>('tasks/notifications');
  const automations = useResource<Notice[]>('automations/notifications');
  const [filter, setFilter] = useState('all');
  const write = useWrite(['tasks/notifications', 'automations/notifications']);
  const rows = [
    ...(tasks.data ?? []).map((n) => ({ ...n, source: 'tasks' })),
    ...(automations.data ?? []).map((n) => ({ ...n, source: 'automations' })),
  ]
    .filter((n) => filter !== 'unread' || !n.readAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <>
      <PageHeading
        eyebrow="O QUE MERECE UM OLHAR"
        title="Notificações"
        description="Lembretes e resultados para você acompanhar sem perder o contexto."
      >
        <Button
          variant="secondary"
          onClick={() => {
            void tasks.refetch();
            void automations.refetch();
          }}
        >
          <RefreshCw size={16} /> Atualizar
        </Button>
      </PageHeading>
      <div className="tabs" role="tablist" aria-label="Notificações">
        <button
          role="tab"
          aria-selected={filter === 'all'}
          className={`tab ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          Todas
        </button>
        <button
          role="tab"
          aria-selected={filter === 'unread'}
          className={`tab ${filter === 'unread' ? 'active' : ''}`}
          onClick={() => setFilter('unread')}
        >
          Não lidas
        </button>
      </div>
      {tasks.isPending || automations.isPending ? (
        <Panel>
          <Skeleton />
        </Panel>
      ) : (
        <>
          {tasks.isError && <Failure error={tasks.error} retry={tasks.refetch} />}{' '}
          {automations.isError && <Failure error={automations.error} retry={automations.refetch} />}
          <Panel>
            {!rows.length ? (
              <Empty
                icon={Bell}
                title="Um pouco de silêncio também faz bem"
                description="Seus lembretes e resultados de automações vão aparecer aqui."
              />
            ) : (
              rows.map((n) => (
                <article className={`notice ${n.readAt ? '' : 'unread'}`} key={n.source + n.id}>
                  <span className={`art-icon ${n.source === 'tasks' ? 'amber' : 'green'}`}>
                    {n.source === 'tasks' ? <Clock3 size={22} /> : <Workflow size={22} />}
                  </span>
                  <div>
                    <h3>
                      {n.task?.title ??
                        n.title ??
                        (n.kind === 'APPROVAL_REQUIRED'
                          ? 'Uma sugestão precisa de você'
                          : 'Atualização da automação')}
                    </h3>
                    <p>
                      {n.task?.dueAt
                        ? `Prazo: ${dateLabel(n.task.dueAt, true)}`
                        : (n.body ??
                          n.message ??
                          'Abra o histórico para consultar o resultado e as referências.')}
                    </p>
                    <small>{dateLabel(n.createdAt, true)}</small>
                    <div className="inline-actions" style={{ marginTop: 10 }}>
                      <Link
                        className="button ghost"
                        href={
                          n.source === 'tasks'
                            ? `/app/tarefas?task=${n.task?.id ?? ''}`
                            : '/app/automacoes'
                        }
                      >
                        Ver contexto
                      </Link>
                    </div>
                  </div>
                  {!n.readAt && (
                    <Button
                      variant="ghost"
                      busy={write.isPending}
                      onClick={() =>
                        write.mutate({
                          path: `${n.source}/notifications/${n.id}/read`,
                          method: 'PATCH',
                          success: 'Marcada como lida.',
                        })
                      }
                    >
                      <Check size={16} /> Marcar como lida
                    </Button>
                  )}
                </article>
              ))
            )}
          </Panel>
        </>
      )}
    </>
  );
}
