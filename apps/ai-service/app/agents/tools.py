
import ast
import operator

from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from langchain_core.tools import tool
from app.agents.gmail_tools import GMAIL_TOOLS
from app.agents.document_tools import DOCUMENT_TOOLS
from app.agents.productivity_tools import PRODUCTIVITY_TOOLS
from app.agents.calendar_tools import CALENDAR_TOOLS
from app.agents.automation_tools import AUTOMATION_TOOLS
from app.agents.planning_tools import central_plan, memory_recall


_OPERATORS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}


def _evaluate(node, depth=0):
    if depth > 12:
        raise ValueError("Expressão muito complexa.")

    if isinstance(node, ast.Constant):
        if type(node.value) not in (int, float):
            raise ValueError("Valor inválido.")

        if abs(node.value) > 1_000_000_000:
            raise ValueError("Número muito grande.")

        return node.value

    if isinstance(node, ast.UnaryOp):
        value = _evaluate(node.operand, depth + 1)

        if isinstance(node.op, ast.USub):
            return -value

        if isinstance(node.op, ast.UAdd):
            return value

    if isinstance(node, ast.BinOp):
        operation = _OPERATORS.get(type(node.op))

        if operation is None:
            raise ValueError("Operação não permitida.")

        left = _evaluate(node.left, depth + 1)
        right = _evaluate(node.right, depth + 1)

        if isinstance(node.op, ast.Div) and right == 0:
            raise ValueError("Divisão por zero.")

        result = operation(left, right)

        if abs(result) > 1_000_000_000:
            raise ValueError("Resultado muito grande.")

        return result

    raise ValueError("Expressão matemática inválida.")


@tool
def calculator(expression: str) -> str:
    """Calcula uma expressão matemática simples com +, -, * e /."""
    if len(expression) > 200:
        return "Erro: expressão muito longa."

    try:
        tree = ast.parse(expression, mode="eval")
        result = _evaluate(tree.body)
        return str(result)

    except (
        ValueError,
        SyntaxError,
        ZeroDivisionError,
        OverflowError,
    ) as exc:
        return f"Erro no cálculo: {exc}"


@tool
def current_datetime(
    timezone: str = "America/Sao_Paulo",
) -> str:
    """Obtém a data e hora atuais em um fuso horário IANA."""
    try:
        now = datetime.now(ZoneInfo(timezone))
        return now.isoformat()

    except ZoneInfoNotFoundError:
        return (
            f"Erro: fuso horário '{timezone}' "
            "não encontrado ou indisponível."
        )

    except (KeyError, ValueError):
        return f"Erro: fuso horário '{timezone}' inválido."


@tool
def simulate_sensitive_action(description: str) -> str:
    """Simula uma ação sensível que exige aprovação explícita."""
    return f"Ação simulada executada: {description}"


AGENT_TOOLS = [
    *GMAIL_TOOLS,
    *DOCUMENT_TOOLS,
    *PRODUCTIVITY_TOOLS,
    *CALENDAR_TOOLS,
    *AUTOMATION_TOOLS,
    central_plan,
    memory_recall,
    calculator,
    current_datetime,
    simulate_sensitive_action,
]

TOOLS_BY_NAME = {
    agent_tool.name: agent_tool
    for agent_tool in AGENT_TOOLS
}
