
from dataclasses import dataclass
from enum import Enum


class ToolPermission(str, Enum):
    READ = "read"
    WRITE = "write"
    SENSITIVE = "sensitive"


@dataclass(frozen=True)
class ToolPolicy:
    permission: ToolPermission
    requires_approval: bool


TOOL_POLICIES = {
    **{name:ToolPolicy(permission=ToolPermission.READ,requires_approval=False) for name in ['document_list','document_search','document_read']},
    **{name: ToolPolicy(permission=ToolPermission.READ, requires_approval=False) for name in [
        "gmail_accounts","gmail_search","gmail_read","gmail_thread","gmail_pending","gmail_priorities","gmail_draft_reply","gmail_drafts",
    ]},
    "send_gmail_reply": ToolPolicy(permission=ToolPermission.SENSITIVE, requires_approval=True),
    "calculator": ToolPolicy(
        permission=ToolPermission.READ,
        requires_approval=False,
    ),
    "current_datetime": ToolPolicy(
        permission=ToolPermission.READ,
        requires_approval=False,
    ),
    "simulate_sensitive_action": ToolPolicy(
        permission=ToolPermission.SENSITIVE,
        requires_approval=True,
    ),
}


def get_tool_policy(tool_name: str) -> ToolPolicy | None:
    return TOOL_POLICIES.get(tool_name)


def requires_tool_approval(tool_name: str) -> bool:
    policy = get_tool_policy(tool_name)

    if policy is None:
        return True

    return (
        policy.requires_approval
        or policy.permission in (
            ToolPermission.WRITE,
            ToolPermission.SENSITIVE,
        )
    )
