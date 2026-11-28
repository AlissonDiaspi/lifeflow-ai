import asyncio
import base64
import json
import subprocess
import sys
from fastapi import APIRouter,Depends,Request,HTTPException
from pydantic import BaseModel,ConfigDict,Field,ValidationError
from typing import Literal
from app.core.security import verify_internal_api_key
from app.core.config import settings
from app.api.gmail import execute
from app.services.gemini_runtime import GeminiFailure
from app.services.gmail_retrieval import EmbeddingRequest,embed
from app.agents.document_agent import document_agent,AnswerRequest,AnalysisRequest

router=APIRouter(prefix='/internal/documents',tags=['Internal Documents'],dependencies=[Depends(verify_internal_api_key)])
slots=asyncio.Semaphore(2)
class ExtractRequest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    data:str=Field(min_length=1,max_length=13981016)
    format:Literal['txt','md','pdf','docx']

def extract_process(payload):
    try:
        result=subprocess.run([sys.executable,'-m','app.services.document_extract_worker'],input=payload,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=20,check=False)
    except subprocess.TimeoutExpired:raise GeminiFailure('DOCUMENT_EXTRACT_TIMEOUT',True,retry_after_ms=10000) from None
    if result.returncode or len(result.stdout)>3*1024*1024:raise GeminiFailure('DOCUMENT_EXTRACT_FAILED',False)
    try:data=json.loads(result.stdout)
    except (ValueError,UnicodeError):raise GeminiFailure('DOCUMENT_FORMAT_INVALID',False) from None
    if 'error' in data:raise GeminiFailure(data['error'] if isinstance(data['error'],str) and data['error'].isupper() else 'DOCUMENT_FORMAT_INVALID',False)
    return data

async def extraction(request):
    chunks=[];size=0
    async for chunk in request.stream():
        size+=len(chunk)
        if size>14*1024*1024:raise HTTPException(413,'Document body limit exceeded')
        chunks.append(chunk)
    try:
        payload=ExtractRequest.model_validate_json(b''.join(chunks))
        binary=base64.b64decode(payload.data,validate=True)
    except (ValidationError,ValueError):raise HTTPException(400,'Invalid document payload') from None
    if not binary or len(binary)>10*1024*1024:raise HTTPException(413,'Document file size limit exceeded')
    async with slots:
        return await asyncio.to_thread(extract_process,payload.model_dump_json().encode('utf-8'))

@router.post('/extract')
async def extract(request:Request):return await execute('document.extract',extraction(request))

@router.post('/embed')
async def embed_document(request:EmbeddingRequest):return await execute('document.embed',embed(request,enabled=settings.DOCUMENT_AI_ENABLED))

@router.post('/answer')
async def answer(request:AnswerRequest):return await execute('document.answer',document_agent.generate(request,'answer'))

@router.post('/analyze')
async def analyze(request:AnalysisRequest):return await execute('document.analyze',document_agent.generate(request,'analyze'))
