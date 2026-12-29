'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  Sunrise,
  Inbox,
  FileSearch,
  ListChecks,
  BookOpen,
  LoaderCircle,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import { useAI, useUser } from '@/components/providers';
import { PlanResult } from '@/components/results';
import {
  Badge,
  Button,
  Detail,
  Empty,
  Failure,
  Field,
  Modal,
  Pagination,
  Skeleton,
  Status,
} from '@/components/ui';
import { dateLabel, responseError, useResource, useWrite } from '@/lib/api';
import { readEvents } from '@/lib/sse';
import { askLocal, type LocalAnswer } from '@/lib/local-assistant';
import type { ChatResult, Conversation, Execution } from '@/lib/types';
import { ApprovalCard } from './approvals';
const progressNames: Record<string, string> = {
  'execution.started': 'Pedido recebido',
  'execution.replayed': 'Recuperando resultado registrado',
  'supervisor.routed': 'Organizando o contexto',
  'model.started': 'Preparando resposta',
  'model.completed': 'Resposta recebida',
  'tool.started': 'Consultando ferramenta autorizada',
  'tool.completed': 'Consulta concluída',
  'execution.completed': 'Finalizando resposta',
  'approval.required': 'Aguardando sua decisão',
};
export function Chat() {
  const params = useSearchParams();
  const user = useUser();
  const ai = useAI();
  const [local, setLocal] = useState<LocalAnswer | null>(null);
  const [thinking, setThinking] = useState(false);
  const cache = useQueryClient();
  const [active, setActive] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState('');
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const [structured, setStructured] = useState<Record<string, unknown> | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const conversations = useResource<Conversation[]>(`chat/conversations?offset=${historyOffset}`);
  const conversation = useResource<Conversation>(
    active ? `chat/conversations/${active}?offset=${offset}` : null,
  );
  const receipt = useResource<Execution>(
    pendingRequest && !sending && interrupted
      ? `chat/executions/by-request/${pendingRequest}`
      : null,
  );
  const recover = useWrite<ChatResult>(['chat']);
  const planner = useWrite<Record<string, unknown>>();
  useEffect(() => {
    if (params.get('conversa')) setActive(params.get('conversa'));
  }, [params]);
  useEffect(() => {
    if (!user) return;
    try {
      const saved = sessionStorage.getItem(`lf-pending-${user.id}`);
      if (saved) {
        const p = JSON.parse(saved);
        if (typeof p.requestId === 'string') {
          setPendingRequest(p.requestId);
          setInterrupted(true);
          if (p.conversationId) setActive(p.conversationId);
        }
      }
    } catch {
      /* Storage is optional, no credentials or message content stored. */
    }
  }, [user]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!conversation.data?.messages?.length && !progress) return;
    bottom.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [conversation.data?.messages?.length, progress]);
  function remember(requestId: string, conversationId?: string | null) {
    if (!user) return;
    try {
      sessionStorage.setItem(
        `lf-pending-${user.id}`,
        JSON.stringify({ requestId, conversationId }),
      );
    } catch {
      /* Optional recovery pointer. */
    }
  }
  function clearPending() {
    if (user)
      try {
        sessionStorage.removeItem(`lf-pending-${user.id}`);
      } catch {
        /* Optional. */
      }
    setPendingRequest(null);
    setInterrupted(false);
  }
  function apply(result: ChatResult) {
    setActive(result.conversationId);
    setOffset(0);
    setInput('');
    setStructured(result.structuredOutput ?? null);
    clearPending();
    void cache.invalidateQueries({
      queryKey: ['resource'],
      predicate: (q) => typeof q.queryKey[1] === 'string' && q.queryKey[1].startsWith('chat'),
    });
  }
  async function send() {
    if (sending || thinking || !input.trim() || interrupted) return;
    if (!ai.allowed) {
      setThinking(true);
      setLocal(null);
      setActive(null);
      setStructured(null);
      try {
        setLocal(await askLocal(input.trim()));
        setInput('');
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Não foi possível consultar suas fontes.');
      } finally {
        setThinking(false);
      }
      return;
    }
    const requestId = crypto.randomUUID();
    setPendingRequest(requestId);
    remember(requestId, active);
    setSending(true);
    setProgress('Conectando ao seu assistente');
    setStructured(null);
    const control = new AbortController();
    controller.current = control;
    let gotResult = false;
    try {
      const r = await fetch('/api/backend/chat/messages/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          ...(active ? { conversationId: active } : {}),
          message: input.trim(),
        }),
        signal: control.signal,
      });
      if (!r.ok) throw await responseError(r);
      if (!r.body) throw new Error('A conexão não retornou um fluxo.');
      await readEvents(r.body, (event) => {
        if (event.event === 'progress' && event.data && typeof event.data === 'object') {
          const p = event.data as Record<string, unknown>;
          setProgress(progressNames[String(p.event)] ?? 'Preparando seu resultado');
          if (typeof p.conversationId === 'string') {
            setActive(p.conversationId);
            remember(requestId, p.conversationId);
          }
        }
        if (event.event === 'result') {
          gotResult = true;
          apply(event.data as ChatResult);
        }
        if (event.event === 'error')
          throw new Error('A conexão terminou sem confirmar o resultado. Consulte a execução.');
      });
      if (!gotResult) throw new Error('O fluxo foi interrompido antes da confirmação.');
    } catch (error) {
      setInterrupted(true);
      toast.error(
        error instanceof Error && error.name === 'AbortError'
          ? 'Conexão interrompida. A execução pode continuar no servidor. Consulte o resultado.'
          : (error as Error).message,
      );
    } finally {
      setSending(false);
      setProgress('');
      controller.current = null;
    }
  }
  return (
    <>
      <div className="chat-layout">
        <aside className="chat-history" aria-label="Histórico de conversas">
          <Button
            variant="secondary"
            disabled={sending || thinking}
            onClick={() => {
              setLocal(null);
              setActive(null);
              setOffset(0);
              setStructured(null);
            }}
          >
            <Plus size={16} /> Nova conversa
          </Button>
          <h2>Suas conversas</h2>
          {conversations.isPending ? (
            <Skeleton rows={3} />
          ) : conversations.isError ? (
            <Failure error={conversations.error} retry={conversations.refetch} />
          ) : (
            conversations.data.map((c) => (
              <button
                key={c.id}
                className={`conversation-link ${c.id === active ? 'active' : ''}`}
                disabled={sending || thinking}
                onClick={() => {
                  setLocal(null);
                  setActive(c.id);
                  setOffset(0);
                  setStructured(null);
                }}
              >
                <strong>{c.title}</strong>
                <small>{dateLabel(c.updatedAt)}</small>
              </button>
            ))
          )}
          {conversations.data && conversations.data.length >= 50 && (
            <Pagination
              offset={historyOffset}
              count={conversations.data.length}
              onChange={setHistoryOffset}
            />
          )}
        </aside>
        <section className="chat-main" aria-label="Assistente">
          <header className="chat-header">
            <div>
              <h1 style={{ fontSize: '.9375rem', letterSpacing: '-.2px' }}>Seu assistente</h1>
              <p>Contexto, clareza e você no controle.</p>
            </div>
            <div className="inline-actions">
              <Button variant="ghost" onClick={() => setPlanOpen(true)}>
                <CalendarDays size={16} /> Plano local
              </Button>
              <Badge tone={ai.allowed ? 'green' : 'neutral'}>
                {ai.allowed ? 'IA disponível' : 'Assistente local'}
              </Badge>
            </div>
          </header>
          <div
            className="chat-messages"
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
          >
            {thinking ? (
              <Skeleton rows={4} />
            ) : local ? (
              <section className="answer-box">
                <h3>{local.title}</h3>
                {local.lines?.map((line, i) => (
                  <p key={i} style={{ marginBlock: 10 }}>
                    {line}
                  </p>
                ))}
                {local.links?.map((link) => (
                  <Link key={link.href} className="list-row" href={link.href}>
                    {link.label}
                  </Link>
                ))}
                {!!local.plan && (
                  <>
                    <Link className="button ghost" href="/app/integracoes">
                      Ver integrações
                    </Link>
                    <PlanResult value={local.plan} />
                  </>
                )}
              </section>
            ) : active ? (
              conversation.isPending ? (
                <Skeleton rows={4} />
              ) : conversation.isError ? (
                <Failure error={conversation.error} retry={conversation.refetch} />
              ) : (
                <>
                  {offset > 0 && (
                    <p className="warning-box">Exibindo uma página anterior do histórico.</p>
                  )}
                  {conversation.data.messages?.map((m) => (
                    <article
                      className={`chat-message ${m.role.toLowerCase() === 'user' ? 'user' : 'assistant'}`}
                      key={m.id}
                    >
                      <span className="avatar">
                        {m.role.toLowerCase() === 'user' ? (
                          user?.name.slice(0, 1)
                        ) : (
                          <Sparkles size={15} />
                        )}
                      </span>
                      <div>
                        <div className="message-label">
                          {m.role.toLowerCase() === 'user' ? 'Você' : 'LifeFlow'}
                        </div>
                        <div className="message-content markdown">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm]}
                            skipHtml
                            components={{
                              img: () => null,
                              a: ({ children, href }) => (
                                <a href={href} target="_blank" rel="noreferrer noopener">
                                  {children}
                                </a>
                              ),
                            }}
                          >
                            {m.content}
                          </ReactMarkdown>
                        </div>
                      </div>
                    </article>
                  ))}
                  {conversation.data.approvals?.map((a) => (
                    <ApprovalCard
                      key={a.id}
                      approval={a}
                      onDone={() => void conversation.refetch()}
                    />
                  ))}
                  {conversation.data.messages?.length === 0 &&
                    !conversation.data.approvals?.length && (
                      <Empty
                        icon={MessageCircle}
                        title="Ainda não há mensagens nesta conversa"
                        description="Experimente pedir ao assistente que organize seu dia."
                      />
                    )}
                  {(offset > 0 || (conversation.data.messages?.length ?? 0) >= 100) && (
                    <Pagination
                      offset={offset}
                      count={conversation.data.messages?.length ?? 0}
                      size={100}
                      onChange={setOffset}
                    />
                  )}
                </>
              )
            ) : (
              <div className="chat-welcome">
                <span className="art-icon green">
                  <Sparkles size={30} strokeWidth={1.5} />
                </span>
                <h2>Vamos encontrar seu próximo passo?</h2>
                <p>
                  Converse sobre seu dia, consulte suas fontes e revise as ações antes de
                  acontecerem.
                </p>
                <div className="chat-prompts">
                  {[
                    { icon: Sunrise, label: 'Planejar hoje', prompt: 'Planeje meu dia' },
                    {
                      icon: CalendarDays,
                      label: 'Organizar amanhã',
                      prompt: 'Organize meu dia de amanhã',
                    },
                    {
                      icon: Inbox,
                      label: 'Revisar e-mails',
                      prompt: 'O que exige minha atenção nos e-mails?',
                    },
                    {
                      icon: ListChecks,
                      label: 'Ver tarefas',
                      prompt: 'Quais são minhas próximas tarefas?',
                    },
                    {
                      icon: FileSearch,
                      label: 'Buscar documentos',
                      prompt: 'Busque nos documentos sobre ',
                    },
                    {
                      icon: BookOpen,
                      label: 'Consultar memórias',
                      prompt: 'Busque nas memórias sobre ',
                    },
                  ].map(({ icon: Icon, label, prompt }) => (
                    <button
                      key={prompt}
                      disabled={interrupted}
                      onClick={() => {
                        setInput(prompt);
                        text.current?.focus();
                      }}
                    >
                      <Icon size={18} aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {structured && (
              <div className="answer-box">
                <h3>Resultado organizado</h3>
                <Detail value={structured} />
              </div>
            )}
            {sending && (
              <div className="chat-progress">
                <LoaderCircle size={17} className="spin" />
                <span>{progress}</span>
              </div>
            )}
            {interrupted && (
              <div className="answer-box">
                <h3>Vamos conferir o resultado?</h3>
                <p style={{ fontSize: '.875rem', marginBlock: 10 }}>
                  A interrupção da conexão não cancela uma ação no servidor. Nenhum pedido será
                  repetido automaticamente.
                </p>
                {receipt.isPending ? (
                  <Skeleton rows={1} />
                ) : receipt.isError ? (
                  <Failure error={receipt.error} retry={receipt.refetch} />
                ) : (
                  receipt.data && (
                    <>
                      <Status value={receipt.data.status} />
                      {receipt.data.errorCode && (
                        <p style={{ marginTop: 10, fontSize: '.8125rem' }}>
                          {receipt.data.errorCode === 'PRIVATE_AI_POLICY_REQUIRED'
                            ? 'O Gemini gratuito não pode processar seus dados privados.'
                            : 'A execução precisa de revisão antes de continuar.'}
                        </p>
                      )}
                      <div className="inline-actions" style={{ marginTop: 15 }}>
                        <Button variant="secondary" onClick={() => void receipt.refetch()}>
                          <RefreshCw size={15} /> Atualizar estado
                        </Button>
                        {receipt.data.response && (
                          <Button onClick={() => apply(receipt.data.response!)}>
                            Abrir resultado registrado
                          </Button>
                        )}
                        {receipt.data.status === 'FAILED' &&
                          receipt.data.errorCode !== 'PRIVATE_AI_POLICY_REQUIRED' && (
                            <Button
                              variant="secondary"
                              busy={recover.isPending}
                              onClick={async () => {
                                try {
                                  apply(
                                    await recover.mutateAsync({
                                      path: `chat/executions/${receipt.data.id}/recover`,
                                    }),
                                  );
                                } catch {
                                  /* Explicit recovery, never resend. */
                                }
                              }}
                            >
                              Recuperar resultado
                            </Button>
                          )}{' '}
                        {receipt.data.status !== 'RUNNING' && (
                          <Button variant="ghost" onClick={clearPending}>
                            Encerrar aviso
                          </Button>
                        )}
                      </div>
                    </>
                  )
                )}
              </div>
            )}
            <div ref={bottom} />
          </div>
          <form
            className="chat-compose"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            {!ai.allowed && (
              <p className="muted" style={{ fontSize: 13, marginBottom: 8 }}>
                O assistente local consulta seus dados sem usar o Gemini. A resposta não fica no
                histórico.
              </p>
            )}
            <div className="compose-box">
              <label className="sr-only" htmlFor="chat-input">
                Mensagem para o assistente
              </label>
              <textarea
                id="chat-input"
                ref={text}
                rows={2}
                maxLength={20000}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={thinking || sending || interrupted}
                placeholder={
                  ai.allowed ? 'O que vamos organizar hoje?' : 'O que você quer organizar?'
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              {sending ? (
                <Button
                  type="button"
                  variant="secondary"
                  aria-label="Interromper conexão"
                  onClick={() => controller.current?.abort()}
                >
                  <Square size={17} />
                </Button>
              ) : (
                <Button
                  type="submit"
                  aria-label="Enviar mensagem ao assistente"
                  busy={thinking}
                  disabled={thinking || !input.trim() || interrupted}
                >
                  <Send size={18} />
                </Button>
              )}
            </div>
            <div className="compose-caption">
              <span>Enter para enviar · Shift + Enter para nova linha</span>
              <Link href="/app/aprovacoes">Ações exigem aprovação</Link>
            </div>
          </form>
        </section>
      </div>
      <Modal
        open={planOpen}
        onOpenChange={setPlanOpen}
        title="Um plano para o seu dia"
        description="O LifeFlow sugere horários com base nas suas tarefas e nos calendários selecionados, sem enviar dados ao Gemini."
        wide
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            planner.mutate({
              path: 'assistant/plan',
              data: { ...(f.get('day') ? { day: String(f.get('day')) } : {}) },
            });
          }}
        >
          <Field
            label="Dia do planejamento"
            hint="Escolha uma data entre hoje e daqui a um ano. Deixe em branco para planejar amanhã."
          >
            <input type="date" name="day" />
          </Field>
          <Button type="submit" busy={planner.isPending}>
            <CalendarDays size={16} /> Preparar plano local
          </Button>
        </form>
        {planner.data && (
          <div className="answer-box">
            <PlanResult value={planner.data} />
          </div>
        )}
      </Modal>
    </>
  );
}
