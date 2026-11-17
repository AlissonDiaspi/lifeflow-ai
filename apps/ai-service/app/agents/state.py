
from typing import Any, TypedDict


class AgentState(TypedDict):
    execution_id: str
    messages: list[dict[str, str]]
    tool_calls: list[dict[str, Any]]
    tool_results: list[dict[str, Any]]
    approved_tools: list[int]
    final_response: str
