'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarDays, CheckSquare2, Columns3, Edit3, List, Plus, Trash2 } from 'lucide-react';
import {
  Badge,
  Button,
  Checkmark,
  Confirm,
  Empty,
  Failure,
  Field,
  IconButton,
  Modal,
  PageHeading,
  Pagination,
  Panel,
  SearchBox,
  Skeleton,
  Status,
} from '@/components/ui';
import { dateLabel, localInput, query, toInstant, useResource, useWrite } from '@/lib/api';
import type { Task } from '@/lib/types';
function TaskForm({
  task,
  parentId,
  close,
}: {
  task?: Task;
  parentId?: string;
  close: () => void;
}) {
  const write = useWrite(['tasks']);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const body = {
          title: String(data.get('title')).trim(),
          description: String(data.get('description') ?? ''),
          priority: String(data.get('priority')),
          status: String(data.get('status')),
          estimateMinutes: Number(data.get('estimateMinutes')),
          dueAt: toInstant(data.get('dueAt')),
          remindAt: toInstant(data.get('remindAt')),
          isPrivate: data.get('private') === 'on',
          ...(String(data.get('categoryName')).trim()
            ? { categoryName: String(data.get('categoryName')).trim() }
            : {}),
          ...(task ? { version: task.version } : {}),
          ...(parentId ? { parentId } : {}),
        };
        try {
          await write.mutateAsync({
            path: task ? `tasks/${task.id}` : 'tasks',
            method: task ? 'PATCH' : 'POST',
            data: body,
            success: task ? 'Tarefa atualizada.' : 'Seu próximo passo está na lista.',
          });
          close();
        } catch {
          /* Toast keeps form data available. */
        }
      }}
    >
      <Field label="O que precisa ser feito?">
        <input
          name="title"
          autoFocus
          required
          maxLength={300}
          defaultValue={task?.title}
          placeholder="Dê um nome claro ao seu próximo passo"
        />
      </Field>
      <Field label="Descrição">
        <textarea
          name="description"
          maxLength={4000}
          defaultValue={task?.description ?? ''}
          placeholder="Contexto, links ou detalhes importantes…"
        />
      </Field>
      <div className="field-row">
        <Field label="Prioridade">
          <select name="priority" defaultValue={task?.priority ?? 'MEDIUM'}>
            <option value="LOW">Baixa</option>
            <option value="MEDIUM">Média</option>
            <option value="HIGH">Alta</option>
            <option value="URGENT">Urgente</option>
          </select>
        </Field>
        <Field label="Estado">
          <select name="status" defaultValue={task?.status ?? 'TODO'}>
            <option value="TODO">A fazer</option>
            <option value="IN_PROGRESS">Em andamento</option>
            <option value="DONE">Concluída</option>
            <option value="CANCELLED">Cancelada</option>
          </select>
        </Field>
      </div>
      <div className="field-row">
        <Field label="Prazo">
          <input type="datetime-local" name="dueAt" defaultValue={localInput(task?.dueAt)} />
        </Field>
        <Field label="Lembrete">
          <input type="datetime-local" name="remindAt" defaultValue={localInput(task?.remindAt)} />
        </Field>
      </div>
      <div className="field-row">
        <Field label="Tempo estimado (minutos)">
          <input
            type="number"
            name="estimateMinutes"
            min={5}
            max={480}
            defaultValue={task?.estimateMinutes ?? 30}
            required
          />
        </Field>
        <Field label="Categoria">
          <input
            name="categoryName"
            maxLength={80}
            defaultValue={task?.category?.name ?? ''}
            placeholder="Ex.: Trabalho, pessoal"
          />
        </Field>
      </div>
      <label className="checkbox-label">
        <input type="checkbox" name="private" defaultChecked={task?.isPrivate ?? true} /> Manter
        esta tarefa privada para a IA
      </label>
      <div className="form-actions">
        <Button variant="secondary" type="button" onClick={close}>
          Cancelar
        </Button>
        <Button type="submit" busy={write.isPending}>
          {task ? 'Salvar alterações' : 'Criar tarefa'}
        </Button>
      </div>
    </form>
  );
}
export function Tasks() {
  const params = useSearchParams();
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [view, setView] = useState('list');
  const [form, setForm] = useState<{ task?: Task; parentId?: string } | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  useEffect(() => {
    if (params.get('nova') === '1') setForm({});
    if (params.get('task')) setDetail(params.get('task'));
  }, [params]);
  const tasks = useResource<Task[]>(
    'tasks' + query({ offset, status, priority, query: submitted }),
  );
  const selected = useResource<Task>(detail ? `tasks/${detail}` : null);
  const write = useWrite(['tasks']);
  const changeStatus = (task: Pick<Task, 'id' | 'version'>, next: string) =>
    write.mutate({
      path: `tasks/${task.id}`,
      method: 'PATCH',
      data: { version: task.version, status: next },
      success: next === 'DONE' ? 'Tarefa concluída.' : 'Estado atualizado.',
    });
  function row(task: Task) {
    return (
      <div className={`task-row ${task.status === 'DONE' ? 'done' : ''}`} key={task.id}>
        <button
          className="task-check"
          aria-label={`${task.status === 'DONE' ? 'Reabrir' : 'Concluir'} ${task.title}`}
          disabled={write.isPending}
          onClick={() => changeStatus(task, task.status === 'DONE' ? 'TODO' : 'DONE')}
        >
          <Checkmark checked={task.status === 'DONE'} />
        </button>
        <div className="task-content">
          <button className="row-title" onClick={() => setDetail(task.id)}>
            {task.title}
          </button>
          <div className="row-meta">
            <span className={task.overdue ? 'overdue' : ''}>
              <CalendarDays size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              {task.dueAt ? dateLabel(task.dueAt, true) : 'Sem prazo'}
            </span>
            {task.category && <span>{task.category.name}</span>}
            <Status value={task.status} />
            {task.parentId && <Badge>Subtarefa</Badge>}
          </div>
        </div>
        <Status value={task.priority} />
        <div className="row-actions">
          <IconButton
            icon={Edit3}
            label={`Editar ${task.title}`}
            onClick={() => setForm({ task })}
          />
          <Confirm
            title="Excluir tarefa?"
            description={`“${task.title}” será removida. Revise as subtarefas antes de confirmar.`}
            busy={write.isPending}
            onConfirm={() =>
              write.mutateAsync({
                path: `tasks/${task.id}?version=${task.version}`,
                method: 'DELETE',
                success: 'Tarefa excluída.',
              })
            }
          >
            <IconButton icon={Trash2} label={`Excluir ${task.title}`} />
          </Confirm>
        </div>
      </div>
    );
  }
  return (
    <>
      <PageHeading
        eyebrow="UM PASSO DE CADA VEZ"
        title="Tarefas"
        description="Do que você precisa cuidar? Dê um lugar a cada próximo passo."
      >
        <Button onClick={() => setForm({})}>
          <Plus size={17} /> Nova tarefa
        </Button>
      </PageHeading>
      <div className="toolbar">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(search);
            setOffset(0);
          }}
          className="inline-actions"
          style={{ flex: 1 }}
        >
          <SearchBox value={search} onChange={setSearch} placeholder="Buscar uma tarefa…" />
          <Button type="submit" variant="secondary">
            Buscar
          </Button>
        </form>
        <div className="inline-actions">
          <label>
            <span className="sr-only">Filtrar estado</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">Todos os estados</option>
              <option value="TODO">A fazer</option>
              <option value="IN_PROGRESS">Em andamento</option>
              <option value="DONE">Concluídas</option>
              <option value="CANCELLED">Canceladas</option>
            </select>
          </label>
          <label>
            <span className="sr-only">Filtrar prioridade</span>
            <select
              value={priority}
              onChange={(e) => {
                setPriority(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">Prioridades</option>
              <option value="URGENT">Urgente</option>
              <option value="HIGH">Alta</option>
              <option value="MEDIUM">Média</option>
              <option value="LOW">Baixa</option>
            </select>
          </label>
          <div className="segmented" aria-label="Modo de visualização">
            <button
              aria-label="Lista"
              aria-pressed={view === 'list'}
              className={view === 'list' ? 'active' : ''}
              onClick={() => setView('list')}
            >
              <List size={17} />
            </button>
            <button
              aria-label="Quadro"
              aria-pressed={view === 'board'}
              className={view === 'board' ? 'active' : ''}
              onClick={() => setView('board')}
            >
              <Columns3 size={17} />
            </button>
          </div>
        </div>
      </div>
      {tasks.isPending ? (
        <Panel>
          <Skeleton rows={6} />
        </Panel>
      ) : tasks.isError ? (
        <Failure error={tasks.error} retry={tasks.refetch} />
      ) : !tasks.data.length ? (
        <Panel>
          <Empty
            icon={CheckSquare2}
            title={
              submitted || status || priority
                ? 'Nenhuma tarefa por aqui'
                : 'Comece com uma coisa pequena'
            }
            description={
              submitted || status || priority
                ? 'Experimente ajustar seus filtros.'
                : 'Uma tarefa clara já é um ótimo primeiro passo. O resto vem no seu ritmo.'
            }
          >
            <Button variant="secondary" onClick={() => setForm({})}>
              <Plus size={16} /> Criar tarefa
            </Button>
          </Empty>
        </Panel>
      ) : view === 'list' ? (
        <Panel>
          {tasks.data.map(row)}
          <Pagination offset={offset} count={tasks.data.length} onChange={setOffset} />
        </Panel>
      ) : (
        <>
          <div className="kanban">
            {(['TODO', 'IN_PROGRESS', 'DONE'] as const).map((column) => (
              <section className="kanban-column" key={column}>
                <h2 className="kanban-title">
                  <Status value={column} />
                  <span>{tasks.data.filter((t) => t.status === column).length}</span>
                </h2>
                {tasks.data
                  .filter((t) => t.status === column)
                  .map((task) => (
                    <article className="kanban-card" key={task.id}>
                      <button className="row-title" onClick={() => setDetail(task.id)}>
                        {task.title}
                      </button>
                      <div className="row-meta">
                        <Status value={task.priority} />
                        <span>{task.dueAt ? dateLabel(task.dueAt) : 'Sem prazo'}</span>
                      </div>
                      <label>
                        <span className="sr-only">Mover {task.title}</span>
                        <select
                          value={task.status}
                          disabled={write.isPending}
                          onChange={(e) => changeStatus(task, e.target.value)}
                        >
                          <option value="TODO">A fazer</option>
                          <option value="IN_PROGRESS">Em andamento</option>
                          <option value="DONE">Concluída</option>
                          <option value="CANCELLED">Cancelada</option>
                        </select>
                      </label>
                    </article>
                  ))}
              </section>
            ))}
          </div>
          <Pagination offset={offset} count={tasks.data.length} onChange={setOffset} />
          <p className="muted" style={{ fontSize: '.75rem', marginTop: 10 }}>
            Quadro da página atual. Tarefas canceladas aparecem no modo lista.
          </p>
        </>
      )}
      <Modal
        open={!!form}
        onOpenChange={(v) => !v && setForm(null)}
        title={
          form?.task
            ? 'Editar tarefa'
            : form?.parentId
              ? 'Nova subtarefa'
              : 'Qual é o próximo passo?'
        }
        description="Defina o que importa. Os detalhes ajudam a encontrar seu ritmo."
      >
        {form && (
          <TaskForm
            key={form.task?.id ?? form.parentId ?? 'new'}
            task={form.task}
            parentId={form.parentId}
            close={() => setForm(null)}
          />
        )}
      </Modal>
      <Modal
        open={!!detail}
        onOpenChange={(v) => !v && setDetail(null)}
        title={selected.data?.title ?? 'Detalhes da tarefa'}
        description="Seu próximo passo, com todo o contexto."
      >
        {selected.isPending ? (
          <Skeleton rows={3} />
        ) : selected.isError ? (
          <Failure error={selected.error} retry={selected.refetch} />
        ) : (
          selected.data && (
            <>
              <div className="inline-actions">
                <Status value={selected.data.status} />
                <Status value={selected.data.priority} />
                {selected.data.isPrivate && <Badge>Privada</Badge>}
              </div>
              <p className="task-description">
                {selected.data.description || 'Sem descrição adicional.'}
              </p>
              <div className="row-meta">
                <span>
                  Prazo:{' '}
                  {selected.data.dueAt ? dateLabel(selected.data.dueAt, true) : 'não definido'}
                </span>
                <span>{selected.data.estimateMinutes} min estimados</span>
              </div>
              <div className="subtask-list">
                {selected.data.children?.map((child) => (
                  <div className="task-row" key={child.id}>
                    <button
                      className="task-check"
                      disabled={write.isPending}
                      aria-label={`Alternar ${child.title}`}
                      onClick={() => changeStatus(child, child.status === 'DONE' ? 'TODO' : 'DONE')}
                    >
                      <Checkmark checked={child.status === 'DONE'} />
                    </button>
                    <button className="row-title" onClick={() => setDetail(child.id)}>
                      {child.title}
                    </button>
                  </div>
                ))}
              </div>
              <div className="inline-actions">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setForm({ task: selected.data });
                    setDetail(null);
                  }}
                >
                  <Edit3 size={16} /> Editar
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setForm({ parentId: selected.data.id });
                    setDetail(null);
                  }}
                >
                  <Plus size={16} /> Adicionar subtarefa
                </Button>
              </div>
            </>
          )
        )}
      </Modal>
    </>
  );
}
