"""Command line: `serve` (default), `import` a backup, `export` one."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from finserver.ledger import Ledger
from finserver.records import Invalid
from finserver.store import Store


def secret(name: str) -> str:
    """From `NAME_FILE` (preferred, a mounted file) or `NAME`."""
    path = os.environ.get(f"{name}_FILE")
    if path:
        return Path(path).read_text(encoding="utf-8").strip()
    return os.environ.get(name, "").strip()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="finserver")
    commands = parser.add_subparsers(dest="command")
    commands.add_parser("serve")
    commands.add_parser("import").add_argument("file", type=Path)
    commands.add_parser("export").add_argument("file", type=Path)
    args = parser.parse_args(argv)

    ledger = Ledger(Store(Path(os.environ.get("FIN_DB", "data/financial.db"))))
    try:
        if args.command == "import":
            counts = ledger.restore_backup(json.loads(args.file.read_text(encoding="utf-8-sig")))
            print(json.dumps(counts))
            return 0
        if args.command == "export":
            args.file.touch(mode=0o600)
            args.file.write_text(
                json.dumps(ledger.export(), ensure_ascii=False, indent=2), encoding="utf-8"
            )
            return 0

        import uvicorn

        from finserver.web import build_app

        hosts = os.environ.get("FIN_ALLOWED_HOSTS", "localhost,127.0.0.1")
        app = build_app(
            ledger,
            ui_password=secret("FIN_UI_PASSWORD"),
            mcp_token=secret("FIN_MCP_TOKEN"),
            allowed_hosts=[h.strip() for h in hosts.split(",") if h.strip()],
        )
        uvicorn.run(
            app,
            host=os.environ.get("FIN_HOST", "127.0.0.1"),
            port=int(os.environ.get("FIN_PORT", "8000")),
            access_log=False,
        )
        return 0
    except (Invalid, ValueError, OSError) as exc:
        print(f"erro: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
