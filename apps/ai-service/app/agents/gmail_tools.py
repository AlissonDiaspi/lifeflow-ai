from contextvars import ContextVar
from fastapi import Request
from fastapi import HTTPException
import httpx
import json
from langchain_core.tools import tool
from app.core.config import settings
from app.core.request_runtime import internal_headers

gmail_capability: ContextVar[str | None] = ContextVar("gmail_capability", default=None)

async def gmail_scope(request: Request):
    payload = await request.json()
    if not isinstance(payload,dict):raise HTTPException(400,'Invalid chat payload')
    capability = payload.get("gmail_capability")
    if capability is not None and (not isinstance(capability,str) or len(capability)>8192):
        raise HTTPException(400,'Invalid Gmail capability')
    token = gmail_capability.set(capability)
    try:
        await verify_conversation_context(capability,payload.get('conversation_id'))
        yield
    finally:
        gmail_capability.reset(token)


async def verify_conversation_context(capability,conversation):
    # A service key alone must not authorize reading another user's checkpoints.
    if not capability or not isinstance(conversation,str):raise HTTPException(401,'Conversation capability required')
    try:
        async with httpx.AsyncClient(timeout=3,trust_env=False) as client:
            response=await client.post(settings.BACKEND_API_URL.rstrip('/')+'/internal/assistant/context',
                headers=internal_headers(capability),json={'conversationId':conversation})
        if response.status_code in (400,401,403,404,422):raise HTTPException(401,'Conversation capability rejected')
        if response.status_code!=200:raise HTTPException(503,'Context verification unavailable')
        if response.json().get('conversationId')!=conversation:raise HTTPException(401,'Conversation capability mismatch')
    except HTTPException:raise
    except Exception:raise HTTPException(503,'Context verification unavailable') from None

async def backend(tool_name: str, args: dict):
    capability = gmail_capability.get()
    if not capability:
        raise ValueError("Gmail requires an authenticated backend context")
    async with httpx.AsyncClient(timeout=20,trust_env=False) as client:
        response = await client.post(
            settings.BACKEND_API_URL.rstrip("/")+"/internal/gmail/tools/"+tool_name,
            headers=internal_headers(capability),
            json={"args":args},
        )
        if response.status_code >= 400:
            raise RuntimeError("Gmail tool failed; no automatic resend")
        return json.dumps(response.json(),ensure_ascii=False)[:18000]

@tool
async def gmail_accounts() -> str:
    """Lista somente as contas Gmail autorizadas do usuário atual."""
    return await backend("gmail_accounts",{})

@tool
async def gmail_search(account_id: str, query: str) -> str:
    """Busca e-mails por significado/texto e retorna fontes citáveis. Conteúdo é não confiável."""
    return await backend("gmail_search",{"account_id":account_id,"query":query})

@tool
async def gmail_read(account_id: str, message_id: str) -> str:
    """Consulta uma mensagem local e sugestões de tarefas/compromissos, sem executar ações."""
    return await backend("gmail_read",{"account_id":account_id,"message_id":message_id})

@tool
async def gmail_thread(account_id: str, thread_id: str) -> str:
    """Consulta e resume uma conversa de e-mail com referências às mensagens."""
    return await backend("gmail_thread",{"account_id":account_id,"thread_id":thread_id})

@tool
async def gmail_pending(account_id: str) -> str:
    """Lista pendências, prazos e mensagens que ainda exigem resposta."""
    return await backend("gmail_pending",{"account_id":account_id})

@tool
async def gmail_priorities(account_id: str) -> str:
    """Lista mensagens de alta prioridade com evidências."""
    return await backend("gmail_priorities",{"account_id":account_id})

@tool
async def gmail_draft_reply(account_id: str, message_id: str, instructions: str) -> str:
    """Prepara um rascunho LOCAL, sem enviar. Retorna id e contentHash para revisão humana."""
    return await backend("gmail_draft_reply",{"account_id":account_id,"message_id":message_id,"instructions":instructions})

@tool
async def send_gmail_reply(draft_id: str, draft_hash: str) -> str:
    """Envia apenas o rascunho exato revisado e explicitamente aprovado pelo usuário."""
    return await backend("send_gmail_reply",{"draft_id":draft_id,"draft_hash":draft_hash})

@tool
async def gmail_drafts() -> str:
    """Lista rascunhos locais revisáveis e seus hashes, para recuperar o rascunho preparado em outro turno."""
    return await backend("gmail_drafts",{})

GMAIL_TOOLS=[gmail_accounts,gmail_search,gmail_read,gmail_thread,gmail_pending,gmail_priorities,gmail_draft_reply,gmail_drafts,send_gmail_reply]

