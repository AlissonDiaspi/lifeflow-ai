'use client';
import {
  Children,
  cloneElement,
  isValidElement,
  useId,
  useState,
  type ReactElement,
  type ReactNode,
  type ButtonHTMLAttributes,
} from 'react';
import { Dialog } from 'radix-ui';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Inbox,
  LoaderCircle,
  LockKeyhole,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { ApiError } from '@/lib/api';
export function Button({
  children,
  variant = 'primary',
  busy,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  busy?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={`button ${variant} ${className}`}
      aria-busy={busy || undefined}
    >
      {busy && <LoaderCircle size={16} className="spin" />}
      {children}
    </button>
  );
}
export function IconButton({
  icon: Icon,
  label,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }) {
  return (
    <button
      {...props}
      className={`icon-button ${props.className ?? ''}`}
      aria-label={label}
      title={label}
    >
      <Icon size={19} />
    </button>
  );
}
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
const labels: Record<string, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
  URGENT: 'Urgente',
  UNCLASSIFIED: 'Sem classificação',
  PRIMARY: 'Principal',
  WORK: 'Trabalho',
  PERSONAL: 'Pessoal',
  FINANCE: 'Finanças',
  PROMOTIONS: 'Promoções',
  SOCIAL: 'Social',
  SPAM: 'Spam',
  OTHER: 'Outros',
  TODO: 'A fazer',
  IN_PROGRESS: 'Em andamento',
  DONE: 'Concluída',
  CANCELLED: 'Cancelado',
  DRAFT: 'Rascunho',
  SENT: 'Enviado',
  SENDING: 'Enviando',
  UNKNOWN: 'Sem confirmação',
  PENDING: 'Pendente',
  PROCESSING: 'Processando',
  RUNNING: 'Em execução',
  COMPLETED: 'Concluído',
  FAILED: 'Falhou',
  SUCCEEDED: 'Concluído',
  INDEXED: 'Indexado',
  READY: 'Pronto',
  UPLOADED: 'Recebido',
  EXTRACTED: 'Extraído',
  QUEUED: 'Na fila',
  APPROVED: 'Aprovado',
  REJECTED: 'Recusado',
  PENDING_APPROVAL: 'Aguardando aprovação',
  AWAITING_APPROVAL: 'Aguardando aprovação',
  WAITING_APPROVAL: 'Aguardando aprovação',
  RETRY_WAIT: 'Aguardando nova tentativa',
  LEASE_EXPIRED: 'Execução interrompida',
  FACT: 'Fato',
  PREFERENCE: 'Preferência',
  EPISODE: 'Experiência',
  SUMMARY: 'Resumo',
  DAILY: 'Diária',
  WEEKLY: 'Semanal',
  MONTHLY: 'Mensal',
  SCHEDULE: 'Agendada',
  GMAIL_DEADLINE: 'Prazo de e-mail',
  CALENDAR_CHANGED: 'Mudança na agenda',
  EMAIL_DIGEST: 'Resumo de e-mails',
  WEEKLY_PLAN: 'Planejamento semanal',
  CHECK_CONFLICTS: 'Verificar conflitos',
  SUGGEST_TASK: 'Sugerir tarefa',
  ACTIVE: 'Ativa',
  CONFLICT: 'Em conflito',
};
export const label = (s?: string | null) =>
  s ? (labels[s] ?? s.replaceAll('_', ' ').toLocaleLowerCase('pt-BR')) : 'Não informado';
