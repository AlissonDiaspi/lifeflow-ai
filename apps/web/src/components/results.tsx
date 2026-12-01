'use client';
import Link from 'next/link';
import { CalendarDays, Clock3, FileText, Inbox, ShieldCheck } from 'lucide-react';
import { Badge, Empty, Status } from './ui';
import { dateLabel } from '@/lib/api';
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const entries = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => (typeof value === 'string' ? value : '');
export function DocumentSummary({ value }: { value: unknown }) {
  if (typeof value === 'string') return <p>{value}</p>;
  const data = record(value);
  return (
    <>
      <div className="inline-actions" style={{ marginBottom: 12 }}>
        <FileText size={16} />
        <strong style={{ fontSize: '.8125rem' }}>Resumo extraído do documento</strong>
      </div>
      <p>{text(data.text) || text(data.summary) || 'Nenhum resumo textual disponível.'}</p>
      <small className="muted" style={{ display: 'block', marginTop: 12 }}>
        Recorte dos primeiros trechos. Consulte o arquivo completo para contexto.
      </small>
    </>
  );
}
export function DigestResult({
  value,
  accountId,
  onOpen,
}: {
  value: unknown;
  accountId: string;
  onOpen: (id: string) => void;
}) {
  const data = record(value),
    highlights = entries(data.highlights);
  return (
    <>
      <div className="inline-actions" style={{ marginBottom: 20 }}>
        <Badge>{Number(data.total ?? 0)} mensagem(ns) no período</Badge>
        <Badge tone="green">{Number(data.analyzed ?? 0)} já analisada(s)</Badge>
        <span className="muted" style={{ fontSize: '.8125rem' }}>
          {dateLabel(text(data.periodStart))} a {dateLabel(text(data.periodEnd))}
        </span>
      </div>
      {!highlights.length ? (
        <Empty
          icon={Inbox}
          title="Nenhuma mensagem neste período"
          description="O resumo considera somente mensagens já sincronizadas."
        />
      ) : (
        highlights.map((item, i) => {
          const id = text(item.reference).match(/^gmail:([a-f0-9-]{36})/)?.[1];
          return (
            <article className="search-result" key={id ?? i}>
              <button className="row-title" disabled={!id} onClick={() => id && onOpen(id)}>
                {text(item.subject) || 'Sem assunto'}
              </button>
              <p style={{ marginBlock: 8 }}>{text(item.summary)}</p>
              <div className="inline-actions">
                <span className="muted" style={{ fontSize: '.75rem' }}>
                  {text(item.fromAddress)}
                </span>
                {!!item.priority && <Status value={text(item.priority)} />}{' '}
                {!!item.deadlineAt && (
                  <Badge tone="amber">{dateLabel(text(item.deadlineAt), true)}</Badge>
                )}
                {id && (
                  <Link
                    href={`/app/emails?conta=${accountId}&mensagem=${id}`}
                    className="button ghost"
                  >
                    Ver mensagem
                  </Link>
                )}
              </div>
            </article>
          );
        })
      )}
      {data.highlightsTruncated === true && (
        <p className="warning-box" style={{ marginTop: 18 }}>
          Exibindo até 25 destaques. Consulte a caixa de entrada para continuar.
        </p>
      )}
    </>
  );
}
export function PlanResult({ value }: { value: unknown }) {
  const data = record(value),
    plan = record(data.plan),
    days = entries(plan.days),
    warnings = Array.isArray(data.warnings)
      ? data.warnings.filter((v): v is string => typeof v === 'string')
      : [];
  return (
    <>
      <div className="inline-actions" style={{ marginBottom: 18 }}>
        <Badge tone={data.status === 'COMPLETE' ? 'green' : 'amber'}>
          {data.status === 'COMPLETE' ? 'Fontes consultadas' : 'Fontes parcialmente disponíveis'}
        </Badge>
        <span className="muted" style={{ fontSize: '.8125rem' }}>
          {text(data.timezone)}
        </span>
      </div>
      <div className="success-box">
        <ShieldCheck size={16} style={{ verticalAlign: 'middle', marginRight: 7 }} /> Planejamento
        local. Nenhuma alteração foi aplicada à sua agenda ou às tarefas.
      </div>
      {warnings.map((warning, i) => (
        <p className="warning-box" key={i}>
          {warning}
        </p>
      ))}
      {typeof plan.calendarNotice === 'string' && (
        <p className="muted" style={{ fontSize: '.875rem', marginBottom: 18 }}>
          {plan.calendarNotice}
        </p>
      )}
      {days.map((day, i) => {
        const slots = entries(day.slots);
        return (
          <section key={text(day.date) || i} style={{ marginBlock: 18 }}>
            <div className="inline-actions" style={{ marginBottom: 12 }}>
              <CalendarDays size={18} color="var(--accent)" />
              <h3>{text(day.date)}</h3>
              <Badge>
                {Number(day.allocatedMinutes ?? 0)} de {Number(day.capacityMinutes ?? 0)} min
                alocados
              </Badge>
            </div>
            {slots.length ? (
              slots.map((slot, j) => (
                <div className="list-row" key={text(slot.taskId) || j}>
                  <Clock3 size={18} color="var(--accent)" />
                  <div className="list-row-main">
                    <strong>{text(slot.title)}</strong>
                    <p>
                      {dateLabel(text(slot.start), true)} a {dateLabel(text(slot.end), true)} ·{' '}
                      {Number(slot.minutes ?? 0)} min
                    </p>
                  </div>
                  {!!slot.priority && <Status value={text(slot.priority)} />}{' '}
                  {!!slot.taskId && (
                    <Link href={`/app/tarefas?task=${text(slot.taskId)}`} className="button ghost">
                      Ver tarefa
                    </Link>
                  )}
                </div>
              ))
            ) : (
              <p className="muted" style={{ fontSize: '.875rem' }}>
                Nenhum bloco sugerido com as fontes e a capacidade disponíveis.
              </p>
            )}
          </section>
        );
      })}
      {entries(data.emailDeadlines).length > 0 && (
        <section style={{ marginTop: 24 }}>
          <h3>Prazos identificados nos e-mails</h3>
          {entries(data.emailDeadlines).map((item, i) => (
            <div className="list-row" key={i}>
              <Inbox size={18} />
              <div className="list-row-main">
                <strong>{text(item.title)}</strong>
                <p>{dateLabel(text(item.deadlineAt), true)}</p>
              </div>
              {item.overdue === true && <Badge tone="red">Atrasado</Badge>}
            </div>
          ))}
        </section>
      )}
      <p className="muted" style={{ fontSize: '.75rem', marginTop: 18 }}>
        Sugestões não reservam horários. A disponibilidade será conferida novamente ao propor uma
        alteração.
      </p>
    </>
  );
}
