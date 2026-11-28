import json
from unittest.mock import AsyncMock, patch
import pytest
from app.agents.gmail_tools import gmail_capability, gmail_accounts, send_gmail_reply, GMAIL_TOOLS
from app.agents.tool_permissions import requires_tool_approval
from app.agents.graph import approval_gate_node

def test_send_requires_approval_and_read_tools_cannot_accept_identity_or_credentials():
    assert requires_tool_approval("send_gmail_reply")
    assert not requires_tool_approval("gmail_read")
    for tool in GMAIL_TOOLS:
        fields = tool.args_schema.model_json_schema().get("properties", {})
        assert "user_id" not in fields
        assert "capability" not in fields
        assert "approval_id" not in fields

@pytest.mark.asyncio
async def test_backend_context_is_required_even_if_model_supplies_tool_arguments():
    token = gmail_capability.set(None)
    try:
        with pytest.raises(ValueError):
            await gmail_accounts.ainvoke({})
    finally:
        gmail_capability.reset(token)

def test_graph_rejects_send_without_positive_human_decision():
    state = {"execution_id":"test","tool_calls":[{"name":"send_gmail_reply","args":{"draft_id":"d","draft_hash":"h"}}]}
    with patch("app.agents.graph.interrupt",return_value={"approved":False}):
        result = approval_gate_node(state)
        assert result["approved_tools"] == []
        assert result["tool_results"][0]["status"] == "rejected"

def test_graph_requires_interrupt_before_allowing_send():
    state = {"execution_id":"test","tool_calls":[{"name":"send_gmail_reply","args":{"draft_id":"d","draft_hash":"h"}}]}
    with patch("app.agents.graph.interrupt",return_value={"approved":True}) as approval:
        result = approval_gate_node(state)
        approval.assert_called_once()
        assert result["approved_tools"] == [0]
        assert approval.call_args.args[0]["arguments"] == {"draft_id":"d","draft_hash":"h"}

