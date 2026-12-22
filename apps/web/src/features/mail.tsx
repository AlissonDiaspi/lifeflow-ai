'use client';
import Link from 'next/link';
import { toast } from 'sonner';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FilePenLine,
  Inbox,
  Mail as MailIcon,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Sparkles,
} from 'lucide-react';
import { useAI } from '@/components/providers';
import { DigestResult } from '@/components/results';
import {
  Badge,
  Button,
  Empty,
  Failure,
  Field,
  Modal,
  PageHeading,
  Pagination,
  Panel,
  SearchBox,
  Skeleton,
  Status,
  label,
} from '@/components/ui';
import { dateLabel, query, useResource, useWrite } from '@/lib/api';
import type { Account, Approval, Draft, Mail } from '@/lib/types';

export function DraftComposer({
  accountId,
  draft,
  reply,
  close,
}: {
  accountId: string;
  draft?: Draft;
  reply?: Mail;
  close: () => void;
}) {
  const [saved, setSaved] = useState<Draft | undefined>(draft);
  const [to, setTo] = useState(draft?.toAddress ?? reply?.fromAddress ?? '');
  const [subject, setSubject] = useState(
    draft?.subject ?? (reply ? `Re: ${reply.subject ?? ''}` : ''),
  );
  const [body, setBody] = useState(draft?.body ?? '');
  const [review, setReview] = useState(false);
  const router = useRouter();
  const write = useWrite<Draft>(['integrations/gmail']);
  const approval = useWrite<{ conversationId: string; pendingApproval: Approval }>(['chat']);
  const generated = useWrite<Draft>(['integrations/gmail']);
  const ai = useAI();
  const [instructions, setInstructions] = useState('');
  const locked = !!saved && saved.status !== 'DRAFT';
  const dirty =
    !saved || saved.toAddress !== to || saved.subject !== subject || saved.body !== body;
  async function save() {
    const result = await write.mutateAsync({
      path: saved
        ? `integrations/gmail/drafts/${saved.id}`
        : `integrations/gmail/accounts/${accountId}/drafts`,
      method: saved ? 'PATCH' : 'POST',
      data: {
        toAddress: to.trim(),
        subject: subject.trim(),
        body,
        ...(reply?.id || saved?.replyToMessageId
          ? { replyToMessageId: reply?.id ?? saved?.replyToMessageId }
          : {}),
      },
      success: 'Rascunho salvo. Nenhum e-mail enviado.',
    });
    setSaved(result);
    return result;
  }
  return (
    <>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await save();
          } catch {
            /* Keep draft edits. */
          }
        }}
      >
        <Field label="Para">
          <input
            type="email"
            required
            maxLength={320}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            disabled={locked}
            placeholder="destinatario@exemplo.com"
          />
        </Field>
        <Field label="Assunto">
          <input
            required
            maxLength={300}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            disabled={locked}
          />
        </Field>
        <Field label="Mensagem">
          <textarea
            rows={9}
            required
            maxLength={20000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={locked}
            placeholder="Escreva sua mensagem. Ela só será enviada após sua aprovação explícita."
          />
        </Field>
        {reply && !locked && (
          <>
            <Field label="Orientações para a IA (opcional)">
              <input
                maxLength={2000}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                disabled={!ai.allowed}
                placeholder="Ex.: responda de forma breve e cordial"
              />
            </Field>
            <Button
              type="button"
              variant="ghost"
              disabled={!ai.allowed}
              busy={generated.isPending}
              onClick={async () => {
                try {
                  const d = await generated.mutateAsync({
                    path: `integrations/gmail/accounts/${accountId}/drafts/generate`,
                    data: { messageId: reply.id, instructions },
                  });
                  setSaved(d);
                  setTo(d.toAddress);
                  setSubject(d.subject);
                  setBody(d.body);
                } catch {
                  /* Error toast. */
                }
              }}
            >
              <Sparkles size={16} /> Gerar rascunho com IA
            </Button>
            {!ai.allowed && (
              <p className="muted" style={{ fontSize: '.75rem', marginTop: 8 }}>
                Geração privada indisponível no Gemini gratuito. Você pode escrever normalmente.
              </p>
            )}
          </>
        )}
        <div className="form-actions">
          <Button variant="secondary" type="button" onClick={close}>
            Fechar
          </Button>
          {!locked && (
            <>
              <Button variant="secondary" type="submit" busy={write.isPending}>
                Salvar rascunho
              </Button>
              <Button
                type="button"
                disabled={!saved || dirty || write.isPending}
                onClick={() => setReview(true)}
              >
                Revisar para aprovação
              </Button>
            </>
          )}
        </div>
        {saved && (
          <p className="muted" style={{ fontSize: '.75rem', marginTop: 12 }}>
            Estado: <Status value={saved.status} />
            {dirty && !locked ? ' · Há alterações não salvas.' : ''}
          </p>
        )}
      </form>
      {saved && ['UNKNOWN', 'SENDING'].includes(saved.status) && (
        <div style={{ marginTop: 18 }}>
          <p className="warning-box">
            O envio ainda não tem confirmação. Consulte o provedor antes de qualquer nova tentativa.
          </p>
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                setSaved(
                  await write.mutateAsync({
                    path: `integrations/gmail/drafts/${saved.id}/reconcile`,
                  }),
                );
              } catch {
                /* No blind resend. */
              }
            }}
            busy={write.isPending}
          >
            Consultar confirmação do envio
          </Button>
        </div>
      )}
      <Modal
        open={review}
        onOpenChange={setReview}
        title="Revise o rascunho"
        description="Esta etapa cria um pedido de aprovação. Ainda não envia o e-mail."
      >
        <div className="compose-preview">
          <small>Para: {to}</small>
          <h3>{subject}</h3>
          <p>{body}</p>
        </div>
        <div className="warning-box">
          Depois de criar o pedido, você confirmará o envio na área de aprovações. O conteúdo
          aprovado precisa corresponder ao rascunho.
        </div>
        <div className="form-actions">
          <Button variant="secondary" onClick={() => setReview(false)}>
            Voltar à edição
          </Button>
          <Button
            busy={approval.isPending}
            onClick={async () => {
              if (!saved) return;
              try {
                await approval.mutateAsync({
                  path: `integrations/gmail/drafts/${saved.id}/request-approval`,
                  success: 'Pedido criado. Revise e aprove para enviar.',
                });
                close();
                router.push('/app/aprovacoes');
              } catch {
                /* Stay in review. */
              }
            }}
          >
            Criar pedido de aprovação
          </Button>
        </div>
      </Modal>
    </>
  );
}

