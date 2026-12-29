'use client';
import Link from 'next/link';
import { useState } from 'react';
import {
  addDays,
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  parseISO,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Button,
  Detail,
  Empty,
  Failure,
  Field,
  IconButton,
  Modal,
  PageHeading,
  Panel,
  Skeleton,
} from '@/components/ui';
import { localInput, query, toInstant, useResource, useWrite } from '@/lib/api';
import type { Calendar, CalendarEvent } from '@/lib/types';
import { ApprovalCard } from './approvals';
type Proposal = {
  pendingApproval: { id: string; toolName: string; preview: Record<string, unknown> };
  mutationId: string;
  conversationId: string;
};
function eventDate(event: CalendarEvent) {
  return parseISO(event.start.dateTime ?? event.start.date ?? '');
}
function EventForm({
  calendar,
  event,
  onProposal,
  close,
}: {
  calendar: Calendar;
  event?: CalendarEvent;
  onProposal: (result: Proposal, args: Record<string, unknown>) => void;
  close: () => void;
}) {
  const write = useWrite<Proposal>(['chat']);
  const [allDay, setAllDay] = useState(!!event?.start.date);
  const [recurrence, setRecurrence] = useState('');
  const start = event?.start.dateTime ?? event?.start.date;
  const end = event?.end.dateTime ?? event?.end.date;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const startValue = allDay ? String(f.get('start')) : toInstant(f.get('start'));
        const endValue = allDay ? String(f.get('end')) : toInstant(f.get('end'));
        const values = {
          title: String(f.get('title')).trim(),
          description: String(f.get('description') ?? ''),
          location: String(f.get('location') ?? ''),
          start: startValue,
          end: endValue,
          timezone: calendar.timezone,
          allDay,
          ...(recurrence
            ? {
                recurrence: {
                  frequency: recurrence,
                  interval: 1,
                  count: Number(f.get('count') ?? 12),
                },
              }
            : {}),
          ...(f.get('reminder') ? { reminderMinutes: [Number(f.get('reminder'))] } : {}),
        };
        const args = {
          data: event
            ? {
                calendarId: calendar.id,
                eventId: event.id,
                changes: values,
                scope: String(f.get('scope') ?? 'EVENT'),
                allowConflict: f.get('allowConflict') === 'on',
              }
            : {
                calendarId: calendar.id,
                event: values,
                allowConflict: f.get('allowConflict') === 'on',
              },
        };
        try {
          const result = await write.mutateAsync({
            path: 'calendar/proposals',
            data: { tool: event ? 'calendar_update' : 'calendar_create', args },
          });
          onProposal(result, args);
          close();
        } catch {
          /* Proposal errors leave the form intact. */
        }
      }}
    >
      <Field label="Título do compromisso">
        <input
          name="title"
          required
          maxLength={300}
          defaultValue={event?.title}
          placeholder="Reserve espaço para o que importa"
        />
      </Field>
      <label className="checkbox-label">
        <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> Dia
        inteiro
      </label>
      <div className="field-row">
        <Field label="Início">
          <input
            key={`start-${allDay}`}
            type={allDay ? 'date' : 'datetime-local'}
            name="start"
            required
            defaultValue={
              allDay ? (start?.slice(0, 10) ?? format(new Date(), 'yyyy-MM-dd')) : localInput(start)
            }
          />
        </Field>
        <Field label={allDay ? 'Fim (dia seguinte, exclusivo)' : 'Fim'}>
          <input
            key={`end-${allDay}`}
            type={allDay ? 'date' : 'datetime-local'}
            name="end"
            required
            defaultValue={
              allDay
                ? (end?.slice(0, 10) ?? format(addDays(new Date(), 1), 'yyyy-MM-dd'))
                : localInput(end)
            }
          />
        </Field>
      </div>
      <p className="muted" style={{ fontSize: '.75rem', marginBottom: 18 }}>
        Horários digitados no fuso do navegador. Fuso do calendário: {calendar.timezone}. Dia
        inteiro usa as datas do calendário.
      </p>
      <Field label="Descrição">
        <textarea
          name="description"
          maxLength={4000}
          defaultValue={event?.description ?? ''}
          rows={3}
        />
      </Field>
      <Field label="Local">
        <input name="location" maxLength={500} defaultValue={event?.location ?? ''} />
      </Field>
      <div className="field-row">
        <Field label="Recorrência">
          <select value={recurrence} onChange={(e) => setRecurrence(e.target.value)}>
            <option value="">
              {event?.recurrence?.length || event?.recurringEventId
                ? 'Preservar recorrência atual'
                : 'Não repetir'}
            </option>
            <option value="DAILY">Diariamente</option>
            <option value="WEEKLY">Semanalmente</option>
            <option value="MONTHLY">Mensalmente</option>
          </select>
        </Field>
        {recurrence ? (
          <Field label="Número de ocorrências">
            <input type="number" name="count" required min={1} max={365} defaultValue={12} />
          </Field>
        ) : (
          <Field label="Lembrete popup (minutos antes)">
            <input type="number" name="reminder" min={0} max={40320} placeholder="Ex.: 15" />
          </Field>
        )}
      </div>
      {event && (
        <Field label="Abrangência da alteração">
          <select
            name="scope"
            defaultValue={
              event.recurringEventId ? 'INSTANCE' : event.recurrence?.length ? 'SERIES' : 'EVENT'
            }
          >
            <option value="EVENT">Evento individual</option>
            <option value="INSTANCE">Somente esta ocorrência</option>
            <option value="SERIES">Toda a série</option>
          </select>
        </Field>
      )}
      <label className="checkbox-label">
        <input type="checkbox" name="allowConflict" /> Permitir conflito de horário nesta proposta
      </label>
      <div className="warning-box">
        Será criada uma prévia. A gravação no Google exige sua confirmação e uma nova verificação de
        disponibilidade.
      </div>
      <div className="form-actions">
        <Button type="button" variant="secondary" onClick={close}>
          Cancelar
        </Button>
        <Button type="submit" busy={write.isPending}>
          Preparar revisão
        </Button>
      </div>
    </form>
  );
}
export function CalendarPage() {
  const calendars = useResource<Calendar[]>('calendar/calendars');
  const [chosen, setChosen] = useState('');
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [view, setView] = useState('month');
  const [form, setForm] = useState<{ event?: CalendarEvent } | null>(null);
  const [detail, setDetail] = useState<CalendarEvent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [proposal, setProposal] = useState<{
    result: Proposal;
    args: Record<string, unknown>;
  } | null>(null);
  const [suggest, setSuggest] = useState(false);
  const calendar =
    calendars.data?.find((c) => c.id === chosen) ??
    calendars.data?.find((c) => c.enabled) ??
    calendars.data?.[0];
  const first = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const last = endOfWeek(endOfMonth(month), { weekStartsOn: 1 });
  const events = useResource<{ events: CalendarEvent[]; omitted: number; source: string }>(
    calendar
      ? `calendar/calendars/${calendar.id}/events` +
          query({
            start: startOfMonth(month).toISOString(),
            end: addMonths(startOfMonth(month), 1).toISOString(),
          })
      : null,
  );
  const write = useWrite<Proposal>(['chat']);
  const suggestions = useWrite<Record<string, unknown>>();
  const receipt = useResource<Record<string, unknown>>(
    proposal ? `calendar/mutations/${proposal.result.mutationId}` : null,
  );
  const reconcile = useWrite<Record<string, unknown>>(['calendar']);
  const days = eachDayOfInterval({ start: first, end: last });
  const rows = events.data?.events.filter((e) => e.status !== 'cancelled') ?? [];
  const writable = !!calendar && ['owner', 'writer'].includes(calendar.accessRole);
  function receive(result: Proposal, args: Record<string, unknown>) {
    setProposal({ result, args });
    setDetail(null);
    setDeleting(false);
  }
  return (
    <>
      <PageHeading
        eyebrow="ESPAÇO PARA O QUE IMPORTA"
        title="Calendário"
        description="Veja seu tempo com clareza. Cada alteração passa pela sua revisão."
      >
        <Button variant="secondary" disabled={!calendar} onClick={() => setSuggest(true)}>
          <Clock3 size={16} /> Encontrar horário
        </Button>
        <Button disabled={!writable} onClick={() => setForm({})}>
          <Plus size={17} /> Novo compromisso
        </Button>
      </PageHeading>
      {calendars.isPending ? (
        <Panel>
          <Skeleton />
        </Panel>
      ) : calendars.isError ? (
        <Failure error={calendars.error} retry={calendars.refetch} />
      ) : !calendar ? (
        <Panel>
          <Empty
            icon={CalendarDays}
            title="Vamos dar espaço à sua agenda?"
            description="Conecte o Google Calendar e atualize a lista de calendários para começar."
          >
            <Link href="/app/integracoes" className="button primary">
              Conectar calendário
            </Link>
          </Empty>
        </Panel>
      ) : (
        <>
          <div className="toolbar">
            <label style={{ minWidth: 230 }}>
              <span className="sr-only">Calendário exibido</span>
              <select value={calendar.id} onChange={(e) => setChosen(e.target.value)}>
                {calendars.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.summary}
                    {c.primary ? ' · principal' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="inline-actions">
              <Badge>{calendar.timezone}</Badge>
              <Button variant="ghost" onClick={() => void events.refetch()}>
                <RefreshCw size={16} /> Atualizar
              </Button>
            </div>
          </div>
          <Panel>
            <div className="calendar-toolbar">
              <div className="inline-actions">
                <IconButton
                  icon={ChevronLeft}
                  label="Mês anterior"
                  onClick={() => setMonth(addMonths(month, -1))}
                />
                <h2>{format(month, 'MMMM yyyy', { locale: ptBR })}</h2>
                <IconButton
                  icon={ChevronRight}
                  label="Próximo mês"
                  onClick={() => setMonth(addMonths(month, 1))}
                />
                <Button variant="ghost" onClick={() => setMonth(startOfMonth(new Date()))}>
                  Hoje
                </Button>
              </div>
              <div className="segmented">
                <button
                  className={view === 'month' ? 'active' : ''}
                  aria-pressed={view === 'month'}
                  onClick={() => setView('month')}
                >
                  Mês
                </button>
                <button
                  className={view === 'agenda' ? 'active' : ''}
                  aria-pressed={view === 'agenda'}
                  onClick={() => setView('agenda')}
                >
                  Agenda
                </button>
              </div>
            </div>
            {events.isPending ? (
              <Skeleton rows={6} />
            ) : events.isError ? (
              <div className="calendar-error">
                <Failure error={events.error} retry={events.refetch} />
              </div>
            ) : view === 'month' ? (
              <>
                <div className="calendar-weekdays">
                  {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                </div>
                <div className="calendar-days">
                  {days.map((day) => {
                    const entries = rows.filter((e) => isSameDay(eventDate(e), day));
                    return (
                      <div
                        key={day.toISOString()}
                        className={`calendar-day ${isSameMonth(day, month) ? '' : 'outside'} ${isSameDay(day, new Date()) ? 'today' : ''}`}
                      >
                        <time className="day-number" dateTime={format(day, 'yyyy-MM-dd')}>
                          {format(day, 'd')}
                        </time>
                        {entries.slice(0, 3).map((event) => (
                          <button
                            key={event.id}
                            className="calendar-event"
                            onClick={() => setDetail(event)}
                            title={event.title}
                          >
                            {event.start.dateTime ? format(eventDate(event), 'HH:mm') + ' ' : ''}
                            {event.title}
                          </button>
                        ))}
                        {entries.length > 3 && (
                          <button
                            className="row-title"
                            style={{ fontSize: '.6875rem' }}
                            onClick={() => setView('agenda')}
                          >
                            +{entries.length - 3} compromissos
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            ) : !rows.length ? (
              <Empty
                icon={CalendarDays}
                title="Nenhum compromisso nesta janela"
                description="Esta consulta considerou somente o calendário selecionado."
              />
            ) : (
              [...rows]
                .sort((a, b) => eventDate(a).getTime() - eventDate(b).getTime())
                .map((event) => (
                  <button key={event.id} className="agenda-event" onClick={() => setDetail(event)}>
                    <time>
                      {event.start.date ? 'Dia inteiro' : format(eventDate(event), 'HH:mm')}
                    </time>
                    <div>
                      <strong>{event.title}</strong>
                      <p>
                        {format(eventDate(event), "EEEE, d 'de' MMMM", { locale: ptBR })}
                        {event.location ? ` · ${event.location}` : ''}
                      </p>
                    </div>
                  </button>
                ))
            )}
            <p className="calendar-note">
              Consulta ao Google · calendário selecionado · horários no fuso do navegador (
              {Intl.DateTimeFormat().resolvedOptions().timeZone}). Eventos de vários dias aparecem
              no dia de início.
              {events.data?.omitted
                ? ` ${events.data.omitted} evento(s) omitido(s) pelo limite.`
                : ''}
            </p>
          </Panel>
        </>
      )}
      <Modal
        open={!!form}
        onOpenChange={(v) => !v && setForm(null)}
        title={form?.event ? 'Editar compromisso' : 'Um espaço na sua agenda'}
        description="Compromissos pessoais, sem convidados ou notificações por e-mail."
        wide
      >
        {form && calendar && (
          <EventForm
            key={form.event?.id ?? 'new'}
            calendar={calendar}
            event={form.event}
            onProposal={receive}
            close={() => setForm(null)}
          />
        )}
      </Modal>
      <Modal
        open={!!detail}
        onOpenChange={(v) => {
          if (!v) {
            setDetail(null);
            setDeleting(false);
          }
        }}
        title={detail?.title ?? 'Compromisso'}
        description="Confira o evento antes de propor qualquer mudança."
      >
        {detail && (
          <>
            <Detail
              value={{
                start: detail.start,
                end: detail.end,
                timezone: calendar?.timezone,
                description: detail.description,
                location: detail.location,
                recurrence: detail.recurrence,
              }}
            />
            <div className="inline-actions" style={{ marginTop: 20 }}>
              <Button
                variant="secondary"
                disabled={!writable}
                onClick={() => {
                  setForm({ event: detail });
                  setDetail(null);
                }}
              >
                <Edit3 size={16} /> Propor alteração
              </Button>
              <Button variant="ghost" disabled={!writable} onClick={() => setDeleting((v) => !v)}>
                <Trash2 size={16} /> Propor exclusão
              </Button>
            </div>
            {deleting && (
              <form
                style={{ marginTop: 20 }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const args = {
                    data: {
                      calendarId: calendar!.id,
                      eventId: detail.id,
                      scope: String(f.get('scope')),
                    },
                  };
                  try {
                    receive(
                      await write.mutateAsync({
                        path: 'calendar/proposals',
                        data: { tool: 'calendar_delete', args },
                      }),
                      args,
                    );
                  } catch {
                    /* No deletion occurs before approval. */
                  }
                }}
              >
                <Field label="O que você pretende excluir?">
                  <select
                    name="scope"
                    defaultValue={
                      detail.recurringEventId
                        ? 'INSTANCE'
                        : detail.recurrence?.length
                          ? 'SERIES'
                          : 'EVENT'
                    }
                  >
                    <option value="EVENT">Evento individual</option>
                    <option value="INSTANCE">Somente esta ocorrência</option>
                    <option value="SERIES">Toda a série recorrente</option>
                  </select>
                </Field>
                <Button type="submit" variant="danger" busy={write.isPending}>
                  Preparar revisão da exclusão
                </Button>
              </form>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={!!proposal}
        onOpenChange={(v) => !v && setProposal(null)}
        title="Revise sua proposta"
        description="Revise os detalhes e decida se quer aplicar a alteração."
        wide
      >
        {proposal && (
          <>
            <Detail value={proposal.result.pendingApproval.preview} />
            <div style={{ marginTop: 20 }}>
              <ApprovalCard
                approval={{
                  id: proposal.result.pendingApproval.id,
                  toolName: proposal.result.pendingApproval.toolName,
                  arguments: proposal.args,
                  status:
                    !receipt.data || receipt.data.status === 'PENDING'
                      ? 'PENDING'
                      : receipt.data.status === 'SUCCEEDED'
                        ? 'APPROVED'
                        : receipt.data.status === 'CANCELLED'
                          ? 'REJECTED'
                          : 'PROCESSING',
                }}
                onDone={() => {
                  void receipt.refetch();
                  void events.refetch();
                }}
              />
            </div>
            {receipt.data && (
              <div className="answer-box">
                <h3>Estado da operação</h3>
                <Detail value={receipt.data} />
              </div>
            )}
            {['UNKNOWN', 'SENDING'].includes(String(receipt.data?.status)) && (
              <Button
                variant="secondary"
                busy={reconcile.isPending}
                onClick={async () => {
                  try {
                    await reconcile.mutateAsync({
                      path: `calendar/mutations/${proposal.result.mutationId}/reconcile`,
                    });
                    await receipt.refetch();
                  } catch {
                    /* Never repeat uncertain writes. */
                  }
                }}
              >
                Consultar confirmação no Google
              </Button>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={suggest}
        onOpenChange={setSuggest}
        title="Encontre um horário possível"
        description="Consulta calendários selecionados, disponibilidade e suas preferências de trabalho."
        wide
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            suggestions.mutate({
              path: 'calendar/suggestions',
              data: {
                start: toInstant(f.get('start')),
                end: toInstant(f.get('end')),
                minutes: Number(f.get('minutes')),
              },
            });
          }}
        >
          <div className="field-row">
            <Field label="A partir de">
              <input
                type="datetime-local"
                name="start"
                required
                defaultValue={localInput(new Date().toISOString())}
              />
            </Field>
            <Field label="Até">
              <input
                type="datetime-local"
                name="end"
                required
                defaultValue={localInput(addDays(new Date(), 7).toISOString())}
              />
            </Field>
          </div>
          <Field label="Duração em minutos">
            <input type="number" min={5} max={480} name="minutes" defaultValue={30} required />
          </Field>
          <Button type="submit" busy={suggestions.isPending}>
            <Search size={16} /> Consultar horários
          </Button>
        </form>
        {suggestions.data && (
          <div className="answer-box">
            <Detail value={suggestions.data} />
            <p className="muted" style={{ fontSize: '.75rem', marginTop: 15 }}>
              Sugestões não reservam horários. Para agendar, prepare uma proposta.
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}
