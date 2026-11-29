
from dataclasses import dataclass
from enum import Enum
from app.agents.productivity_agent import PRODUCTIVITY_READS,PRODUCTIVITY_WRITES
from app.agents.calendar_agent import CALENDAR_READS,CALENDAR_WRITES
from app.agents.automation_tools import AUTOMATION_READS, AUTOMATION_WRITES


class ToolPermission(str, Enum):
    READ = "read"
    WRITE = "write"
    SENSITIVE = "sensitive"


@dataclass(frozen=True)
class ToolPolicy:
    permission: ToolPermission
    requires_approval: bool


TOOL_POLICIES = {
    'central_plan': ToolPolicy(permission=ToolPermission.READ, requires_approval=False),
    'memory_recall': ToolPolicy(permission=ToolPermission.READ, requires_approval=False),
    **{name:ToolPolicy(permission=ToolPermission.READ,requires_approval=False) for name in AUTOMATION_READS},
    **{name:ToolPolicy(permission=ToolPermission.WRITE,requires_approval=True) for name in AUTOMATION_WRITES},
    **{name:ToolPolicy(permission=ToolPermission.READ,requires_approval=False) for name in CALENDAR_READS},
    **{name:ToolPolicy(permission=ToolPermission.WRITE,requires_approval=True) for name in CALENDAR_WRITES},
    **{name:ToolPolicy(permission=ToolPermission.READ,requires_approval=False) for name in PRODUCTIVITY_READS},
    **{name:ToolPolicy(permission=ToolPermission.WRITE,requires_approval=True) for name in PRODUCTIVITY_WRITES},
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
