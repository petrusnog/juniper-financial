"""Business rules over the store. Money is always an integer number of cents."""

from __future__ import annotations

import calendar
import secrets
import time
from collections.abc import Callable
from datetime import date
from typing import Any

from finserver import records
from finserver.records import Invalid
from finserver.store import BUDGET, CATEGORY, PLAN, RECURRING, TX, Store, Unit


def new_id(prefix: str) -> str:
    return f"{prefix}{int(time.time() * 1000)}{secrets.token_hex(3)}"


def occurrence(rec: dict[str, Any], ym: str) -> dict[str, Any]:
    """The entry a fixed expense or income produces in month `ym` (same rule as app.js)."""
    year, month = int(ym[:4]), int(ym[5:])
    day = min(rec["day"], calendar.monthrange(year, month)[1])
    return {
        "id": f"r_{rec['id']}_{ym}", "type": rec["type"], "amount": rec["amount"],
        "category": rec["category"], "desc": rec["desc"], "date": f"{ym}-{day:02d}",
        "recId": rec["id"], "ym": ym, "paid": False,
    }


def month_entries(unit: Unit, ym: str) -> list[dict[str, Any]]:
    """Entries of a month, including the fixed ones the browser has not created yet.

    app.js only stores a fixed entry when someone opens its month, so a reader of the database
    alone would miss them. They are computed here and not written: reading changes nothing.
    """
    stored = unit.all(TX)
    have = {t["id"] for t in stored}
    entries = [t for t in stored if t["date"].startswith(ym)]
    for rec in unit.all(RECURRING):
        if rec["start"] <= ym:
            entry = occurrence(rec, ym)
            if entry["id"] not in have:
                entries.append(entry)
    return sorted((t for t in entries if not t.get("skipped")), key=lambda t: (t["date"], t["id"]))


def is_pending(entry: dict[str, Any]) -> bool:
    """Only generated entries (fixed or parcel) have a payment status."""
    return bool(entry.get("recId") or entry.get("planId")) and not entry.get("paid")


