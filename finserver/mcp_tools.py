"""MCP tools. Text is in Portuguese because it reaches the person through the assistant.

Amounts go in and out in reais; inside they are integer cents. Writes that touch an existing
entry also take its description and value, so what the person approves is what changes.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import ROUND_HALF_UP, Decimal
from functools import wraps
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from finserver.ledger import Ledger, is_pending
from finserver.records import Invalid

MAX_ROWS = 100


def brl(cents: int) -> str:
    sign = "-" if cents < 0 else ""
    reais, rest = divmod(abs(cents), 100)
    return f"{sign}R$ {reais:,}".replace(",", ".") + f",{rest:02d}"


def cents(value: float) -> int:
    return int((Decimal(str(value)) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def line(t: dict[str, Any]) -> str:
    status = ""
    if t.get("recId") or t.get("planId"):
        status = " [em aberto]" if is_pending(t) else " [pago]"
    sign = "+" if t["type"] == "income" else "-"
    return (
        f"{t['date']} {sign}{brl(t['amount'])} {t['category']} — {t['desc'] or '(sem descrição)'}"
        f"{status} (id {t['id']})"
    )


def rows(entries: list[dict[str, Any]]) -> str:
    text = "\n".join(line(t) for t in entries[:MAX_ROWS])
    if len(entries) > MAX_ROWS:
        text += f"\n… mais {len(entries) - MAX_ROWS}; filtre por categoria ou texto."
    return text


def budget_lines(categories: list[dict[str, Any]]) -> str:
    labels = {"over": "estourou", "warning": "perto do limite", "ok": "dentro"}
    return "\n".join(
        f"{c['category']}: {brl(c['spent'])}"
        + (f" de {brl(c['budget'])} ({labels[c['status']]})" if c["budget"] else " (sem meta)")
        for c in categories
    )


def build_mcp(ledger: Ledger) -> MCPServer:
    mcp = MCPServer("juniper-financial")

    def tool(name: str, description: str):
        def register(fn: Callable[..., str]) -> Callable[..., str]:
            @wraps(fn)
            def run(*args: Any, **kwargs: Any) -> str:
                try:
                    return fn(*args, **kwargs)
                except Invalid as exc:  # a refusal the person should read; crashes stay hidden
                    raise ToolError(str(exc)) from exc

            mcp.tool(name=name, description=description, structured_output=False)(run)
            return run

        return register

    @tool(
        "month_summary",
        "Resumo financeiro de um mês: receitas, despesas, saldo, o que falta pagar e receber e "
        "gasto por categoria. Sem 'month', o mês atual.",
    )
    def month_summary(month: str = "") -> str:
        s = ledger.summary(month)
        head = (
            f"Mês {s['month']}: receitas {brl(s['income'])}, despesas {brl(s['expense'])}, "
            f"saldo {brl(s['balance'])}. A pagar {brl(s['to_pay'])}, a receber "
            f"{brl(s['to_receive'])}. {s['entries']} lançamentos."
        )
        return head + ("\n" + budget_lines(s["categories"]) if s["categories"] else "")

    @tool(
        "list_transactions",
        "Lançamentos de um mês, com o id de cada um. Filtros opcionais: type (income/expense), "
        "category e text (trecho da descrição).",
    )
    def list_transactions(
        month: str = "",
        type: Literal["income", "expense", ""] = "",
        category: str = "",
        text: str = "",
    ) -> str:
        ym, found = ledger.entries(month, kind=type, category=category, text=text)
        return rows(found) if found else f"Nenhum lançamento em {ym} com esse filtro."

    @tool(
        "budget_status",
        "Situação das metas por categoria no mês e a lista de categorias válidas.",
    )
    def budget_status(month: str = "") -> str:
        b = ledger.budgets(month)
        names = b["valid_categories"]
        body = budget_lines(b["categories"]) or "Sem metas nem gastos no mês."
        return (
            f"Mês {b['month']}\n{body}\nCategorias de despesa: {', '.join(names['expense'])}\n"
            f"Categorias de receita: {', '.join(names['income'])}"
        )

    @tool(
        "pending_bills",
        "Contas a pagar e a receber (fixos e parcelas em aberto) no mês, mais as de meses "
        "anteriores que ficaram em aberto.",
    )
    def pending_bills(month: str = "") -> str:
        p = ledger.pending(month)
        text = f"Hoje é {p['today']}.\n"
        text += f"Em aberto em {p['month']}:\n{rows(p['due'])}" if p["due"] else (
            f"Nada em aberto em {p['month']}."
        )
        if p["earlier"]:
            text += f"\nDe meses anteriores:\n{rows(p['earlier'])}"
        return text

    @tool(
        "add_transaction",
        "Lança uma receita ou despesa. 'amount' em reais (ex.: 49.9). 'date' é AAAA-MM-DD; "
        "sem ela, hoje. A categoria precisa existir (veja budget_status).",
    )
    def add_transaction(
        type: Literal["income", "expense"],
        amount: float,
        category: str,
        description: str,
        date: str = "",
    ) -> str:
        return "Lançado: " + line(
            ledger.add(type, cents(amount), category, description, date or None)
        )

    @tool(
        "set_paid",
        "Marca um fixo ou parcela como pago/recebido (paid=false desfaz). Informe id, "
        "description e amount exatamente como aparecem em list_transactions ou pending_bills.",
    )
    def set_paid(id: str, description: str, amount: float, paid: bool = True) -> str:
        return "Atualizado: " + line(ledger.set_paid(id, description, cents(amount), paid))

    @tool(
        "delete_transaction",
        "Apaga um lançamento. Informe id, description e amount exatamente como aparecem em "
        "list_transactions.",
    )
    def delete_transaction(id: str, description: str, amount: float) -> str:
        return "Apagado: " + line(ledger.delete(id, description, cents(amount)))

    @tool("set_budget", "Define a meta mensal de uma categoria de despesa, em reais (0 remove).")
    def set_budget(category: str, amount: float) -> str:
        if amount < 0:
            raise Invalid("a meta não pode ser negativa")
        name = ledger.set_budget(category, cents(amount))
        return f"Meta de {name}: {brl(cents(amount))}" if amount else f"Meta de {name} removida."

    return mcp
