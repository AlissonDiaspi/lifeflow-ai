'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Check, CheckCheck, RefreshCw, Send, X } from 'lucide-react';
import {
  Badge,
  Button,
  Detail,
  Empty,
  Failure,
  Modal,
  PageHeading,
  Pagination,
  Panel,
  Skeleton,
  Status,
} from '@/components/ui';
import { useResource, useWrite } from '@/lib/api';
import type { Approval, Draft } from '@/lib/types';
const toolNames: Record<string, string> = {
  send_gmail_reply: 'Enviar e-mail',
  calendar_create: 'Criar compromisso',
  calendar_update: 'Alterar compromisso',
  calendar_delete: 'Excluir compromisso',
  calendar_from_task: 'Agendar tarefa',
  calendar_from_gmail: 'Agendar a partir de e-mail',
  task_create: 'Criar tarefa',
  task_update: 'Alterar tarefa',
  task_delete: 'Excluir tarefa',
  automation_create: 'Criar automação',
  automation_toggle: 'Alterar automação',
};
export function ApprovalCard({ approval, onDone }: { approval: Approval; onDone?: () => void }) {
  const [decision, setDecision] = useState<boolean | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState<Record<string, unknown> | null>(null);
  const draftId =
    approval.toolName === 'send_gmail_reply' && typeof approval.arguments.draft_id === 'string'
      ? approval.arguments.draft_id
      : null;
  const draft = useResource<Draft>(draftId ? `integrations/gmail/drafts/${draftId}` : null);
  const write = useWrite<Record<string, unknown>>([
    'chat',
    'calendar',
    'tasks',
    'integrations/gmail',
    'automations',
  ]);
  const title = toolNames[approval.toolName] ?? 'Revisar ação proposta';
  const pending = approval.status === 'PENDING';
  return (
    <article className="approval-card">
      <Badge tone={pending ? 'amber' : 'neutral'}>Revisão humana</Badge>
      <h3>{title}</h3>
      <p>Revise os dados. A confirmação vale somente para esta ação e este conteúdo.</p>
      {draftId ? (
        draft.isPending ? (
          <Skeleton rows={3} />
        ) : draft.isError ? (
          <Failure error={draft.error} retry={draft.refetch} />
        ) : (
          <div className="compose-preview">
            <small>Para: {draft.data.toAddress}</small>
            <h3>{draft.data.subject}</h3>
            <p>{draft.data.body}</p>
            <div style={{ marginTop: 12 }}>
              <Status value={draft.data.status} />
            </div>
          </div>
        )
      ) : (
        <Detail value={approval.arguments} />
      )}
      <div className="inline-actions">
        <Status value={approval.status} />
        {pending ? (
          <>
            <Button
              disabled={!!draftId && !draft.isSuccess}
              onClick={() => {
                setDecision(true);
                setConfirmed(false);
              }}
            >
              <Check size={16} />
              {draftId ? 'Revisar envio' : 'Aprovar ação'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setDecision(false);
                setConfirmed(false);
              }}
            >
              <X size={16} /> Recusar
            </Button>
          </>
        ) : (
          <Button
            variant="secondary"
            busy={write.isPending}
            onClick={async () => {
              try {
                setOutcome(
                  await write.mutateAsync({
                    path: `chat/approvals/${approval.id}/recover`,
                    success: 'Estado consultado.',
                  }),
                );
                onDone?.();
              } catch {
                /* The backend controls recovery and uncertain writes. */
              }
            }}
          >
            <RefreshCw size={16} /> Consultar resultado
          </Button>
        )}
      </div>
      {outcome && (
        <div className="answer-box">
          <h3>Resultado registrado</h3>
          <Detail value={outcome} />
        </div>
      )}
      <Modal
        open={decision !== null}
        onOpenChange={(v) => !v && setDecision(null)}
        title={
          decision
            ? draftId
              ? 'Autorizar envio deste e-mail?'
              : 'Confirmar esta ação?'
            : 'Recusar esta ação?'
        }
        description={
          decision
            ? 'A confirmação pode executar a operação no serviço conectado.'
            : 'Se você recusar, o LifeFlow não realizará esta ação.'
        }
      >
        {decision && draft.data ? (
          <div className="compose-preview">
            <small>Para: {draft.data.toAddress}</small>
            <h3>{draft.data.subject}</h3>
            <p>{draft.data.body}</p>
          </div>
        ) : (
          decision && <Detail value={approval.arguments} />
        )}{' '}
        {decision && (
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {draftId
              ? 'Revisei destinatário e conteúdo e autorizo este envio.'
              : 'Revisei os dados e autorizo esta operação.'}
          </label>
        )}
        <div className="form-actions">
          <Button variant="secondary" onClick={() => setDecision(null)}>
            Voltar
          </Button>
          <Button
            variant={decision ? 'primary' : 'danger'}
            disabled={decision === true && !confirmed}
            busy={write.isPending}
            onClick={async () => {
              if (decision === null) return;
              try {
                const result = await write.mutateAsync({
                  path: `chat/approvals/${approval.id}/decision`,
                  data: { approved: decision },
                });
                setOutcome(result);
                setDecision(null);
                onDone?.();
              } catch {
                /* No automatic retries of decisions. */
              }
            }}
          >
            {decision ? (
              draftId ? (
                <>
                  <Send size={16} /> Enviar este e-mail
                </>
              ) : (
                'Confirmar ação'
              )
            ) : (
              'Recusar ação'
            )}
          </Button>
        </div>
      </Modal>
    </article>
  );
}
export function Approvals() {
  const [offset, setOffset] = useState(0);
  const approvals = useResource<
    (Approval & { conversationId: string; conversation: { title: string } })[]
  >(`chat/approvals?offset=${offset}`);
  return (
    <>
      <PageHeading
        eyebrow="A DECISÃO CONTINUA SUA"
        title="Aprovações"
        description="Um último olhar antes de uma ação importante."
      >
        <Button variant="secondary" onClick={() => void approvals.refetch()}>
          <RefreshCw size={16} /> Atualizar
        </Button>
      </PageHeading>
      <div className="ai-hint">
        <CheckCheck size={20} />
        <div>
          <strong>Uma aprovação, uma ação específica</strong>
          <p>Nenhum e-mail é enviado só por abrir esta página ou preparar um rascunho.</p>
        </div>
      </div>
      {approvals.isPending ? (
        <Panel>
          <Skeleton />
        </Panel>
      ) : approvals.isError ? (
        <Failure error={approvals.error} retry={approvals.refetch} />
      ) : !approvals.data.length ? (
        <Panel>
          <Empty
            icon={CheckCheck}
            title="Tudo em ordem por aqui"
            description="Quando uma ação precisar de sua decisão, ela aparecerá neste espaço."
          />
        </Panel>
      ) : (
        <>
          <div className="stack">
            {approvals.data.map((a) => (
              <div key={a.id}>
                <Link className="approval-source" href={`/app/chat?conversa=${a.conversationId}`}>
                  {a.conversation.title}
                </Link>
                <ApprovalCard approval={a} onDone={() => void approvals.refetch()} />
              </div>
            ))}
          </div>
          <Pagination offset={offset} count={approvals.data.length} onChange={setOffset} />
        </>
      )}
    </>
  );
}
