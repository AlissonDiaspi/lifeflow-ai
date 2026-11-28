"""Safe Gemini diagnostics. SDK retries are disabled; durable jobs own retries."""
import math
import re
from google import genai
from google.genai import types
from app.core.config import settings

class GeminiFailure(RuntimeError):
    def __init__(self,code:str,retryable:bool,status_code:int|None=None,error_type:str|None=None,retry_after_ms:int=0):
        self.code=code
        self.retryable=retryable
        self.status_code=status_code
        self.error_type=error_type
        self.retry_after_ms=retry_after_ms
        self.safe_summary=None
        self.validation_errors=[]
        super().__init__(code)

def create_client():
    from app.services.gemini_budget import BudgetedClient
    return BudgetedClient(genai.Client(api_key=settings.GEMINI_API_KEY,http_options=types.HttpOptions(
        api_version="v1beta",timeout=settings.GEMINI_REQUEST_TIMEOUT_MS,
        retry_options=types.HttpRetryOptions(attempts=1))))

def classify_failure(error:Exception)->GeminiFailure:
    if isinstance(error,GeminiFailure):
        return error
    raw=getattr(error,"code",None)
    status=raw if isinstance(raw,int) else None
    kind=type(error).__name__
    response=getattr(error,"response",None)
    headers=getattr(response,"headers",{})
    try:
        delay=float(headers.get("retry-after",0))
        retry_after_ms=max(0,int(delay*1000)) if math.isfinite(delay) else 0
    except (ValueError,TypeError,AttributeError):
        retry_after_ms=0
    details=getattr(error,"details",None)
    if isinstance(details,dict):
        root=details.get("error",details)
        records=root.get("details",[]) if isinstance(root,dict) else []
        if isinstance(records,list):
            for record in records:
                if isinstance(record,dict) and str(record.get("@type","")).endswith("google.rpc.RetryInfo"):
                    match=re.fullmatch(r"(\d+(?:\.\d+)?)s",str(record.get("retryDelay","")))
                    if match:
                        retry_after_ms=max(retry_after_ms,int(float(match.group(1))*1000))
    if status==503:return GeminiFailure("PROVIDER_UNAVAILABLE",True,status,kind,retry_after_ms)
    if status==504:return GeminiFailure("PROVIDER_TIMEOUT",True,status,kind,retry_after_ms)
    if status==429:return GeminiFailure("PROVIDER_RATE_LIMIT",True,status,kind,retry_after_ms)
    if status in (500,502,408):return GeminiFailure("PROVIDER_TEMPORARY",True,status,kind,retry_after_ms)
    if status in (401,403):return GeminiFailure("PROVIDER_AUTHENTICATION",False,status,kind)
    if status is not None and 400<=status<500:return GeminiFailure("PROVIDER_INVALID_REQUEST",False,status,kind)
    if kind in ("ReadTimeout","ConnectTimeout","WriteTimeout","PoolTimeout","TimeoutError"):
        return GeminiFailure("SDK_TIMEOUT",True,None,kind)
    if kind in ("ConnectError","ReadError","RemoteProtocolError","NetworkError","ConnectionError"):
        return GeminiFailure("PROVIDER_NETWORK",True,None,kind)
    if kind in ("ValidationError","JSONDecodeError"):
        failure=GeminiFailure("MODEL_RESPONSE_INVALID",True,None,kind)
        if kind=="ValidationError":
            safe_fields={"category","priority","summary","intent","requires_action","requires_reply","action_description",
                "deadline_at","confidence","evidence","tasks","appointments","title","starts_at","body","answer","citations",
                "insufficient_context","vectors","model"}
            failure.validation_errors=[{"field":".".join(str(p) if isinstance(p,int) or p in safe_fields else "unknown" for p in e["loc"]),
                "type":e["type"]} for e in error.errors(include_input=False,include_context=False,include_url=False)][:10]
        return failure
    return GeminiFailure("INTEGRATION_ERROR",False,None,kind)