export function Status({ value }: { value?: string | null }) {
  return (
    <Badge
      tone={
        ['FAILED', 'URGENT', 'UNKNOWN', 'CONFLICT'].includes(value ?? '')
          ? 'red'
          : ['DONE', 'COMPLETED', 'SUCCEEDED', 'READY', 'INDEXED', 'SENT', 'ACTIVE'].includes(
                value ?? '',
              )
            ? 'green'
            : ['HIGH', 'PENDING', 'PENDING_APPROVAL', 'AWAITING_APPROVAL'].includes(value ?? '')
              ? 'amber'
              : 'neutral'
      }
    >
      {label(value)}
    </Badge>
  );
}
export function PageHeading({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children && <div className="heading-actions">{children}</div>}
    </div>
  );
}
export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}>{children}</section>;
}
export function PanelTitle({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="panel-title">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}
export function Empty({
  icon: Icon = Inbox,
  title,
  description,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={27} strokeWidth={1.5} />
      </span>
      <h3>{title}</h3>
      <p>{description}</p>
      {children}
    </div>
  );
}
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-group" role="status" aria-label="Carregando">
      <span className="sr-only">Carregando conteúdo…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton" key={i} />
      ))}
    </div>
  );
}
export function Failure({ error, retry }: { error: Error | null; retry: () => unknown }) {
  return (
    <div className="failure" role="alert">
      <AlertCircle size={22} />
      <div>
        <h3>Não foi possível carregar</h3>
        <p>{error?.message ?? 'Tente novamente em alguns instantes.'}</p>
        {error instanceof ApiError && error.requestId && (
          <small>Referência: {error.requestId}</small>
        )}
        <div className="inline-actions">
          <Button variant="secondary" onClick={() => void retry()}>
            Tentar novamente
          </Button>
          {error instanceof ApiError && error.status === 401 && (
            <Link href="/login" className="button primary">
              Entrar
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
export function AIHint({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`ai-hint ${compact ? 'compact' : ''}`}>
      <LockKeyhole size={18} />
      <div>
        <strong>Seus dados ficam protegidos</strong>
        {!compact && (
          <p>
            O Gemini gratuito não recebe conteúdo privado. As funções locais continuam disponíveis.
          </p>
        )}
      </div>
      <Link href="/app/integracoes">Ver integrações</Link>
    </div>
  );
}
export function Field({
  label: title,
  hint,
  children,
  error,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  error?: string;
}) {
  const id = useId();
  const titleId = `${id}-label`,
    hintId = `${id}-hint`,
    errorId = `${id}-error`;
  const controlId = id;
  function connect(nodes: ReactNode): ReactNode {
    return Children.map(nodes, (node) => {
      if (!isValidElement(node)) return node;
      const element = node as ReactElement<Record<string, unknown>>;
      if (
        typeof element.type === 'string' &&
        ['input', 'select', 'textarea'].includes(element.type)
      ) {
        return cloneElement(element, {
          id: controlId,
          'aria-labelledby': titleId,
          'aria-describedby':
            [hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined,
          ...(error ? { 'aria-invalid': true } : {}),
        });
      }
      return element.props.children
        ? cloneElement(element, {}, connect(element.props.children as ReactNode))
        : element;
    });
  }
  const content = connect(children);
  return (
    <div className="field">
      <label id={titleId} htmlFor={controlId}>
        {title}
      </label>
      {content}
      {hint && <small id={hintId}>{hint}</small>}
      {error && (
        <small id={errorId} className="field-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className={`modal ${wide ? 'wide' : ''}`}>
          <div className="modal-heading">
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description>
                {description ?? 'Revise os dados antes de confirmar.'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <IconButton icon={X} label="Fechar janela" />
            </Dialog.Close>
          </div>
          <div className="modal-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Confirm({
  title,
  description,
  children,
  onConfirm,
  busy,
  dangerous = true,
}: {
  title: string;
  description: string;
  children: ReactNode;
  onConfirm: () => Promise<unknown>;
  busy?: boolean;
  dangerous?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className="confirm-trigger" onClick={() => setOpen(true)}>
        {children}
      </span>
      <Modal open={open} onOpenChange={setOpen} title={title} description={description}>
        <div className="form-actions">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button
            variant={dangerous ? 'danger' : 'primary'}
            busy={busy}
            onClick={async () => {
              try {
                await onConfirm();
                setOpen(false);
              } catch {
                /* Mutation exposes the error. */
              }
            }}
          >
            Confirmar
          </Button>
        </div>
      </Modal>
    </>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder = 'Buscar…',
  label: title = 'Buscar',
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
}) {
  return (
    <label className="search-box">
      <Search size={18} />
      <span className="sr-only">{title}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </label>
  );
}
export function Pagination({
  offset,
  count,
  size = 50,
  onChange,
}: {
  offset: number;
  count: number;
  size?: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="pagination">
      <span>
        {count ? `${offset + 1}–${offset + count}` : 'Nenhum item'} · até {size} por página
      </span>
      <div>
        <IconButton
          label="Página anterior"
          icon={ChevronLeft}
          disabled={!offset}
          onClick={() => onChange(Math.max(0, offset - size))}
        />
        <IconButton
          label="Próxima página"
          icon={ChevronRight}
          disabled={count < size}
          onClick={() => onChange(offset + size)}
        />
      </div>
    </div>
  );
}
export function Checkmark({ checked }: { checked: boolean }) {
  return (
    <span className={`checkmark ${checked ? 'checked' : ''}`}>
      {checked && <Check size={14} />}
    </span>
  );
}
export function Detail({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="muted">Não informado</span>;
  if (typeof value === 'boolean') return <span>{value ? 'Sim' : 'Não'}</span>;
  if (typeof value !== 'object')
    return <span className="break-word">{String(value).slice(0, 10000)}</span>;
  if (Array.isArray(value))
    return value.length ? (
      <div className="detail-list">
        {value.slice(0, 50).map((v, i) => (
          <div key={i}>
            <Detail value={v} />
          </div>
        ))}
      </div>
    ) : (
      <span className="muted">Nenhum item</span>
    );
  const names: Record<string, string> = {
    title: 'Título',
    description: 'Descrição',
    start: 'Início',
    end: 'Fim',
    timezone: 'Fuso horário',
    summary: 'Resumo',
    dateTime: 'Data e hora',
    date: 'Data',
    location: 'Local',
    action: 'Ação',
    source: 'Fonte',
    status: 'Estado',
    warnings: 'Observações',
    slots: 'Horários',
    tasks: 'Tarefas',
    conflicts: 'Conflitos',
    preview: 'Prévia',
    operation: 'Operação',
    event: 'Evento',
    changes: 'Alterações',
    kind: 'Tipo',
    scope: 'Abrangência',
    allowConflict: 'Permitir conflito',
    recurrence: 'Recorrência',
    reminderMinutes: 'Lembretes em minutos',
    payload: 'Dados',
    dueAt: 'Prazo',
    priority: 'Prioridade',
    name: 'Nome',
    reason: 'Motivo',
    sources: 'Fontes',
    text: 'Texto',
    reference: 'Referência',
    content: 'Conteúdo',
    answer: 'Resposta',
    reply: 'Resposta',
    day: 'Dia',
    plan: 'Planejamento',
    gmailDeadlines: 'Prazos de e-mail',
    preferences: 'Preferências',
    approvalRequiredForChanges: 'Alterações exigem aprovação',
  };
  return (
    <dl className="details">
      {Object.entries(value)
        .filter(
          ([k]) =>
            !/^(userId|leaseOwner|contentHash|inputHash|operationHash|expectedEtag|fingerprint|accountVersion|draft_hash|idempotencyKey|capability|token)$/i.test(
              k,
            ),
        )
        .slice(0, 40)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{names[k] ?? k.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ')}</dt>
            <dd>
              <Detail value={v} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
