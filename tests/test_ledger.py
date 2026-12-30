"""Business rules and storage. All data here is made up."""

from datetime import date

import pytest

from finserver.ledger import Ledger
from finserver.records import Invalid
from finserver.store import Store


@pytest.fixture
def ledger(tmp_path):
    return Ledger(Store(tmp_path / "fin.db"), today=lambda: date(2030, 3, 15))


def add_fixed(ledger, **over):
    data = {"type": "expense", "amount": 100000, "day": 31, "category": "Moradia",
            "desc": "Aluguel", "start": "2030-01", **over}
    ledger.apply("addRec", [data])
    return ledger.state()["r"][-1]


def test_fixed_entries_count_before_the_browser_creates_them(ledger):
    add_fixed(ledger)
    summary = ledger.summary("2030-02")
    assert summary["expense"] == summary["to_pay"] == 100000
    _, found = ledger.entries("2030-02")
    assert found[0]["date"] == "2030-02-28"  # day 31 is clamped to the end of the month
    assert ledger.state()["tx"] == []  # reading wrote nothing
    assert ledger.summary("2029-12")["entries"] == 0  # before the start month


def test_a_stored_occurrence_is_not_counted_twice(ledger):
    rec = add_fixed(ledger)
    key = f"r_{rec['id']}_2030-03"
    entry = {"type": "expense", "amount": 90000, "category": "Moradia", "desc": "Aluguel",
             "date": "2030-03-31", "recId": rec["id"], "ym": "2030-03", "paid": False}
    ledger.apply("put", [key, entry])
    assert ledger.summary("2030-03")["expense"] == 90000
    ledger.apply("put", [key, {**entry, "amount": 1}])  # put never overwrites
    assert ledger.summary("2030-03")["expense"] == 90000


def test_paying_and_deleting_a_fixed_entry_not_yet_stored(ledger):
    rec = add_fixed(ledger)
    key = f"r_{rec['id']}_2030-03"
    ledger.set_paid(key, "Aluguel", 100000, True)
    assert ledger.pending("2030-03")["due"] == []
    ledger.delete(key, "aluguel", 100000)
    assert ledger.summary("2030-03")["entries"] == 0  # marked as skipped, does not come back
    assert ledger.summary("2030-04")["entries"] == 1


def test_a_write_needs_the_description_and_value_of_the_entry(ledger):
    entry = ledger.add("expense", 5000, "mercado", "Feira")
    assert entry["category"] == "Mercado" and entry["date"] == "2030-03-15"
    for desc, amount in (("Outra", 5000), ("Feira", 5001)):
        with pytest.raises(Invalid, match="não batem"):
            ledger.delete(entry["id"], desc, amount)
    assert ledger.summary()["expense"] == 5000


def test_manual_entries_have_no_payment_status(ledger):
    entry = ledger.add("expense", 5000, "Mercado", "Feira")
    with pytest.raises(Invalid):
        ledger.set_paid(entry["id"], "Feira", 5000, True)


def test_unknown_category_and_bad_values_are_refused(ledger):
    with pytest.raises(Invalid, match="categoria desconhecida"):
        ledger.add("expense", 100, "Naves", "x")
    for amount in (0, -1, 10**12):
        with pytest.raises(Invalid):
            ledger.add("expense", amount, "Mercado", "x")
    with pytest.raises(Invalid):
        ledger.add("expense", 100, "Mercado", "x", "2030-02-30")


def test_budget_status(ledger):
    ledger.set_budget("Mercado", 10000)
    for amount, status in ((8000, "ok"), (500, "warning"), (2000, "over")):
        ledger.add("expense", amount, "Mercado", "compra")
        assert ledger.budgets()["categories"][0]["status"] == status
    ledger.set_budget("Mercado", 0)
    assert ledger.budgets()["categories"][0]["budget"] is None


def test_overdue_stored_entries_show_up_later(ledger):
    rec = add_fixed(ledger)
    ledger.apply("put", [f"r_{rec['id']}_2030-01", {
        "type": "expense", "amount": 100000, "category": "Moradia", "desc": "Aluguel",
        "date": "2030-01-31", "recId": rec["id"], "ym": "2030-01", "paid": False}])
    assert [t["date"] for t in ledger.pending()["earlier"]] == ["2030-01-31"]


BACKUP = {
    "app": "juniper-financial", "schema": 1,
    "transactions": [
        {"id": "a1", "type": "expense", "amount": 1234, "category": "Lazer", "desc": "Cinema",
         "date": "2030-03-02"},
        {"id": "p_x_1", "type": "expense", "amount": 500, "category": "Outros", "desc": "TV (1/2)",
         "date": "2030-03-05", "planId": "x", "parcel": 1, "parcels": 2, "ym": "2030-03",
         "paid": True},
        {"id": "bad id!", "type": "expense", "amount": 1, "date": "2030-03-02"},
    ],
    "budgets": [{"category": "Lazer", "value": 2000}, {"category": "x", "value": -1}],
    "recurring": [{"id": "r1", "type": "income", "amount": 700000, "day": 5,
                   "category": "Salário", "desc": "Salário", "start": "2030-01"}],
    "categories": [{"id": "c1", "type": "expense", "name": "Pets"}],
    "installments": [{"id": "x", "desc": "TV", "card": "", "category": "Outros", "n": 2,
                      "start": 1, "amount": 500, "extra": 0, "first": "2030-03-05"}],
}


def test_restoring_a_backup_twice_neither_loses_nor_duplicates(ledger, tmp_path):
    first = ledger.restore_backup(BACKUP)
    state = ledger.state()
    assert ledger.restore_backup(BACKUP) == first
    assert ledger.state() == state
    assert first == {"transactions": 2, "budgets": 1, "recurring": 1, "categories": 1,
                     "installments": 1, "invalid": 2}
    other = Ledger(Store(tmp_path / "other.db"))
    other.restore_backup(ledger.export())
    assert other.state() == state


def test_restore_refuses_another_file(ledger):
    with pytest.raises(Invalid):
        ledger.restore_backup({"app": "outro"})


def test_a_failed_operation_changes_nothing(ledger):
    with pytest.raises(Invalid):
        ledger.apply("restore", [{"tx": [BACKUP["transactions"][0], {"id": "z"}]}])
    assert ledger.state()["tx"] == []
    for op, args in (("drop", []), ("add", []), ("update", ["nada", {}])):
        with pytest.raises(Invalid):
            ledger.apply(op, args)
