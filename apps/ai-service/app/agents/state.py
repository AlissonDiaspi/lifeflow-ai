
from typing import Any, TypedDict, NotRequired


class AgentState(TypedDict):
    execution_id: str
    messages: list[dict[str, str]]
    tool_calls: list[dict[str, Any]]
    tool_results: list[dict[str, Any]]
    approved_tools: list[int]
    final_response: str
    routing: NotRequired[dict[str, Any]]
    structured_output: NotRequired[dict[str, Any] | None]
    turn_id: NotRequired[str | None]
