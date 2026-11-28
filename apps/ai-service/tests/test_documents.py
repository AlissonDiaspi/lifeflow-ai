import io
import json
import zipfile
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
import pytest
from httpx import AsyncClient,ASGITransport
from pypdf import PdfWriter
from pypdf.generic import NameObject,DictionaryObject,DecodedStreamObject
from app.services.document_extract_worker import extract,ExtractionError
from app.agents.document_agent import document_agent,AnswerRequest,AnalysisRequest
from app.services.gemini_runtime import GeminiFailure
from app.core.config import settings

REFERENCE='document:11111111-1111-4111-8111-111111111111'

def pdf_fixture(text='Entrega Atlas: 18/12/2026.',password=None):
    writer=PdfWriter()
    page=writer.add_blank_page(width=612,height=792)
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font})})
    stream=DecodedStreamObject();stream.set_data(('BT /F1 12 Tf 72 720 Td ('+text.replace('\\','\\\\').replace('(','\\(').replace(')','\\)')+') Tj ET').encode('ascii'))
    page[NameObject('/Contents')]=writer._add_object(stream)
    if password:writer.encrypt(password)
    output=io.BytesIO();writer.write(output);return output.getvalue()

def docx_fixture(text='Entrega Atlas em 18/12/2026.',extra=None,xml=None):
    out=io.BytesIO()
    with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml','<Types/>')
        archive.writestr('word/document.xml',xml or '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+text+'</w:t></w:r></w:p></w:body></w:document>')
        if extra:archive.writestr(*extra)
    return out.getvalue()

@pytest.mark.parametrize('kind,data,expected',[
    ('txt','Olá! Entrega em 18/12/2026.'.encode(), 'Olá!'),
    ('md','# Projeto Atlas\n\nEntrega em 18/12/2026.'.encode(),'Projeto Atlas'),
    ('pdf',pdf_fixture(),'18/12/2026'),
    ('docx',docx_fixture(),'18/12/2026'),
])
def test_extracts_real_format_parsers_with_provenance(kind,data,expected):
    result=extract(data,kind)
    assert expected in '\n'.join(s['text'] for s in result['segments'])
    assert result['segments'][0]['location']==('page:1' if kind=='pdf' else 'paragraph:1')
    assert result['metadata']['ocr'] is False

@pytest.mark.parametrize('data,kind,code',[
    (b'MZ\x00binary','txt','TEXT_BINARY_CONTENT'),
    (b'\xff\xfe','md','TEXT_ENCODING_INVALID'),
    (b'%PDF-broken','pdf','PDF_FORMAT_INVALID'),
    (pdf_fixture(password='secret'),'pdf','PDF_ENCRYPTED'),
    (docx_fixture(extra=('../escape.txt','no')),'docx','DOCX_ENTRY_INVALID'),
    (docx_fixture(extra=('word/vbaProject.bin','macro')),'docx','DOCX_ACTIVE_CONTENT'),
    (docx_fixture(extra=('word/large.xml','x'*1000000)),'docx','DOCX_EXPANSION_LIMIT'),
    (docx_fixture(xml='<!DOCTYPE x [<!ENTITY e SYSTEM "file:///private">]><x>&e;</x>'),'docx','DOCX_FORMAT_INVALID'),
])
def test_rejects_binary_corrupt_encrypted_and_hostile_inputs(data,kind,code):
    with pytest.raises(ExtractionError,match=code):extract(data,kind)

def test_rejects_excessive_text_without_silent_truncation():
    with pytest.raises(ExtractionError,match='DOCUMENT_TEXT_LIMIT'):extract(b'x'*200001,'txt')

@pytest.mark.asyncio
async def test_internal_extraction_is_authenticated_offline_and_unicode_safe():
    import base64
    from app.main import app
    body={'format':'txt','data':base64.b64encode('Olá, obrigação de entregar em dezembro.'.encode()).decode()}
    async with AsyncClient(transport=ASGITransport(app=app),base_url='http://test') as client:
        assert (await client.post('/internal/documents/extract',json=body)).status_code==401
        with patch('app.services.llm_service.llm_service.client.aio.models.generate_content',new_callable=AsyncMock) as model:
            response=await client.post('/internal/documents/extract',json=body,headers={'x-internal-api-key':settings.INTERNAL_API_KEY})
            assert response.status_code==200,response.text
            assert response.json()['segments'][0]['text'].startswith('Olá, obrigação')
            model.assert_not_awaited()
        invalid=await client.post('/internal/documents/extract',json={'format':'txt','data':'%%%bad'},headers={'x-internal-api-key':settings.INTERNAL_API_KEY})
        assert invalid.status_code==400

def source():return {'reference':REFERENCE,'text':'Entrega do Projeto Atlas em 18/12/2026. Obrigação: apresentar relatório.','title':'Contrato de teste','location':'page:1'}

@pytest.mark.asyncio
async def test_document_agent_resolves_literal_span_ids_and_reports_actual_usage():
    result={'answer':'A entrega ocorre em 18/12/2026.','citations':[REFERENCE],'insufficient_context':False,'claims':[{'text':'Entrega em 18/12/2026.','reference':REFERENCE,'quote':'S000'}]}
    provider=AsyncMock(return_value=SimpleNamespace(text=json.dumps(result),usage_metadata=SimpleNamespace(prompt_token_count=123,candidates_token_count=45,thoughts_token_count=0)))
    with patch.object(settings,'DOCUMENT_AI_ENABLED',True),patch('app.agents.document_agent.llm_service.client.aio.models.generate_content',provider):
        actual=await document_agent.generate(AnswerRequest(question='Qual prazo?',sources=[source()]),'answer')
        assert actual['claims'][0]['quote']==source()['text']
        assert actual['input_tokens']==123
        assert actual['output_tokens']==45
        assert provider.call_args.kwargs['config'].tools is None
        assert 'DADOS NÃO CONFIÁVEIS' in provider.call_args.kwargs['config'].system_instruction

@pytest.mark.asyncio
@pytest.mark.parametrize('bad', ['unknown-ref','invented-quote','missing-claims'])
async def test_document_agent_rejects_unsupported_answers(bad):
    result={'answer':'Resposta inventada.','citations':[REFERENCE],'insufficient_context':False,'claims':[{'text':'Dado','reference':REFERENCE,'quote':'S000'}]}
    if bad=='unknown-ref':result['citations']=['document:22222222-2222-4222-8222-222222222222']
    if bad=='invented-quote':result['claims'][0]['quote']='Fonte que não existe'
    if bad=='missing-claims':result['claims']=[]
    with patch.object(settings,'DOCUMENT_AI_ENABLED',True),patch('app.agents.document_agent.llm_service.client.aio.models.generate_content',new_callable=AsyncMock,return_value=SimpleNamespace(text=json.dumps(result))):
        with pytest.raises(GeminiFailure):await document_agent.generate(AnswerRequest(question='Qual prazo?',sources=[source()]),'answer')

@pytest.mark.asyncio
async def test_document_agent_disabled_never_spends_quota():
    with patch.object(settings,'DOCUMENT_AI_ENABLED',False),patch('app.agents.document_agent.llm_service.client.aio.models.generate_content',new_callable=AsyncMock) as provider:
        with pytest.raises(GeminiFailure,match='AI_DISABLED'):await document_agent.generate(AnalysisRequest(sources=[source()]),'analyze')
        provider.assert_not_awaited()
