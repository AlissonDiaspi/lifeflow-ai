'use client';
import { useState } from 'react';
import {
  CalendarClock,
  Edit3,
  Layers3,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import {
  Button,
  Confirm,
  Detail,
  Empty,
  Failure,
  Field,
  IconButton,
  Modal,
  PageHeading,
  Pagination,
  Panel,
  PanelTitle,
  Skeleton,
  Status,
  label,
} from '@/components/ui';
import { dateLabel, localInput, toInstant, useResource, useWrite } from '@/lib/api';
import type { Account, AutomationRule, AutomationRun, Routine, Series } from '@/lib/types';
import { Toggle } from './knowledge';
type EditableSeries = Series & {
  startsAt?: string;
  until?: string | null;
  interval?: number;
  weekdays?: number[];
  description?: string | null;
  priority?: string;
};
function RecurrenceFields({ series }: { series?: EditableSeries }) {
  const [frequency, setFrequency] = useState(series?.frequency ?? 'DAILY');
  return (
    <>
      <div className="field-row">
        <Field label="Frequência">
          <select name="frequency" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
            <option value="DAILY">Diariamente</option>
            <option value="WEEKLY">Semanalmente</option>
            <option value="MONTHLY">Mensalmente</option>
          </select>
        </Field>
        <Field label="A cada quantos períodos?">
          <input
            type="number"
            name="interval"
            min={1}
            max={365}
            required
            defaultValue={series?.interval ?? 1}
          />
        </Field>
      </div>
      {frequency === 'WEEKLY' && (
        <fieldset
          style={{
            border: '1px solid var(--border)',
            borderRadius: 8,
            margin: '0 0 18px',
            padding: 12,
          }}
        >
          <legend style={{ fontSize: '.875rem' }}>Dias da semana (opcional)</legend>
          <div className="inline-actions">
            {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((day, i) => (
              <label
                key={day}
                className="checkbox-label"
                style={{ margin: '5px 0', fontSize: '.8125rem' }}
              >
                <input
                  type="checkbox"
                  name="weekdays"
                  value={i}
                  defaultChecked={series?.weekdays?.includes(i)}
                />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="field-row">
        <Field label="Primeiro horário">
          <input
            name="startsAt"
            type="datetime-local"
            required
            defaultValue={localInput(series?.startsAt)}
          />
        </Field>
        <Field label="Repetir até (opcional)">
          <input name="until" type="datetime-local" defaultValue={localInput(series?.until)} />
        </Field>
      </div>
      <Field label="Fuso da recorrência">
        <input
          name="timezone"
          maxLength={80}
          required
          defaultValue={series?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
          placeholder="America/Bahia"
        />
      </Field>
    </>
  );
}
function RoutineForm({
  routine,
  series,
  kind,
  close,
}: {
  routine?: Routine;
  series?: EditableSeries;
  kind: 'routine' | 'series';
  close: () => void;
}) {
  const [steps, setSteps] = useState([{ id: crypto.randomUUID() }]);
  const write = useWrite(['tasks']);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const recurrence = {
          frequency: String(f.get('frequency')),
          interval: Number(f.get('interval')),
          startsAt: toInstant(f.get('startsAt')),
          timezone: String(f.get('timezone')),
          ...(f.get('until') ? { until: toInstant(f.get('until')) } : {}),
          ...(f.getAll('weekdays').length ? { weekdays: f.getAll('weekdays').map(Number) } : {}),
        };
        const body = routine
          ? { version: routine.version, name: String(f.get('name')) }
          : kind === 'routine'
            ? {
                name: String(f.get('name')),
                ...recurrence,
                steps: steps.map((s, i) => ({
                  title: String(f.get(`title-${s.id}`)).trim(),
                  estimateMinutes: Number(f.get(`minutes-${s.id}`)),
                  isPrivate: true,
                  ...(i === 0 ? { offsetMinutes: 0 } : {}),
                })),
              }
            : series
              ? {
                  version: series.version,
                  task: {
                    title: String(f.get('name')),
                    estimateMinutes: Number(f.get('minutes')),
                    isPrivate: true,
                  },
                  recurrence,
                }
              : {
                  task: {
                    title: String(f.get('name')),
                    estimateMinutes: Number(f.get('minutes')),
                    isPrivate: true,
                  },
                  ...recurrence,
                };
        const path = kind === 'routine' ? 'tasks/routines' : 'tasks/series';
        try {
          await write.mutateAsync({
            path: routine ? `${path}/${routine.id}` : series ? `${path}/${series.id}` : path,
            method: routine || series ? 'PATCH' : 'POST',
            data: body,
            success: 'Organização salva.',
          });
          close();
        } catch {
          /* Keep recurrence inputs after validation errors. */
        }
      }}
    >
      <Field label={kind === 'routine' ? 'Nome da rotina' : 'Nome da tarefa recorrente'}>
        <input
          name="name"
          required
          maxLength={kind === 'routine' ? 200 : 300}
          defaultValue={routine?.name ?? series?.title}
          placeholder={
            kind === 'routine'
              ? 'Ex.: Começar o dia com clareza'
              : 'Ex.: Revisar as prioridades da semana'
          }
        />
      </Field>
      {!routine && (
        <>
          <RecurrenceFields series={series} />
          {kind === 'series' ? (
            <Field label="Tempo estimado (minutos)">
              <input
                name="minutes"
                type="number"
                min={5}
                max={480}
                required
                defaultValue={series?.estimateMinutes ?? 30}
              />
            </Field>
          ) : (
            <>
              <h3 style={{ marginBottom: 14 }}>Passos da rotina</h3>
              {steps.map((s, i) => (
                <div className="step-editor" key={s.id}>
                  <Field label={`Passo ${i + 1}`}>
                    <input
                      name={`title-${s.id}`}
                      required
                      maxLength={300}
                      placeholder="O que você vai fazer?"
                    />
                  </Field>
                  <div className="inline-actions">
                    <Field label="Duração em minutos">
                      <input
                        name={`minutes-${s.id}`}
                        type="number"
                        min={5}
                        max={480}
                        defaultValue={15}
                        required
                      />
                    </Field>
                    {steps.length > 1 && (
                      <IconButton
                        type="button"
                        icon={X}
                        label={`Remover passo ${i + 1}`}
                        onClick={() => setSteps((v) => v.filter((step) => step.id !== s.id))}
                      />
                    )}
                  </div>
                </div>
              ))}
              <Button
                variant="ghost"
                type="button"
                disabled={steps.length >= 20}
                onClick={() => setSteps((v) => [...v, { id: crypto.randomUUID() }])}
              >
                <Plus size={16} /> Adicionar passo
              </Button>
            </>
          )}
        </>
      )}
      <p className="muted" style={{ fontSize: '.8125rem', marginTop: 18 }}>
        {routine
          ? 'A frequência e os passos existentes são preservados. Você pode gerenciar cada tarefa recorrente na aba ao lado.'
          : 'As tarefas são criadas em segundo plano na frequência escolhida. Os horários seguem o fuso do seu navegador.'}
      </p>
      <div className="form-actions">
        <Button variant="secondary" type="button" onClick={close}>
          Cancelar
        </Button>
        <Button type="submit" busy={write.isPending}>
          Salvar
        </Button>
      </div>
    </form>
  );
}
export function Routines() {
  const [tab, setTab] = useState('routines');
  const [form, setForm] = useState<{
    kind: 'routine' | 'series';
    routine?: Routine;
    series?: EditableSeries;
  } | null>(null);
  const routines = useResource<Routine[]>('tasks/routines');
  const series = useResource<EditableSeries[]>('tasks/series');
  const write = useWrite(['tasks']);
  const source = tab === 'routines' ? routines : series;
  return (
    <>
      <PageHeading
        eyebrow="PEQUENOS HÁBITOS, MAIS CONSTÂNCIA"
        title="Rotinas"
        description="Crie uma estrutura leve para o que faz parte da sua vida."
      >
        <Button onClick={() => setForm({ kind: tab === 'routines' ? 'routine' : 'series' })}>
          <Plus size={17} /> {tab === 'routines' ? 'Nova rotina' : 'Nova recorrência'}
        </Button>
      </PageHeading>
      <div className="tabs" role="tablist" aria-label="Rotinas e recorrências">
        <button
          role="tab"
          aria-selected={tab === 'routines'}
          className={`tab ${tab === 'routines' ? 'active' : ''}`}
          onClick={() => setTab('routines')}
        >
          Minhas rotinas
        </button>
        <button
          role="tab"
          aria-selected={tab === 'series'}
          className={`tab ${tab === 'series' ? 'active' : ''}`}
          onClick={() => setTab('series')}
        >
          Tarefas recorrentes
        </button>
      </div>
      {source.isPending ? (
        <Panel>
          <Skeleton />
        </Panel>
      ) : source.isError ? (
        <Failure error={source.error} retry={source.refetch} />
      ) : !source.data.length ? (
        <Panel>
          <Empty
            icon={Layers3}
            title="Crie um ritmo que combina com você"
            description="Agrupe pequenos passos em uma rotina ou defina uma tarefa que se repete."
          />
        </Panel>
      ) : tab === 'routines' ? (
        <div className="two-col">
          {routines.data?.map((r) => (
            <article key={r.id} className="routine-card">
              <div className="routine-top">
                <span className="art-icon green">
                  <Layers3 size={23} />
                </span>
                <div>
                  <h3>{r.name}</h3>
                  <p>
                    {r.series.length} passo(s) · {r.isActive ? 'Ativa' : 'Pausada'}
                  </p>
                </div>
                <Toggle
                  label={`Ativar ${r.name}`}
                  checked={r.isActive}
                  disabled={write.isPending}
                  onChange={(isActive) =>
                    write.mutate({
                      path: `tasks/routines/${r.id}`,
                      method: 'PATCH',
                      data: { version: r.version, isActive },
                      success: 'Rotina atualizada.',
                    })
                  }
                />
              </div>
              {r.series.map((s) => (
                <div key={s.id} className="routine-step">
                  <span />
                  <span>{s.title}</span>
                  <small>
                    {s.estimateMinutes} min · {label(s.frequency)}
                  </small>
                </div>
              ))}
              <div className="inline-actions" style={{ marginTop: 18 }}>
                <Button variant="ghost" onClick={() => setForm({ kind: 'routine', routine: r })}>
                  <Edit3 size={15} /> Editar nome
                </Button>
                <Confirm
                  title="Excluir rotina?"
                  description="Você vai excluir a rotina e suas séries. Nenhuma nova tarefa será criada a partir delas."
                  busy={write.isPending}
                  onConfirm={() =>
                    write.mutateAsync({
                      path: `tasks/routines/${r.id}?version=${r.version}`,
                      method: 'DELETE',
                      success: 'Rotina removida.',
                    })
                  }
                >
                  <IconButton icon={Trash2} label={`Excluir ${r.name}`} />
                </Confirm>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <Panel>
          {series.data?.map((s) => (
            <div className="list-row" key={s.id}>
              <span className="art-icon green">
                <CalendarClock size={22} />
              </span>
              <div className="list-row-main">
                <strong>{s.title}</strong>
                <p>
                  {label(s.frequency)} · {s.timezone}
                  {s.routineId ? ' · pertence a uma rotina' : ''}
                </p>
                <small>
                  Próxima ocorrência:{' '}
                  {s.nextOccurrenceAt ? dateLabel(s.nextOccurrenceAt, true) : 'Não programada'}
                </small>
              </div>
              <Toggle
                label={`Ativar ${s.title}`}
                checked={s.isActive}
                disabled={write.isPending}
                onChange={(isActive) =>
                  write.mutate({
                    path: `tasks/series/${s.id}`,
                    method: 'PATCH',
                    data: { version: s.version, isActive },
                    success: 'Recorrência atualizada.',
                  })
                }
              />
              <IconButton
                icon={Edit3}
                label={`Editar ${s.title}`}
                onClick={() => setForm({ kind: 'series', series: s })}
              />
              <Confirm
                title="Excluir recorrência?"
                description="Novas ocorrências deixarão de ser geradas por esta série."
                busy={write.isPending}
                onConfirm={() =>
                  write.mutateAsync({
                    path: `tasks/series/${s.id}?version=${s.version}`,
                    method: 'DELETE',
                    success: 'Recorrência removida.',
                  })
                }
              >
                <IconButton icon={Trash2} label={`Excluir ${s.title}`} />
              </Confirm>
            </div>
          ))}
        </Panel>
      )}
      <Modal
        open={!!form}
        onOpenChange={(v) => !v && setForm(null)}
        title={
          form?.routine
            ? 'Editar rotina'
            : form?.series
              ? 'Editar recorrência'
              : form?.kind === 'routine'
                ? 'Um novo ritmo para o seu dia'
                : 'Uma tarefa que se repete'
        }
        description="Defina frequência, fuso e próximos passos."
        wide
      >
        {form && (
          <RoutineForm
            key={form.routine?.id ?? form.series?.id ?? form.kind}
            {...form}
            close={() => setForm(null)}
          />
        )}
      </Modal>
    </>
  );
}

function AutomationForm({ close }: { close: () => void }) {
  const [trigger, setTrigger] = useState('SCHEDULE');
  const [action, setAction] = useState('WEEKLY_PLAN');
  const [frequency, setFrequency] = useState('WEEKLY');
  const accounts = useResource<Account[]>('integrations/gmail/accounts');
  const write = useWrite(['automations']);
  const email = action === 'EMAIL_DIGEST' || action === 'SUGGEST_TASK';
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const [hour, minute] = String(f.get('time') ?? '08:00')
          .split(':')
          .map(Number);
        const data = {
          name: String(f.get('name')).trim(),
          trigger,
          action,
          timezone: String(f.get('timezone')),
          ...(trigger === 'SCHEDULE'
            ? {
                frequency,
                hour,
                minute,
                ...(frequency === 'WEEKLY' ? { weekday: Number(f.get('weekday')) } : {}),
              }
            : {}),
          ...(email
            ? {
                accountId: String(f.get('accountId')),
                conditions: {
                  unreadOnly: f.get('unreadOnly') === 'on',
                  importantOnly: f.get('importantOnly') === 'on',
                  ...(action === 'SUGGEST_TASK'
                    ? { dueWithinDays: Number(f.get('dueWithinDays') ?? 7) }
                    : {}),
                },
              }
            : {}),
        };
        try {
          await write.mutateAsync({
            path: 'automations/rules',
            data,
            success: 'Regra criada. Você pode pausar a qualquer momento.',
          });
          close();
        } catch {
          /* Explicit schedule values remain visible. */
        }
      }}
    >
      <Field label="Nome da automação">
        <input name="name" required maxLength={120} placeholder="Ex.: Minha revisão da semana" />
      </Field>
      <Field label="Quando acontece?">
        <select
          value={trigger}
          onChange={(e) => {
            setTrigger(e.target.value);
            setAction(
              e.target.value === 'GMAIL_DEADLINE'
                ? 'SUGGEST_TASK'
                : e.target.value === 'CALENDAR_CHANGED'
                  ? 'CHECK_CONFLICTS'
                  : 'WEEKLY_PLAN',
            );
          }}
        >
          <option value="SCHEDULE">Em um horário definido</option>
          <option value="GMAIL_DEADLINE">Ao identificar prazo em um e-mail</option>
          <option value="CALENDAR_CHANGED">Quando a agenda mudar</option>
        </select>
      </Field>
      <Field label="O que deve fazer?">
        <select value={action} onChange={(e) => setAction(e.target.value)}>
          {(trigger === 'GMAIL_DEADLINE'
            ? ['SUGGEST_TASK']
            : trigger === 'CALENDAR_CHANGED'
              ? ['CHECK_CONFLICTS']
              : ['WEEKLY_PLAN', 'CHECK_CONFLICTS', 'EMAIL_DIGEST']
          ).map((a) => (
            <option key={a} value={a}>
              {label(a)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Fuso horário">
        <input
          name="timezone"
          required
          maxLength={80}
          defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone}
        />
      </Field>
      {trigger === 'SCHEDULE' && (
        <>
          <div className="field-row">
            <Field label="Frequência">
              <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="DAILY">Diariamente</option>
                <option value="WEEKLY">Semanalmente</option>
              </select>
            </Field>
            <Field label="Horário">
              <input name="time" type="time" required defaultValue="08:00" />
            </Field>
          </div>
          {frequency === 'WEEKLY' && (
            <Field label="Dia da semana">
              <select name="weekday" defaultValue="1">
                {[
                  'Domingo',
                  'Segunda-feira',
                  'Terça-feira',
                  'Quarta-feira',
                  'Quinta-feira',
                  'Sexta-feira',
                  'Sábado',
                ].map((day, i) => (
                  <option value={i} key={day}>
                    {day}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      )}
      {email && (
        <>
          <Field label="Conta Gmail">
            <select name="accountId" required defaultValue="">
              <option value="" disabled>
                Selecione uma conta conectada
              </option>
              {accounts.data
                ?.filter((a) => a.isActive !== false)
                .map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.email}
                  </option>
                ))}
            </select>
          </Field>
          <label className="checkbox-label">
            <input name="unreadOnly" type="checkbox" /> Somente não lidos
          </label>
          <label className="checkbox-label">
            <input name="importantOnly" type="checkbox" /> Somente importantes
          </label>
          {action === 'SUGGEST_TASK' && (
            <Field label="Prazo nos próximos dias">
              <input name="dueWithinDays" type="number" min={1} max={90} defaultValue={7} />
            </Field>
          )}
        </>
      )}
      <div className="warning-box">
        A regra ficará ativa e será executada em segundo plano, dentro dos limites diários.
        Ações sensíveis ainda precisam da sua aprovação.
      </div>
      <div className="form-actions">
        <Button variant="secondary" type="button" onClick={close}>
          Cancelar
        </Button>
        <Button
          type="submit"
          busy={write.isPending}
          disabled={email && !accounts.data?.some((a) => a.isActive !== false)}
        >
          Criar regra
        </Button>
      </div>
    </form>
  );
}
export function Automations() {
  const [tab, setTab] = useState('rules');
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [run, setRun] = useState<string | null>(null);
  const rules = useResource<AutomationRule[]>('automations/rules');
  const history = useResource<AutomationRun[]>(
    tab === 'runs' ? `automations/runs?offset=${offset}` : null,
  );
  const selected = useResource<AutomationRun>(run ? `automations/runs/${run}` : null);
  const write = useWrite<AutomationRun>(['automations']);
  const limits = useResource<Record<string, unknown>>('automations/limits');
  return (
    <>
      <PageHeading
        eyebrow="MENOS REPETIÇÃO, MAIS INTENÇÃO"
        title="Automações"
        description="Defina o que se repete. Acompanhe cada execução e mantenha o controle."
      >
        <Button onClick={() => setOpen(true)}>
          <Plus size={17} /> Nova automação
        </Button>
      </PageHeading>
      <div className="toolbar">
        <div
          className="tabs"
          role="tablist"
          aria-label="Automações"
          style={{ marginBottom: 0, flex: 1 }}
        >
          <button
            role="tab"
            aria-selected={tab === 'rules'}
            className={`tab ${tab === 'rules' ? 'active' : ''}`}
            onClick={() => setTab('rules')}
          >
            Minhas regras
          </button>
          <button
            role="tab"
            aria-selected={tab === 'runs'}
            className={`tab ${tab === 'runs' ? 'active' : ''}`}
            onClick={() => setTab('runs')}
          >
            Histórico de execuções
          </button>
          <button
            role="tab"
            aria-selected={tab === 'limits'}
            className={`tab ${tab === 'limits' ? 'active' : ''}`}
            onClick={() => setTab('limits')}
          >
            Limites de uso
          </button>
        </div>
        <Button
          variant="ghost"
          onClick={() => {
            if (tab === 'rules') void rules.refetch();
            else if (tab === 'runs') void history.refetch();
            else void limits.refetch();
          }}
        >
          <RefreshCw size={16} /> Atualizar
        </Button>
      </div>
      {tab === 'rules' ? (
        <Panel>
          {rules.isPending ? (
            <Skeleton />
          ) : rules.isError ? (
            <Failure error={rules.error} retry={rules.refetch} />
          ) : !rules.data.length ? (
            <Empty
              icon={Workflow}
              title="Deixe o repetitivo mais leve"
              description="Comece com um planejamento semanal ou uma verificação de conflitos. Você acompanha tudo por aqui."
            />
          ) : (
            rules.data.map((rule) => (
              <div className="automation-row" key={rule.id}>
                <span className="art-icon green">
                  <Workflow size={23} />
                </span>
                <div>
                  <h3>{rule.name}</h3>
                  <p>
                    {label(rule.action)} · {label(rule.trigger)}
                  </p>
                  <p>
                    {rule.nextRunAt
                      ? `Próxima: ${dateLabel(rule.nextRunAt, true)}`
                      : 'Aguardando gatilho'}{' '}
                    · {rule.timezone}
                  </p>
                </div>
                <Toggle
                  checked={rule.enabled}
                  disabled={write.isPending}
                  label={`Ativar ${rule.name}`}
                  onChange={(enabled) =>
                    write.mutate({
                      path: `automations/rules/${rule.id}`,
                      method: 'PATCH',
                      data: { enabled },
                      success: enabled ? 'Regra ativada.' : 'Regra pausada.',
                    })
                  }
                />
                <Confirm
                  title="Executar esta regra agora?"
                  description="O LifeFlow vai executar a regra em segundo plano. Confira o resultado e os pedidos de aprovação no histórico."
                  dangerous={false}
                  busy={write.isPending}
                  onConfirm={async () => {
                    const result = await write.mutateAsync({
                      path: `automations/rules/${rule.id}/run`,
                      data: { idempotencyKey: crypto.randomUUID() },
                      success: 'Execução solicitada. Acompanhe pelo histórico.',
                    });
                    setRun(result.id);
                  }}
                >
                  <IconButton icon={Play} label={`Executar ${rule.name}`} />
                </Confirm>
              </div>
            ))
          )}
        </Panel>
      ) : tab === 'runs' ? (
        <Panel>
          {history.isPending ? (
            <Skeleton />
          ) : history.isError ? (
            <Failure error={history.error} retry={history.refetch} />
          ) : !history.data.length ? (
            <Empty
              icon={CalendarClock}
              title="O histórico começa com a primeira execução"
              description="Veja o andamento, os resultados, as novas tentativas e os pedidos de aprovação."
            />
          ) : (
            history.data.map((r) => (
              <div className="run-row" key={r.id}>
                <div>
                  <button className="row-title" onClick={() => setRun(r.id)}>
                    {rules.data?.find(
                      (rule) => rule.id === (r as AutomationRun & { ruleId?: string }).ruleId,
                    )?.name ?? 'Execução de automação'}
                  </button>
                  <p>{dateLabel(r.createdAt, true)}</p>
                </div>
                <Status value={r.status} />
                <Button variant="ghost" onClick={() => setRun(r.id)}>
                  Ver detalhes
                </Button>
              </div>
            ))
          )}
          {history.data && (
            <Pagination offset={offset} count={history.data.length} onChange={setOffset} />
          )}
        </Panel>
      ) : (
        <Panel className="panel-pad">
          <PanelTitle
            title="Uso diário"
            subtitle="Os limites são renovados à meia-noite no horário UTC."
          />
          {limits.isPending ? (
            <Skeleton rows={3} />
          ) : limits.isError ? (
            <Failure error={limits.error} retry={limits.refetch} />
          ) : (
            <Detail value={limits.data} />
          )}
        </Panel>
      )}
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Uma regra para simplificar"
        description="Escolha um gatilho e uma ação compatível."
      >
        <AutomationForm close={() => setOpen(false)} />
      </Modal>
      <Modal
        open={!!run}
        onOpenChange={(v) => !v && setRun(null)}
        title="Detalhes da execução"
        description="Confira o estado registrado antes de iniciar outra execução."
        wide
      >
        {selected.isPending ? (
          <Skeleton />
        ) : selected.isError ? (
          <Failure error={selected.error} retry={selected.refetch} />
        ) : (
          selected.data && (
            <>
              <Status value={selected.data.status} />
              <div style={{ marginBlock: 18 }}>
                <Detail
                  value={{
                    result: selected.data.result,
                    createdAt: selected.data.createdAt,
                    ...('lastError' in selected.data
                      ? {
                          error: (selected.data as AutomationRun & { lastError?: string })
                            .lastError,
                        }
                      : {}),
                    ...('history' in selected.data
                      ? {
                          attempts: (selected.data as AutomationRun & { history: unknown }).history,
                        }
                      : {}),
                  }}
                />
              </div>
              <div className="inline-actions">
                <Button variant="secondary" onClick={() => void selected.refetch()}>
                  <RefreshCw size={16} /> Atualizar estado
                </Button>
                {['QUEUED', 'RUNNING', 'RETRY_WAIT', 'WAITING_APPROVAL'].includes(
                  selected.data.status,
                ) && (
                  <Confirm
                    title="Cancelar execução?"
                    description="O LifeFlow vai interromper as etapas que ainda podem ser canceladas. As ações já confirmadas serão mantidas."
                    busy={write.isPending}
                    onConfirm={() =>
                      write.mutateAsync({
                        path: `automations/runs/${selected.data.id}/cancel`,
                        success: 'Cancelamento solicitado.',
                      })
                    }
                  >
                    <Button variant="ghost">Cancelar execução</Button>
                  </Confirm>
                )}
                {selected.data.status === 'WAITING_APPROVAL' && (
                  <>
                    <Confirm
                      title="Aplicar esta sugestão?"
                      description="Revise o resultado acima. A aprovação aplica somente os dados vinculados a esta execução."
                      dangerous={false}
                      busy={write.isPending}
                      onConfirm={() =>
                        write.mutateAsync({
                          path: `automations/runs/${selected.data.id}/decision`,
                          data: { approved: true },
                          success: 'Decisão registrada.',
                        })
                      }
                    >
                      <Button>Aprovar sugestão</Button>
                    </Confirm>
                    <Button
                      variant="secondary"
                      disabled={write.isPending}
                      onClick={() =>
                        write.mutate({
                          path: `automations/runs/${selected.data.id}/decision`,
                          data: { approved: false },
                          success: 'Sugestão recusada.',
                        })
                      }
                    >
                      Recusar
                    </Button>
                  </>
                )}
              </div>
            </>
          )
        )}
      </Modal>
    </>
  );
}
