"""Real Gemini diagnostics. Does not use or write email content or credentials."""
import asyncio
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from google import genai
from google.genai import types, errors
from app.core.config import settings
from app.schemas.gmail import GmailAnalysis
from app.services.gmail_schema import provider_schema

async def main():
    client=genai.Client(api_key=settings.GEMINI_API_KEY,http_options=types.HttpOptions(
        api_version="v1beta",timeout=30000,retry_options=types.HttpRetryOptions(attempts=1)))
    results=[]
    cases=[
        ("plain",dict(contents="Responda somente OK.",config=types.GenerateContentConfig(
            max_output_tokens=32,thinking_config=types.ThinkingConfig(thinking_budget=0)))),
        ("structured",dict(contents='Classifique o pedido: confirme a reuniao amanha. Retorne {"label":"request"}.',
            config=types.GenerateContentConfig(response_mime_type="application/json",response_json_schema={
                "type":"object","properties":{"label":{"type":"string"}},"required":["label"]},
                max_output_tokens=64,thinking_config=types.ThinkingConfig(thinking_budget=0)))),
    ]
    try:
        for name,arguments in cases:
            started=time.perf_counter()
            try:
                response=await client.aio.models.generate_content(model=settings.GEMINI_MODEL,**arguments)
                usage=response.usage_metadata
                results.append({"case":name,"status":"OK","elapsedSeconds":round(time.perf_counter()-started,3),
                    "outputNonempty":bool(response.text and response.text.strip()),"inputTokens":usage.prompt_token_count if usage else None,
                    "outputTokens":usage.candidates_token_count if usage else None})
            except Exception as error:
                code=getattr(error,"code",None)
                results.append({"case":name,"status":"FAILED","elapsedSeconds":round(time.perf_counter()-started,3),
                    "errorType":type(error).__name__,"providerStatus":code if isinstance(code,int) else None})
    finally:
        await client.aio.aclose()
    result={"timestamp":datetime.now(timezone.utc).isoformat(),"model":settings.GEMINI_MODEL,
        "apiVersion":"v1beta","sdkAttempts":1,"requestTimeoutMs":30000,
        "applicationTimeoutSeconds":35,"nodeTimeoutMs":40000,"gmailAiEnabled":settings.GMAIL_AI_ENABLED,"cases":results}
    root=Path(__file__).resolve().parents[3]
    output=root/"ml/evaluation/gemini_diagnostics.json"
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(result,ensure_ascii=False))
if __name__=="__main__":asyncio.run(main())

