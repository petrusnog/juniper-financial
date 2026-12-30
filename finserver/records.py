"""Validation of every record that enters the database. Mirrors the `clean*` functions of app.js."""

from __future__ import annotations

import re
from datetime import date
from typing import Any

APP, SCHEMA = "juniper-financial", 1
EXPENSE_CATEGORIES = (
    "Moradia", "Mercado", "Transporte", "Saúde", "Lazer", "Educação", "Assinaturas", "Outros",
)
INCOME_CATEGORIES = ("Salário", "Extra", "Investimentos", "Outros")
MAX_PARCELS = 60
MAX_AMOUNT = 100_000_000_000  # cents; keeps sums far from precision limits in the browser

_ID = re.compile(r"[A-Za-z0-9_.-]{1,100}")
_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_YM = re.compile(r"\d{4}-(0[1-9]|1[0-2])")
_NAME = re.compile(r"[\w \-]{1,30}")


class Invalid(ValueError):
    """A record or argument that must not be stored."""


def is_id(value: Any) -> bool:
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def is_month(value: Any) -> bool:
    return isinstance(value, str) and _YM.fullmatch(value) is not None


def is_date(value: Any) -> bool:
    if not isinstance(value, str) or _DATE.fullmatch(value) is None:
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def is_name(value: Any) -> bool:
    return isinstance(value, str) and _NAME.fullmatch(value) is not None


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_amount(value: Any) -> bool:
    return _is_int(value) and 0 < value <= MAX_AMOUNT


def _text(value: Any, size: int) -> str:
    return value[:size] if isinstance(value, str) else ""


def _base(x: Any) -> dict[str, Any]:
    if not isinstance(x, dict) or not is_id(x.get("id")):
        raise Invalid("registro sem id válido")
    if x.get("type") not in ("income", "expense"):
        raise Invalid("tipo deve ser income ou expense")
    if not is_amount(x.get("amount")):
        raise Invalid("valor deve ser um inteiro positivo, em centavos")
    return {"id": x["id"], "type": x["type"], "amount": x["amount"]}


def transaction(x: Any) -> dict[str, Any]:
    out = _base(x)
    if not is_date(x.get("date")):
        raise Invalid("data inválida (AAAA-MM-DD)")
    out["category"] = _text(x.get("category"), 40) or "Outros"
    out["desc"] = _text(x.get("desc"), 80)
    out["date"] = x["date"]
    ym = x["ym"] if is_month(x.get("ym")) else x["date"][:7]
    if x.get("recId") and is_id(x["recId"]):
        out.update(recId=x["recId"], ym=ym, paid=x.get("paid") is True)
    parcel, parcels = x.get("parcel"), x.get("parcels")
    if (
        x.get("planId") and is_id(x["planId"]) and _is_int(parcel) and _is_int(parcels)
        and 1 <= parcel <= parcels <= MAX_PARCELS
    ):
        out.update(planId=x["planId"], parcel=parcel, parcels=parcels, ym=ym,
                   paid=x.get("paid") is True)
    if x.get("skipped") is True:
        out["skipped"] = True
    return out


def recurring(x: Any) -> dict[str, Any]:
    out = _base(x)
    if not _is_int(x.get("day")) or not 1 <= x["day"] <= 31 or not is_month(x.get("start")):
        raise Invalid("fixo com dia ou mês inicial inválido")
    out.update(day=x["day"], category=_text(x.get("category"), 40) or "Outros",
               desc=_text(x.get("desc"), 80), start=x["start"])
    return out


def category(x: Any) -> dict[str, Any]:
    if not isinstance(x, dict) or not is_id(x.get("id")):
        raise Invalid("categoria sem id válido")
    if x.get("type") not in ("income", "expense") or not is_name(x.get("name")):
        raise Invalid("categoria inválida")
    return {"id": x["id"], "type": x["type"], "name": x["name"]}


def plan(x: Any) -> dict[str, Any]:
    if not isinstance(x, dict) or not is_id(x.get("id")):
        raise Invalid("parcelamento sem id válido")
    n, start, extra = x.get("n"), x.get("start"), x.get("extra") or 0
    if not _is_int(n) or not 2 <= n <= MAX_PARCELS or not _is_int(start) or not 1 <= start <= n:
        raise Invalid("número de parcelas inválido")
    if not is_amount(x.get("amount")) or not _is_int(extra) or extra < 0:
        raise Invalid("valor de parcela inválido")
    if not is_date(x.get("first")):
        raise Invalid("data inicial inválida")
    return {
        "id": x["id"], "desc": _text(x.get("desc"), 60), "card": _text(x.get("card"), 30),
        "category": _text(x.get("category"), 40) or "Outros", "n": n, "start": start,
        "amount": x["amount"], "extra": extra, "first": x["first"],
    }