function MessageReader({
  accountId,
  messageId,
  clear,
  compose,
}: {
  accountId: string;
  messageId: string;
  clear: () => void;
  compose: (mail: Mail) => void;
}) {
  const message = useResource<Mail>(
    `integrations/gmail/accounts/${accountId}/local/messages/${messageId}`,
  );
  const [threadOpen, setThreadOpen] = useState(false);
  const thread = useResource<{ messages: Mail[]; truncated: boolean }>(
    threadOpen && message.data?.gmailThreadId
      ? `integrations/gmail/accounts/${accountId}/local/threads/${message.data.gmailThreadId}`
      : null,
  );
  const write = useWrite(['integrations/gmail', 'tasks']);
  return (
    <div className="mail-content">
      <Button variant="ghost" onClick={clear}>
        <ChevronLeft size={15} /> Voltar às mensagens
      </Button>
      {message.isPending ? (
        <Skeleton rows={5} />
      ) : message.isError ? (
        <Failure error={message.error} retry={message.refetch} />
      ) : (
        <>
          <h2>{message.data.subject || 'Sem assunto'}</h2>
          <div className="mail-from">
            <strong>{message.data.fromAddress || 'Remetente não informado'}</strong>
            <br />
            {message.data.toAddresses?.join(', ')}
            <br />
            {dateLabel(message.data.receivedAt, true)}
          </div>
          <div className="inline-actions">
            {message.data.priority && <Status value={message.data.priority} />}{' '}
            {message.data.category && <Badge>{label(message.data.category)}</Badge>}
            {message.data.deadlineAt && (
              <Badge tone="amber">
                <Clock3 size={12} />
                {dateLabel(message.data.deadlineAt, true)}
              </Badge>
            )}
          </div>
          {message.data.aiSummary && (
            <div className="mail-summary">
              <strong>RESUMO JÁ PROCESSADO</strong>
              <p>{message.data.aiSummary}</p>
            </div>
          )}
          <div className="mail-body">
            {message.data.bodyText ||
              message.data.snippet ||
              'Esta mensagem não tem conteúdo textual disponível.'}
          </div>
          <div className="inline-actions">
            <Button variant="secondary" onClick={() => compose(message.data)}>
              <Reply size={16} /> Preparar resposta
            </Button>
            {message.data.gmailThreadId && (
              <Button variant="ghost" onClick={() => setThreadOpen((v) => !v)}>
                {threadOpen ? 'Ocultar conversa' : 'Ver conversa completa'}
              </Button>
            )}
            {(message.data.requiresAction || message.data.requiresReply) && (
              <Button
                variant="ghost"
                busy={write.isPending}
                onClick={() =>
                  write.mutate({
                    path: `integrations/gmail/accounts/${accountId}/local/messages/${messageId}/resolve`,
                    method: 'PATCH',
                    data: { resolved: true },
                    success: 'Pendência marcada como resolvida.',
                  })
                }
              >
                <Check size={16} /> Resolver pendência
              </Button>
            )}
            <Button
              variant="ghost"
              busy={write.isPending}
              onClick={() =>
                write.mutate({
                  path: 'tasks/from-source',
                  data: {
                    kind: 'GMAIL',
                    id: messageId,
                    title: (message.data.subject || 'Revisar e-mail').slice(0, 300),
                    isPrivate: true,
                  },
                  success: 'Tarefa criada com referência ao e-mail.',
                })
              }
            >
              <Plus size={16} /> Criar tarefa
            </Button>
          </div>
          {threadOpen && (
            <div style={{ marginTop: 25 }}>
              <h3>Mensagens da conversa</h3>
              {thread.isPending ? (
                <Skeleton rows={2} />
              ) : thread.isError ? (
                <Failure error={thread.error} retry={thread.refetch} />
              ) : (
                thread.data?.messages.map((m) => (
                  <article key={m.id} className="thread-message">
                    <strong>{m.fromAddress}</strong>
                    <p>{m.aiSummary || m.snippet || 'Sem resumo disponível.'}</p>
                    <small className="muted">{dateLabel(m.receivedAt, true)}</small>
                  </article>
                ))
              )}
              {thread.data?.truncated && (
                <p className="warning-box">Conversa limitada às primeiras 100 mensagens.</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
export function InboxPage() {
  const params = useSearchParams();
  const accounts = useResource<Account[]>('integrations/gmail/accounts');
  const [chosen, setChosen] = useState('');
  const account =
    chosen || params.get('conta') || accounts.data?.find((a) => a.isActive !== false)?.id || '';
  const [tab, setTab] = useState('messages');
  const [cursor, setCursor] = useState<string | undefined>();
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const [search, setSearch] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [mode, setMode] = useState('text');
  const [selected, setSelected] = useState<string | null>(null);
  const [compose, setCompose] = useState<{ reply?: Mail; draft?: Draft } | null>(null);
  const [draftOffset, setDraftOffset] = useState(0);
  useEffect(() => {
    if (params.get('mensagem')) setSelected(params.get('mensagem'));
    if (params.get('aba') === 'pendencias') setTab('pending');
  }, [params]);
  const base = account ? `integrations/gmail/accounts/${account}` : null;
  const page = useResource<{ items: Mail[]; nextCursor: string | null }>(
    base && tab === 'messages' && !submitted
      ? base + '/local/messages' + query({ limit: 20, cursor })
      : null,
  );
  const special = useResource<Mail[]>(
    base && ['pending', 'priorities'].includes(tab) ? base + '/' + tab : null,
  );
  const searched = useResource<Mail[]>(
    base && submitted && tab === 'messages'
      ? base + '/search' + query({ q: submitted, mode })
      : null,
  );
  const drafts = useResource<Draft[]>(
    base && tab === 'drafts' ? base + `/drafts?offset=${draftOffset}` : null,
  );
  const digest = useResource<Record<string, unknown>>(
    base && tab === 'digest' ? base + '/digest?days=7' : null,
  );
  const write = useWrite<{ processed: number; partial: boolean }>(['integrations/gmail']);
  const ai = useAI();
  const listing = tab === 'messages' ? (submitted ? searched : page) : special;
  const rows = tab === 'messages' ? (submitted ? searched.data : page.data?.items) : special.data;
  function switchTab(next: string) {
    setTab(next);
    setSelected(null);
    setCursor(undefined);
    setPrevious([]);
    setSubmitted('');
    setSearch('');
  }
  return (
    <>
      <PageHeading
        eyebrow="MENOS RUÍDO, MAIS CONTEXTO"
        title="Caixa de entrada"
        description="Encontre o que importa e cuide das mensagens no seu ritmo."
      >
        <Button
          variant="secondary"
          disabled={!account || write.isPending}
          busy={write.isPending}
          onClick={() =>
            write.mutate(
              { path: base + '/recent' },
              {
                onSuccess: ({ processed, partial }) => {
                  switchTab('messages');
                  if (partial) toast.warning('Atualização parcial. Tente sincronizar novamente.');
                  else if (!processed) toast.info('Nenhuma mensagem na caixa de entrada do Gmail.');
                  else toast.success('Mensagens recentes atualizadas.');
                },
              },
            )
          }
        >
          <RefreshCw size={16} /> Sincronizar
        </Button>
        <Button disabled={!account} onClick={() => setCompose({})}>
          <FilePenLine size={16} /> Novo rascunho
        </Button>
      </PageHeading>
      {accounts.isPending ? (
        <Skeleton rows={2} />
      ) : accounts.isError ? (
        <Failure error={accounts.error} retry={accounts.refetch} />
      ) : !accounts.data.some((a) => a.isActive !== false) ? (
        <Panel>
          <Empty
            icon={Inbox}
            title="Seu Gmail pode morar aqui"
            description="Conecte sua conta para acompanhar mensagens, pendências e rascunhos."
          >
            <Link href="/app/integracoes" className="button primary">
              Conectar minha conta
            </Link>
          </Empty>
        </Panel>
      ) : (
        <>
          <div className="toolbar">
            <label style={{ minWidth: 230 }}>
              <span className="sr-only">Conta Gmail</span>
              <select
                value={account}
                onChange={(e) => {
                  setChosen(e.target.value);
                  switchTab('messages');
                }}
              >
                {accounts.data
                  .filter((a) => a.isActive !== false)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
              </select>
            </label>
            <span className="muted" style={{ fontSize: '.75rem' }}>
              Mensagens sincronizadas · IA não é acionada ao abrir
            </span>
            <Button
              variant="ghost"
              onClick={() => {
                if (tab === 'messages' && !submitted) void page.refetch();
                else if (tab === 'messages') void searched.refetch();
                else if (tab === 'drafts') void drafts.refetch();
                else if (tab === 'digest') void digest.refetch();
                else void special.refetch();
              }}
            >
              Atualizar lista
            </Button>
          </div>
          <div className="tabs" role="tablist" aria-label="Caixa de entrada">
            {[
              { key: 'messages', name: 'Todas as mensagens' },
              { key: 'priorities', name: 'Prioridades' },
              { key: 'pending', name: 'Pendências' },
              { key: 'drafts', name: 'Rascunhos' },
              { key: 'digest', name: 'Resumo semanal' },
            ].map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                className={`tab ${tab === t.key ? 'active' : ''}`}
                onClick={() => switchTab(t.key)}
              >
                {t.name}
              </button>
            ))}
          </div>
          {tab === 'messages' && (
            <form
              className="toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                setSubmitted(search);
                setSelected(null);
              }}
            >
              <div className="inline-actions" style={{ flex: 1 }}>
                <SearchBox
                  value={search}
                  onChange={setSearch}
                  placeholder="Buscar nas mensagens sincronizadas…"
                />
                <Button type="submit" variant="secondary">
                  <Search size={16} /> Buscar
                </Button>
                {submitted && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setSubmitted('');
                      setSearch('');
                    }}
                  >
                    Limpar
                  </Button>
                )}
              </div>
              <label>
                <span className="sr-only">Modo de busca</span>
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="text">Texto · local</option>
                  <option value="hybrid" disabled={!ai.allowed}>
                    Híbrida · IA
                  </option>
                  <option value="semantic" disabled={!ai.allowed}>
                    Semântica · IA
                  </option>
                </select>
              </label>
            </form>
          )}
          {tab === 'drafts' ? (
            <Panel>
              {drafts.isPending ? (
                <Skeleton />
              ) : drafts.isError ? (
                <Failure error={drafts.error} retry={drafts.refetch} />
              ) : !drafts.data.length ? (
                <Empty
                  icon={FilePenLine}
                  title="Uma boa resposta começa com calma"
                  description="Prepare um rascunho. O envio só acontece depois de sua aprovação."
                />
              ) : (
                drafts.data.map((d) => (
                  <div className="list-row" key={d.id}>
                    <span className="art-icon blue">
                      <FilePenLine size={21} />
                    </span>
                    <div className="list-row-main">
                      <button className="row-title" onClick={() => setCompose({ draft: d })}>
                        {d.subject}
                      </button>
                      <p>Para: {d.toAddress}</p>
                    </div>
                    <Status value={d.status} />
                    <Button variant="ghost" onClick={() => setCompose({ draft: d })}>
                      Revisar
                    </Button>
                  </div>
                ))
              )}
              {drafts.data && (
                <Pagination
                  offset={draftOffset}
                  count={drafts.data.length}
                  onChange={setDraftOffset}
                />
              )}
            </Panel>
          ) : tab === 'digest' ? (
            <Panel className="panel-pad">
              {digest.isPending ? (
                <Skeleton />
              ) : digest.isError ? (
                <Failure error={digest.error} retry={digest.refetch} />
              ) : (
                <>
                  <h2 style={{ marginBottom: 18 }}>Sua semana em e-mails</h2>
                  <p className="muted" style={{ fontSize: '.875rem', marginBottom: 20 }}>
                    Resumo extraído das mensagens já sincronizadas e analisadas. Esta visualização
                    não usa uma nova chamada Gemini.
                  </p>
                  <DigestResult
                    value={digest.data}
                    accountId={account}
                    onOpen={(id) => {
                      setTab('messages');
                      setSelected(id);
                    }}
                  />
                </>
              )}
            </Panel>
          ) : (
            <div className="inbox-layout">
              <section
                className={`inbox-list ${selected ? 'has-selection' : ''}`}
                aria-label="Mensagens"
              >
                <div className="inbox-list-header">
                  <span>
                    {submitted
                      ? 'Resultados da busca'
                      : tab === 'pending'
                        ? 'Pendências identificadas'
                        : tab === 'priorities'
                          ? 'Prioridades identificadas'
                          : 'Mensagens locais'}
                  </span>
                  <span>{rows?.length ?? '…'} nesta página</span>
                </div>
                {listing.isPending ? (
                  <Skeleton rows={6} />
                ) : listing.isError ? (
                  <Failure error={listing.error} retry={listing.refetch} />
                ) : !rows?.length ? (
                  <Empty
                    icon={MailIcon}
                    title="Nenhuma mensagem nesta lista"
                    description="Sincronize sua conta ou ajuste a busca. As listas refletem os dados locais disponíveis."
                  />
                ) : (
                  rows.map((m) => (
                    <button
                      key={m.id}
                      className={`mail-row ${m.isUnread ? 'unread' : ''} ${m.id === selected ? 'selected' : ''}`}
                      onClick={() => setSelected(m.id)}
                    >
                      <div className="sender-line">
                        <span>{m.fromAddress || 'Mensagem sincronizada'}</span>
                        <time>{dateLabel(m.receivedAt)}</time>
                      </div>
                      <strong>{m.subject || 'Sem assunto'}</strong>
                      <p>
                        {m.aiSummary ||
                          m.actionDescription ||
                          'Abra para ver o conteúdo da mensagem.'}
                      </p>
                      {m.priority && m.priority !== 'LOW' && m.priority !== 'MEDIUM' && (
                        <Status value={m.priority} />
                      )}
                    </button>
                  ))
                )}
                {tab === 'messages' && !submitted && (
                  <div className="pagination">
                    <span>Até 20 por página</span>
                    <div>
                      <Button
                        variant="ghost"
                        disabled={!previous.length}
                        onClick={() => {
                          const prev = [...previous];
                          setCursor(prev.pop());
                          setPrevious(prev);
                          setSelected(null);
                        }}
                        aria-label="Mensagens anteriores"
                      >
                        <ChevronLeft size={15} />
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={!page.data?.nextCursor}
                        onClick={() => {
                          setPrevious((v) => [...v, cursor]);
                          setCursor(page.data!.nextCursor!);
                          setSelected(null);
                        }}
                        aria-label="Próximas mensagens"
                      >
                        <ChevronRight size={15} />
                      </Button>
                    </div>
                  </div>
                )}
              </section>
              {selected ? (
                <MessageReader
                  key={account + selected}
                  accountId={account}
                  messageId={selected}
                  clear={() => setSelected(null)}
                  compose={(reply) => setCompose({ reply })}
                />
              ) : (
                <div className="mail-content">
                  <Empty
                    icon={Inbox}
                    title="Um pouco de atenção, uma mensagem por vez"
                    description="Escolha uma mensagem para ver seu conteúdo, os prazos identificados e as opções de resposta."
                  />
                </div>
              )}
            </div>
          )}
        </>
      )}
      <Modal
        open={!!compose}
        onOpenChange={(v) => !v && setCompose(null)}
        title={
          compose?.draft
            ? 'Revisar rascunho'
            : compose?.reply
              ? 'Preparar resposta'
              : 'Escrever uma mensagem'
        }
        description="Seu rascunho é local. Nenhum envio acontece sem confirmação."
        wide
      >
        {compose && (
          <DraftComposer
            key={compose.draft?.id ?? compose.reply?.id ?? 'new'}
            accountId={account}
            draft={compose.draft}
            reply={compose.reply}
            close={() => setCompose(null)}
          />
        )}
      </Modal>
    </>
  );
}
