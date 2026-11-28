from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import pytest
from app.services.gmail_retrieval import embed, answer, EmbeddingRequest, AnswerRequest, Source

@pytest.mark.asyncio
async def test_embedding_uses_matching_tasks_dimensions_and_normalizes():
    provider = AsyncMock(return_value=SimpleNamespace(embeddings=[
        SimpleNamespace(values=[2.0]+[0.0]*767),
    ]))
    with patch("app.services.gmail_retrieval.settings.GMAIL_AI_ENABLED",True), patch(
        "app.services.gmail_retrieval.llm_service.client.aio.models.embed_content",provider
    ):
        result = await embed(EmbeddingRequest(texts=["proposta"],task="query"))
        assert result.vectors[0][0] == 1.0
        assert len(result.vectors[0]) == 768
        assert provider.call_args.kwargs["config"].task_type == "RETRIEVAL_QUERY"

@pytest.mark.asyncio
async def test_embedding_rejects_invalid_dimensions():
    provider = AsyncMock(return_value=SimpleNamespace(embeddings=[SimpleNamespace(values=[1.0])]))
    with patch("app.services.gmail_retrieval.settings.GMAIL_AI_ENABLED",True), patch(
        "app.services.gmail_retrieval.llm_service.client.aio.models.embed_content",provider
    ):
        with pytest.raises(RuntimeError):
            await embed(EmbeddingRequest(texts=["x"],task="document"))

@pytest.mark.asyncio
async def test_empty_retrieval_abstains_without_provider_call():
    result = await answer(AnswerRequest(question="Qual prazo?",sources=[]))
    assert result.insufficient_context
    assert not result.citations

@pytest.mark.asyncio
async def test_answer_rejects_invented_citations():
    provider = AsyncMock(return_value=SimpleNamespace(
        text='{"answer":"Prazo amanhã","citations":["invented"],"insufficient_context":false}'))
    with patch("app.services.gmail_retrieval.settings.GMAIL_AI_ENABLED",True), patch(
        "app.services.gmail_retrieval.llm_service.client.aio.models.generate_content",provider
    ):
        with pytest.raises(RuntimeError):
            await answer(AnswerRequest(question="Prazo?",sources=[
                Source(reference="gmail:1#0",subject="Prazo",text="Prazo amanhã")]))

