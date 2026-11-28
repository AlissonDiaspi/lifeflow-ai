import asyncio
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from app.services.gemini_runtime import classify_failure,GeminiFailure,create_client
from app.api.gmail import execute
from app.core.config import settings

@pytest.mark.parametrize("status,code,retryable",[
    (503,"PROVIDER_UNAVAILABLE",True),(504,"PROVIDER_TIMEOUT",True),
    (429,"PROVIDER_RATE_LIMIT",True),(400,"PROVIDER_INVALID_REQUEST",False),
    (401,"PROVIDER_AUTHENTICATION",False),
])
def test_provider_failures_preserve_cause(status,code,retryable):
    error=Exception("must not leak private content")
    error.code=status
    error.response=SimpleNamespace(headers={"retry-after":"7"})
    result=classify_failure(error)
    assert result.code==code
    assert result.retryable is retryable
    assert "private content" not in str(result)
    if retryable:assert result.retry_after_ms==7000

@pytest.mark.asyncio
async def test_disabled_ai_is_not_claimed_as_external_outage():
    async def disabled():raise GeminiFailure("AI_DISABLED",False)
    with pytest.raises(HTTPException) as caught:
        await execute("analysis",disabled())
    assert caught.value.status_code==503
    assert caught.value.detail["code"]=="AI_DISABLED"
    assert caught.value.detail["retryable"] is False
    assert caught.value.headers is None

@pytest.mark.asyncio
async def test_provider_timeout_is_distinct_and_propagates_retry_after():
    async def timed_out():raise GeminiFailure("PROVIDER_TIMEOUT",True,504,"ServerError",9000)
    with pytest.raises(HTTPException) as caught:
        await execute("analysis",timed_out())
    assert caught.value.status_code==504
    assert caught.value.detail["provider_status"]==504
    assert caught.value.headers["Retry-After"]=="9"

def test_gemini_client_has_no_hidden_sdk_retries():
    client=create_client()
    try:
        assert client._api_client._http_options.retry_options.attempts==1
        assert client._api_client._http_options.timeout==settings.GEMINI_REQUEST_TIMEOUT_MS
        assert settings.GEMINI_REQUEST_TIMEOUT_MS/1000<settings.GMAIL_OPERATION_TIMEOUT_SECONDS<40
    finally:client.close()

def test_google_retry_info_is_respected_without_logging_details():
    error=Exception("private")
    error.code=429
    error.details={"error":{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"47.25s"}]}}
    failure=classify_failure(error)
    assert failure.code=="PROVIDER_RATE_LIMIT"
    assert failure.retry_after_ms==47250

