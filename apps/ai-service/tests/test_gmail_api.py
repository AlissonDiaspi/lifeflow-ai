from fastapi.testclient import TestClient
from app.main import app
from app.core.config import settings

def payload():
    return {"version":"gmail-analysis-v1","subject":"Spam","sender":"test@example.test",
            "text":"Mensagem sintética","received_at":"2026-11-27T10:00:00-03:00",
            "timezone":"America/Bahia","labels":["SPAM"]}

def test_gmail_internal_api_requires_authentication(monkeypatch):
    monkeypatch.setattr(settings,"INTERNAL_API_KEY","synthetic-key")
    with TestClient(app) as client:
        assert client.post("/internal/gmail/analyze",json=payload()).status_code == 401
        assert client.post("/internal/gmail/embed",json={"texts":["x"],"task":"query"}).status_code == 401

def test_authenticated_rule_analysis_does_not_require_provider(monkeypatch):
    monkeypatch.setattr(settings,"INTERNAL_API_KEY","synthetic-key")
    with TestClient(app) as client:
        response=client.post("/internal/gmail/analyze",json=payload(),headers={"x-internal-api-key":"synthetic-key"})
        assert response.status_code == 200
        assert response.json()["analysis"]["category"] == "SPAM"

def test_contract_rejects_untrusted_tool_instructions_as_extra_fields(monkeypatch):
    monkeypatch.setattr(settings,"INTERNAL_API_KEY","synthetic-key")
    body=payload();body["execute_tool"]="send_gmail_reply"
    with TestClient(app) as client:
        response=client.post("/internal/gmail/analyze",json=body,headers={"x-internal-api-key":"synthetic-key"})
        assert response.status_code == 422