class Ledger:
    def __init__(self, store: Store, today: Callable[[], date] = date.today) -> None:
        self.store = store
        self.today = today

    def month(self, value: str | None) -> str:
        if not value:
            return self.today().strftime("%Y-%m")
        if not records.is_month(value):
            raise Invalid("mês deve estar no formato AAAA-MM")
        return value

    # --- reads ---

    def summary(self, ym: str | None = None) -> dict[str, Any]:
        ym = self.month(ym)
        with self.store.unit() as unit:
            entries = month_entries(unit, ym)
            budgets = self._budgets(unit, entries)

        def total(kind: str, pending: bool = False) -> int:
            return sum(
                t["amount"] for t in entries
                if t["type"] == kind and (not pending or is_pending(t))
            )

        income, expense = total("income"), total("expense")
        return {
            "month": ym, "entries": len(entries), "income": income, "expense": expense,
            "balance": income - expense, "to_receive": total("income", True),
            "to_pay": total("expense", True), "categories": budgets,
        }

    def budgets(self, ym: str | None = None) -> dict[str, Any]:
        ym = self.month(ym)
        with self.store.unit() as unit:
            entries = month_entries(unit, ym)
            names = {kind: self._category_names(unit, kind) for kind in ("expense", "income")}
            rows = self._budgets(unit, entries)
        return {"month": ym, "categories": rows, "valid_categories": names}

    def entries(
        self, ym: str | None = None, *, kind: str | None = None, category: str | None = None,
        text: str | None = None,
    ) -> tuple[str, list[dict[str, Any]]]:
        ym = self.month(ym)
        with self.store.unit() as unit:
            found = month_entries(unit, ym)
        needle = (text or "").casefold()
        return ym, [
            t for t in found
            if (not kind or t["type"] == kind)
            and (not category or t["category"].casefold() == category.casefold())
            and needle in t["desc"].casefold()
        ]

    def pending(self, ym: str | None = None) -> dict[str, Any]:
        """What is left to pay or receive in the month, plus stored entries left from before."""
        ym = self.month(ym)
        with self.store.unit() as unit:
            due = [t for t in month_entries(unit, ym) if is_pending(t)]
            earlier = sorted(
                (
                    t for t in unit.all(TX)
                    if t["date"][:7] < ym and is_pending(t) and not t.get("skipped")
                ),
                key=lambda t: t["date"],
            )
        return {"month": ym, "today": self.today().isoformat(), "due": due, "earlier": earlier}

    def _budgets(self, unit: Unit, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        limits = {b["category"]: b["value"] for b in unit.all(BUDGET)}
        spent: dict[str, int] = {}
        for t in entries:
            if t["type"] == "expense":
                spent[t["category"]] = spent.get(t["category"], 0) + t["amount"]
        rows = []
        for name in sorted(set(limits) | set(spent)):
            used, limit = spent.get(name, 0), limits.get(name)
            status = None
            if limit:
                status = "over" if used > limit else "warning" if used > limit * 0.8 else "ok"
            rows.append({"category": name, "spent": used, "budget": limit, "status": status})
        return rows

    def _category_names(self, unit: Unit, kind: str) -> list[str]:
        base = records.EXPENSE_CATEGORIES if kind == "expense" else records.INCOME_CATEGORIES
        custom = sorted(
            c["name"] for c in unit.all(CATEGORY) if c["type"] == kind and c["name"] not in base
        )
        return [*base, *custom]

    def _category(self, unit: Unit, kind: str, name: str) -> str:
        names = self._category_names(unit, kind)
        for known in names:
            if known.casefold() == name.strip().casefold():
                return known
        raise Invalid(f"categoria desconhecida. Use uma destas: {', '.join(names)}")

    # --- writes asked for in words (MCP) ---

    def add(
        self, kind: str, amount: int, category: str, desc: str, on: str | None = None
    ) -> dict[str, Any]:
        with self.store.unit(write=True) as unit:
            entry = records.transaction({
                "id": new_id("l"), "type": kind, "amount": amount,
                "category": self._category(unit, kind, category), "desc": desc.strip(),
                "date": on or self.today().isoformat(),
            })
            unit.put(TX, entry["id"], entry)
        return entry

    def _find(self, unit: Unit, key: str, desc: str, amount: int) -> dict[str, Any]:
        """The entry `key`, only if it is the one the person was shown (description and value)."""
        entry = unit.get(TX, key)
        if entry is None and key.startswith("r_"):
            body, _, ym = key[2:].rpartition("_")
            rec = unit.get(RECURRING, body)
            if rec is not None and records.is_month(ym) and rec["start"] <= ym:
                entry = occurrence(rec, ym)
        if entry is None or entry.get("skipped"):
            raise Invalid("lançamento não encontrado; liste os lançamentos e use o id de lá")
        if entry["amount"] != amount or entry["desc"].casefold() != desc.strip().casefold():
            raise Invalid(
                "a descrição ou o valor não batem com o lançamento desse id; nada foi alterado"
            )
        return entry

    def set_paid(self, key: str, desc: str, amount: int, paid: bool) -> dict[str, Any]:
        with self.store.unit(write=True) as unit:
            entry = self._find(unit, key, desc, amount)
            if not (entry.get("recId") or entry.get("planId")):
                raise Invalid("só fixos e parcelas têm situação de pagamento")
            entry["paid"] = paid
            unit.put(TX, entry["id"], entry)
        return entry

    def delete(self, key: str, desc: str, amount: int) -> dict[str, Any]:
        with self.store.unit(write=True) as unit:
            entry = self._find(unit, key, desc, amount)
            if entry.get("recId"):  # a removed fixed entry is marked, or it would come back
                unit.put(TX, entry["id"], {**entry, "skipped": True})
            else:
                unit.delete(TX, entry["id"])
        return entry

    def set_budget(self, category: str, value: int) -> str:
        with self.store.unit(write=True) as unit:
            name = self._category(unit, "expense", category)
            _budget(unit, name, value)
        return name

    # --- the storage interface of app.js ---

    def state(self) -> dict[str, Any]:
        with self.store.unit() as unit:
            return {
                "tx": unit.all(TX),
                "b": {b["category"]: b["value"] for b in unit.all(BUDGET)},
                "r": unit.all(RECURRING),
                "c": unit.all(CATEGORY),
                "p": unit.all(PLAN),
            }

    def apply(self, op: str, args: list[Any]) -> None:
        handler = _OPERATIONS.get(op)
        if handler is None:
            raise Invalid("operação desconhecida")
        with self.store.unit(write=True) as unit:
            try:
                handler(unit, *args)
            except TypeError as exc:
                raise Invalid("argumentos inválidos") from exc

    def export(self) -> dict[str, Any]:
        state = self.state()
        return {
            "app": records.APP, "schema": records.SCHEMA,
            "exportedAt": f"{self.today().isoformat()}T00:00:00.000Z",
            "transactions": state["tx"],
            "budgets": [{"category": k, "value": v} for k, v in state["b"].items()],
            "recurring": state["r"], "categories": state["c"], "installments": state["p"],
        }

    def restore_backup(self, data: Any) -> dict[str, int]:
        """Merge a schema 1 backup by id. Nothing is deleted; invalid records are counted."""
        if not isinstance(data, dict) or data.get("app") != records.APP:
            raise Invalid("este arquivo não é um backup do juniper-financial")
        if data.get("schema") != records.SCHEMA:
            raise Invalid("versão de schema não suportada")
        counts = {"transactions": 0, "budgets": 0, "recurring": 0, "categories": 0,
                  "installments": 0, "invalid": 0}
        parts = (
            ("transactions", TX, records.transaction), ("recurring", RECURRING, records.recurring),
            ("categories", CATEGORY, records.category), ("installments", PLAN, records.plan),
        )
        with self.store.unit(write=True) as unit:
            for field, kind, clean in parts:
                for item in data.get(field) or []:
                    try:
                        record = clean(item)
                    except Invalid:
                        counts["invalid"] += 1
                        continue
                    unit.put(kind, record["id"], record)
                    counts[field] += 1
            for item in data.get("budgets") or []:
                if (
                    isinstance(item, dict) and records.is_name(item.get("category"))
                    and records.is_amount(item.get("value"))
                ):
                    _budget(unit, item["category"], item["value"])
                    counts["budgets"] += 1
                else:
                    counts["invalid"] += 1
        return counts


def _budget(unit: Unit, name: Any, value: Any) -> None:
    if not records.is_name(name) or not isinstance(value, int) or value > records.MAX_AMOUNT:
        raise Invalid("meta inválida")
    if value > 0:
        unit.put(BUDGET, name, {"category": name, "value": value})
    else:
        unit.delete(BUDGET, name)


def _creator(kind: str, clean: Callable[[Any], dict[str, Any]], prefix: str) -> Callable[..., None]:
    def create(unit: Unit, data: dict[str, Any]) -> None:
        record = clean({**data, "id": new_id(prefix)})
        unit.put(kind, record["id"], record)

    return create


def _putter(kind: str, clean: Callable[[Any], dict[str, Any]]) -> Callable[..., None]:
    def put(unit: Unit, key: str, data: dict[str, Any]) -> None:
        # Create if absent: the browser "puts" generated entries, and a second tab (or a write
        # made through MCP in between) must not reset one that was already marked as paid.
        if unit.get(kind, key) is None:
            unit.put(kind, key, clean({**data, "id": key}))

    return put


def _updater(kind: str, clean: Callable[[Any], dict[str, Any]]) -> Callable[..., None]:
    def update(unit: Unit, key: str, patch: dict[str, Any]) -> None:
        current = unit.get(kind, key)
        if current is None:
            raise Invalid("registro não encontrado")
        unit.put(kind, key, clean({**current, **patch, "id": key}))

    return update


def _remover(kind: str) -> Callable[..., None]:
    def remove(unit: Unit, key: str) -> None:
        unit.delete(kind, key)

    return remove


def _restore(unit: Unit, payload: dict[str, Any]) -> None:
    """The `restore` of app.js: merge by id (backup and bank statement import)."""
    for field, kind, clean in (
        ("tx", TX, records.transaction), ("r", RECURRING, records.recurring),
        ("c", CATEGORY, records.category), ("p", PLAN, records.plan),
    ):
        for item in payload.get(field) or []:
            record = clean(item)
            unit.put(kind, record["id"], record)
    for name, value in (payload.get("b") or {}).items():
        _budget(unit, name, value)


_OPERATIONS: dict[str, Callable[..., None]] = {
    "add": _creator(TX, records.transaction, "l"),
    "put": _putter(TX, records.transaction),
    "update": _updater(TX, records.transaction),
    "remove": _remover(TX),
    "setBudget": _budget,
    "addRec": _creator(RECURRING, records.recurring, "r"),
    "updateRec": _updater(RECURRING, records.recurring),
    "removeRec": _remover(RECURRING),
    "addCat": _creator(CATEGORY, records.category, "c"),
    "updateCat": _updater(CATEGORY, records.category),
    "removeCat": _remover(CATEGORY),
    "putPlan": _putter(PLAN, records.plan),
    "updatePlan": _updater(PLAN, records.plan),
    "removePlan": _remover(PLAN),
    "restore": _restore,
}
