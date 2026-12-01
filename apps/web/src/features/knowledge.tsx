'use client';
import { useRef, useState, type FormEvent } from 'react';
import {
  Brain,
  Download,
  Edit3,
  FileText,
  History,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAI } from '@/components/providers';
import { DocumentSummary } from '@/components/results';
import {
  AIHint,
  Badge,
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
  SearchBox,
  Skeleton,
  Status,
} from '@/components/ui';
import { dateLabel, formatBytes, localInput, toInstant, useResource, useWrite } from '@/lib/api';
import type { Document, Memory, SearchHit } from '@/lib/types';

export function SearchResults({
  hits,
  onOpen,
}: {
  hits: SearchHit[];
  onOpen?: (id: string) => void;
}) {
  return !hits.length ? (
    <Empty
      icon={Search}
      title="Nenhuma evidência encontrada"
      description="Experimente outras palavras ou confira se os arquivos já foram processados."
    />
  ) : (
    <div>
      {hits.map((h, i) => (
        <article className="search-result" key={h.reference ?? h.id ?? i}>
          {onOpen && (h.documentId || h.id) ? (
            <button className="row-title" onClick={() => onOpen((h.documentId ?? h.id)!)}>
              {h.title || h.subject || 'Abrir resultado'}
            </button>
          ) : (
            <strong>{h.title || h.subject || 'Trecho encontrado'}</strong>
          )}
          <p>{h.text || h.content || h.snippet}</p>
          <small>
            {h.reference}
            {h.location ? ` · ${h.location}` : ''}
          </small>
        </article>
      ))}
    </div>
  );
}
export function Documents() {
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('files');
  const [detail, setDetail] = useState<string | null>(null);
  const [versionTarget, setVersionTarget] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState('text');
  const [selection, setSelection] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const versions = useRef<HTMLInputElement>(null);
  const ai = useAI();
  const documents = useResource<Document[]>(`documents?offset=${offset}`);
  const selected = useResource<Document>(detail ? `documents/${detail}` : null);
  const chunks = useResource<{ id: string; location: string; text: string }[]>(
    detail ? `documents/${detail}/chunks` : null,
  );
  const write = useWrite<Document>(['documents']);
  const searcher = useWrite<SearchHit[]>();
  const answer = useWrite<Record<string, unknown>>();
  async function upload(file: File | undefined, target?: string | null) {
    if (!file) return;
    if (file.size === 0 || file.size > 10 * 1024 * 1024) {
      toast.error('Escolha um arquivo de até 10 MB, com conteúdo.');
      return;
    }
    if (!/\.(txt|md|pdf|docx)$/i.test(file.name)) {
      toast.error('Use PDF, DOCX, TXT ou Markdown.');
      return;
    }
    const data = new FormData();
    data.append('file', file);
    try {
      await write.mutateAsync({
        path: target ? `documents/${target}/versions` : 'documents',
        data,
        success: target
          ? 'Nova versão recebida para processamento.'
          : 'Arquivo recebido para processamento.',
      });
      if (input.current) input.current.value = '';
      if (versions.current) versions.current.value = '';
    } catch {
      /* The file is never resent automatically. */
    }
  }
  const filtered =
    documents.data?.filter((d) =>
      d.title.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')),
    ) ?? [];
  function ask(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    searcher.mutate({
      path: 'documents/search',
      data: { query: question, mode, documentIds: selection.length ? selection : undefined },
    });
  }
  return (
    <>
      <PageHeading
        eyebrow="CONHECIMENTO AO SEU ALCANCE"
        title="Documentos"
        description="Guarde o contexto. Encontre as respostas nas suas próprias fontes."
      >
        <Button onClick={() => input.current?.click()} busy={write.isPending}>
          <Upload size={17} /> Adicionar arquivo
        </Button>
      </PageHeading>
      {!ai.allowed && <AIHint />}
      <input
        ref={input}
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept=".txt,.md,.pdf,.docx"
        aria-label="Arquivo para upload"
        onChange={(e) => void upload(e.target.files?.[0])}
      />
      <input
        ref={versions}
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept=".txt,.md,.pdf,.docx"
        aria-label="Nova versão do arquivo"
        onChange={(e) => void upload(e.target.files?.[0], versionTarget)}
      />
      <div className="tabs" role="tablist" aria-label="Área de documentos">
        <button
          role="tab"
          aria-selected={tab === 'files'}
          className={`tab ${tab === 'files' ? 'active' : ''}`}
          onClick={() => setTab('files')}
        >
          Minha biblioteca
        </button>
        <button
          role="tab"
          aria-selected={tab === 'search'}
          className={`tab ${tab === 'search' ? 'active' : ''}`}
          onClick={() => setTab('search')}
        >
          Buscar e consultar
        </button>
      </div>
      {tab === 'files' ? (
        <>
          <div
            className={`upload-zone ${drag ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              if (!write.isPending) void upload(e.dataTransfer.files[0]);
            }}
          >
            <Upload size={27} strokeWidth={1.5} />
            <div>
              <strong>
                {write.isPending
                  ? 'Recebendo seu arquivo…'
                  : 'Um lugar para o que você quer guardar'}
              </strong>
              <p>Arraste um arquivo ou escolha no computador. PDF, DOCX, TXT e MD · até 10 MB.</p>
            </div>
            <Button
              variant="secondary"
              disabled={write.isPending}
              onClick={() => input.current?.click()}
            >
              Escolher arquivo
            </Button>
          </div>
          <div className="toolbar">
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder="Filtrar arquivos nesta página…"
            />
            <Button variant="ghost" onClick={() => void documents.refetch()}>
              <RefreshCw size={16} /> Atualizar estados
            </Button>
          </div>
          {documents.isPending ? (
            <Panel>
              <Skeleton rows={4} />
            </Panel>
          ) : documents.isError ? (
            <Failure error={documents.error} retry={documents.refetch} />
          ) : !filtered.length ? (
            <Panel>
              <Empty
                icon={FileText}
                title={search ? 'Nenhum arquivo com esse nome' : 'Sua biblioteca começa aqui'}
                description="Guarde documentos e encontre trechos com busca local. A geração de respostas depende de uma modalidade de IA compatível."
              />
            </Panel>
          ) : (
            <>
              <div className="documents-grid">
                {filtered.map((d) => {
                  const rev = d.revisions[0];
                  return (
                    <article className="document-card" key={d.id}>
                      <div className="doc-top">
                        <span className="art-icon blue">
                          <FileText size={23} />
                        </span>
                        <Status value={rev?.status} />
                      </div>
                      <button className="row-title" onClick={() => setDetail(d.id)}>
                        <h3>{d.title}</h3>
                      </button>
                      <p>
                        {rev?.format.toUpperCase()} · {rev ? formatBytes(rev.byteSize) : '—'} ·
                        versão {d.currentVersion}
                      </p>
                      <div className="doc-bottom">
                        <span>{dateLabel(d.updatedAt)}</span>
                        <button
                          className="row-title"
                          style={{ fontSize: '.75rem', color: 'var(--accent)' }}
                          onClick={() => setDetail(d.id)}
                        >
                          Abrir documento
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
              <Pagination offset={offset} count={documents.data.length} onChange={setOffset} />
            </>
          )}
        </>
      ) : (
        <Panel className="panel-pad">
          <PanelTitle
            title="Encontre o trecho certo"
            subtitle="A busca textual é local. Busca híbrida e respostas com IA ficam disponíveis quando a modalidade permitir."
          />
          <form onSubmit={ask}>
            <Field label="O que você quer encontrar?">
              <input
                required
                minLength={1}
                maxLength={1000}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ex.: condições de cancelamento do contrato"
              />
            </Field>
            <div className="field-row">
              <Field label="Como buscar">
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="text">Texto · sem consumir IA</option>
                  <option value="hybrid" disabled={!ai.allowed}>
                    Híbrida · utiliza IA
                  </option>
                  <option value="semantic" disabled={!ai.allowed}>
                    Semântica · utiliza IA
                  </option>
                </select>
              </Field>
              <Field
                label="Fontes selecionadas"
                hint="Até cinco documentos. Sem seleção, a busca usa a biblioteca."
              >
                <select
                  multiple
                  value={selection}
                  onChange={(e) =>
                    setSelection(
                      Array.from(e.target.selectedOptions)
                        .slice(0, 5)
                        .map((o) => o.value),
                    )
                  }
                  style={{ height: 100 }}
                >
                  {documents.data?.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="inline-actions">
              <Button type="submit" busy={searcher.isPending}>
                <Search size={16} /> Buscar nos documentos
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={!ai.allowed || !question.trim()}
                busy={answer.isPending}
                onClick={() =>
                  answer.mutate({
                    path: 'documents/ask',
                    data: {
                      query: question,
                      ...(selection.length ? { documentIds: selection } : {}),
                    },
                  })
                }
              >
                <Sparkles size={16} /> Perguntar à IA
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={!ai.allowed || selection.length < 2 || !question.trim()}
                onClick={() =>
                  answer.mutate({
                    path: 'documents/compare',
                    data: { query: question, documentIds: selection },
                  })
                }
              >
                Comparar fontes
              </Button>
            </div>
          </form>
          {searcher.isPending && <Skeleton rows={3} />}{' '}
          {searcher.data && <SearchResults hits={searcher.data} onOpen={setDetail} />}{' '}
          {answer.data && (
            <div className="answer-box">
              <h3>Resposta com referências</h3>
              <Detail value={answer.data} />
            </div>
          )}
        </Panel>
      )}
      <Modal
        open={!!detail}
        onOpenChange={(v) => !v && setDetail(null)}
        title={selected.data?.title ?? 'Documento'}
        description="Versões, processamento e trechos recuperados do arquivo."
        wide
      >
        {selected.isPending ? (
          <Skeleton />
        ) : selected.isError ? (
          <Failure error={selected.error} retry={selected.refetch} />
        ) : (
          selected.data && (
            <>
              <div className="inline-actions" style={{ marginBottom: 20 }}>
                <Badge>Versão {selected.data.currentVersion}</Badge>
                <Status value={selected.data.revisions[0]?.status} />
                <Button
                  variant="ghost"
                  onClick={() => {
                    void selected.refetch();
                    void chunks.refetch();
                  }}
                >
                  <RefreshCw size={15} /> Atualizar
                </Button>
              </div>
              {selected.data.revisions[0]?.summary && (
                <div className="document-summary">
                  <DocumentSummary value={selected.data.revisions[0].summary} />
                </div>
              )}
              {selected.data.jobs?.map((j, i) => (
                <div key={i} className="version-row">
                  <span>
                    {j.kind === 'EXTRACT'
                      ? 'Extração local'
                      : j.kind === 'PURGE'
                        ? 'Exclusão'
                        : 'Indexação'}{' '}
                    · {j.attempts} tentativa(s)
                  </span>
                  <Status value={j.status} />
                </div>
              ))}
              <h3 style={{ marginTop: 22 }}>Versões</h3>
              {selected.data.revisions.map((rev) => (
                <div className="version-row" key={rev.id}>
                  <div>
                    <strong>{rev.filename}</strong>
                    <small>
                      Versão {rev.version} · {formatBytes(rev.byteSize)} ·{' '}
                      <Status value={rev.status} />
                    </small>
                  </div>
                  <a
                    className="button secondary"
                    href={`/api/backend/documents/${selected.data.id}/versions/${rev.version}/download`}
                    download
                  >
                    <Download size={16} />
                    <span className="sr-only">Baixar versão {rev.version}</span>
                  </a>
                </div>
              ))}
              <div className="inline-actions" style={{ marginBlock: 20 }}>
                <Button
                  variant="secondary"
                  disabled={write.isPending}
                  onClick={() => {
                    setVersionTarget(selected.data.id);
                    versions.current?.click();
                  }}
                >
                  <History size={16} /> Nova versão
                </Button>
                <Button
                  variant="ghost"
                  disabled={!ai.allowed || write.isPending}
                  onClick={() =>
                    write.mutate({
                      path: `documents/${selected.data.id}/analyze`,
                      success: 'Análise concluída.',
                    })
                  }
                >
                  <Sparkles size={16} /> Analisar
                </Button>
                <Confirm
                  title="Reprocessar documento?"
                  description="Uma nova extração será colocada na fila. O estado de processamento será atualizado."
                  busy={write.isPending}
                  dangerous={false}
                  onConfirm={() =>
                    write.mutateAsync({
                      path: `documents/${selected.data.id}/reprocess`,
                      success: 'Reprocessamento solicitado.',
                    })
                  }
                >
                  <Button variant="ghost">
                    <RefreshCw size={16} /> Reprocessar
                  </Button>
                </Confirm>
                <Confirm
                  title="Excluir documento e suas versões?"
                  description="O acesso será removido e os arquivos entrarão na fila de exclusão segura."
                  busy={write.isPending}
                  onConfirm={async () => {
                    await write.mutateAsync({
                      path: `documents/${selected.data.id}`,
                      method: 'DELETE',
                      success: 'Exclusão segura solicitada.',
                    });
                    setDetail(null);
                  }}
                >
                  <Button variant="ghost">
                    <Trash2 size={16} /> Excluir
                  </Button>
                </Confirm>
              </div>
              <h3>Trechos extraídos · página inicial</h3>
              {chunks.isPending ? (
                <Skeleton rows={2} />
              ) : chunks.isError ? (
                <Failure error={chunks.error} retry={chunks.refetch} />
              ) : !chunks.data.length ? (
                <p className="muted" style={{ marginTop: 12 }}>
                  Nenhum trecho disponível. Confira o estado de extração e se o worker está ativo.
                </p>
              ) : (
                chunks.data.map((c) => (
                  <div className="chunk" key={c.id}>
                    <small>{c.location}</small>
                    {c.text}
                  </div>
                ))
              )}
            </>
          )
        )}
      </Modal>
    </>
  );
}
export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="toggle-button"
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
function MemoryForm({ memory, close }: { memory?: Memory; close: () => void }) {
  const write = useWrite(['memories']);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          await write.mutateAsync({
            path: memory ? `memories/${memory.id}` : 'memories',
            method: memory ? 'PATCH' : 'POST',
            data: {
              content: String(f.get('content')).trim(),
              importance: Number(f.get('importance')),
              isPrivate: f.get('private') === 'on',
              ...(memory
                ? { version: memory.version, expiresAt: toInstant(f.get('expiresAt')) }
                : {
                    kind: String(f.get('kind')),
                    ...(f.get('expiresAt') ? { expiresAt: toInstant(f.get('expiresAt')) } : {}),
                  }),
            },
            success: memory ? 'Memória atualizada.' : 'Memória guardada.',
          });
          close();
        } catch {
          /* Keep unsaved text. */
        }
      }}
    >
      <Field
        label="O que vale a pena lembrar?"
        hint="De 8 a 2.000 caracteres. Não guarde senhas, tokens ou links de acesso."
      >
        <textarea
          name="content"
          required
          minLength={8}
          maxLength={2000}
          rows={5}
          defaultValue={memory?.content}
          placeholder="Ex.: Prefiro reservar as manhãs para tarefas de concentração."
        />
      </Field>
      {!memory && (
        <Field label="Tipo">
          <select name="kind" defaultValue="PREFERENCE">
            <option value="PREFERENCE">Preferência</option>
            <option value="FACT">Fato</option>
            <option value="EPISODE">Experiência</option>
            <option value="SUMMARY">Resumo</option>
          </select>
        </Field>
      )}
      <div className="field-row">
        <Field label="Importância (0 a 1)">
          <input
            name="importance"
            type="number"
            min={0}
            max={1}
            step={0.1}
            required
            defaultValue={memory?.importance ?? 0.7}
          />
        </Field>
        <Field label="Válida até (opcional)">
          <input
            name="expiresAt"
            type="datetime-local"
            defaultValue={localInput(memory?.expiresAt)}
          />
        </Field>
      </div>
      <label className="checkbox-label">
        <input type="checkbox" name="private" defaultChecked={memory?.isPrivate ?? true} /> Manter
        privada para a IA
      </label>
      <div className="form-actions">
        <Button type="button" variant="secondary" onClick={close}>
          Cancelar
        </Button>
        <Button type="submit" busy={write.isPending}>
          Guardar memória
        </Button>
      </div>
    </form>
  );
}
export function Memories() {
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ memory?: Memory } | null>(null);
  const memories = useResource<Memory[]>(`memories?offset=${offset}`);
  const settings = useResource<{ enabled: boolean; automaticCapture: boolean }>(
    'memories/settings',
  );
  const write = useWrite(['memories']);
  const found = useWrite<Memory[]>();
  return (
    <>
      <PageHeading
        eyebrow="CONTEXTO QUE FICA COM VOCÊ"
        title="Memórias"
        description="Guarde preferências e fatos úteis. Você decide o que permanece."
      >
        <Button onClick={() => setForm({})}>
          <Plus size={17} /> Nova memória
        </Button>
      </PageHeading>
      <div className="two-col" style={{ marginBottom: 24 }}>
        <Panel className="panel-pad">
          <div className="toggle-row">
            <div>
              <strong>Recuperação de memórias</strong>
              <p>Permita que as buscas recuperem o contexto que você guardou.</p>
            </div>
            <Toggle
              label="Recuperação de memórias"
              checked={settings.data?.enabled ?? false}
              disabled={!settings.isSuccess || write.isPending}
              onChange={(enabled) =>
                write.mutate({
                  path: 'memories/settings',
                  method: 'PATCH',
                  data: { enabled },
                  success: 'Preferência atualizada.',
                })
              }
            />
          </div>
        </Panel>
        <Panel className="panel-pad">
          <div className="toggle-row">
            <div>
              <strong>Captura automática</strong>
              <p>Somente informações relevantes. Você pode revisar e excluir depois.</p>
            </div>
            <Toggle
              label="Captura automática"
              checked={settings.data?.automaticCapture ?? false}
              disabled={!settings.isSuccess || write.isPending}
              onChange={(automaticCapture) =>
                write.mutate({
                  path: 'memories/settings',
                  method: 'PATCH',
                  data: { automaticCapture },
                  success: 'Preferência atualizada.',
                })
              }
            />
          </div>
        </Panel>
      </div>
      {settings.isError && <Failure error={settings.error} retry={settings.refetch} />}
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (search.trim())
            found.mutate({ path: 'memories/search', data: { query: search, mode: 'text' } });
          else found.reset();
        }}
      >
        <div className="inline-actions" style={{ flex: 1 }}>
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="Buscar no que você guardou…"
          />
          <Button variant="secondary" type="submit" busy={found.isPending}>
            Buscar
          </Button>
          {found.data && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                found.reset();
                setSearch('');
              }}
            >
              Limpar
            </Button>
          )}
        </div>
        <span className="muted" style={{ fontSize: '.75rem' }}>
          Busca textual · sem consumir IA
        </span>
      </form>
      {memories.isPending ? (
        <Panel>
          <Skeleton />
        </Panel>
      ) : memories.isError ? (
        <Failure error={memories.error} retry={memories.refetch} />
      ) : !(found.data ?? memories.data).length ? (
        <Panel>
          <Empty
            icon={Brain}
            title={
              found.data ? 'Nada encontrado com essas palavras' : 'Um espaço para o que importa'
            }
            description="Suas preferências tornam a organização mais pessoal. Comece com algo que você gostaria de lembrar."
          />
        </Panel>
      ) : (
        <>
          <div className="documents-grid">
            {(found.data ?? memories.data).map((m) => (
              <article key={m.id} className="memory-card">
                <div className="memory-top">
                  <Status value={m.kind} />
                  <div className="row-actions">
                    <IconButton
                      icon={Edit3}
                      label="Editar memória"
                      onClick={() => setForm({ memory: m })}
                    />
                    <Confirm
                      title="Excluir esta memória?"
                      description="Ela deixará de estar disponível para recuperação no seu espaço."
                      busy={write.isPending}
                      onConfirm={() =>
                        write.mutateAsync({
                          path: `memories/${m.id}`,
                          method: 'DELETE',
                          success: 'Memória excluída.',
                        })
                      }
                    >
                      <IconButton icon={Trash2} label="Excluir memória" />
                    </Confirm>
                  </div>
                </div>
                <p>{m.content}</p>
                <div className="memory-bottom">
                  {m.isPrivate ? (
                    <span>
                      <LockKeyhole size={12} style={{ verticalAlign: 'middle' }} /> Privada
                    </span>
                  ) : (
                    <span>Disponível para contexto</span>
                  )}
                  <span>{Math.round(m.importance * 100)}% importância</span>
                </div>
                {m.expiresAt && (
                  <p style={{ fontSize: '.75rem', color: 'var(--muted)', marginTop: 10 }}>
                    Válida até {dateLabel(m.expiresAt)}
                  </p>
                )}
                {m.status === 'CONFLICT' && (
                  <div className="inline-actions" style={{ marginTop: 15 }}>
                    <Status value={m.status} />
                    <Confirm
                      title="Manter esta versão?"
                      description="A resolução utilizará a versão atual desta memória. Revise o conteúdo antes de confirmar."
                      dangerous={false}
                      onConfirm={() =>
                        write.mutateAsync({
                          path: `memories/${m.id}/resolve`,
                          data: { version: m.version },
                          success: 'Conflito resolvido.',
                        })
                      }
                    >
                      <Button variant="secondary">Manter esta memória</Button>
                    </Confirm>
                  </div>
                )}
              </article>
            ))}
          </div>
          {!found.data && (
            <Pagination
              offset={offset}
              count={memories.data.length}
              onChange={(v) => setOffset(Math.min(v, 1000))}
            />
          )}
        </>
      )}
      <Modal
        open={!!form}
        onOpenChange={(v) => !v && setForm(null)}
        title={form?.memory ? 'Editar memória' : 'O que vamos guardar?'}
        description="Mantenha apenas o contexto que faz sentido para você."
      >
        {form && <MemoryForm memory={form.memory} close={() => setForm(null)} />}
      </Modal>
    </>
  );
}
