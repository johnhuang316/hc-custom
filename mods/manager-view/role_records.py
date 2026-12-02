"""Read the role switchers' records on the machine that owns these sessions."""
import json
import os
from pathlib import Path
import re
import sys

base = Path.home()


def read(path, as_json=False):
    try:
        value = path.read_text(encoding="utf-8-sig").strip()
        return json.loads(value) if as_json else value
    except (OSError, ValueError):
        return None


def claude_session(directory, item):
    for pid in item.get("pids", []):
        if isinstance(pid, int) and pid > 0:
            record = read(directory / "sessions" / f"{pid}.json", True)
            if isinstance(record, dict) and record.get("pid") == pid and record.get("sessionId"):
                return record["sessionId"]
    return item.get("sid")


def last_claude_turn(item):
    directory = Path(os.environ.get("CLAUDE_CONFIG_DIR") or base / ".claude")
    sid = claude_session(directory, item)
    if not isinstance(sid, str) or not re.fullmatch(r"[\w-]{1,150}", sid):
        return {}
    for path in (directory / "projects").glob("*/" + sid + ".jsonl"):
        # Read backward. Tool results can be large; skip oversized/partial JSON lines.
        with path.open("rb") as stream:
            end = stream.seek(0, 2)
            tail = b""
            floor = max(0, end - 4 * 1024 * 1024)
            while end > floor:
                start = max(floor, end - 65536)
                stream.seek(start)
                lines = (stream.read(end - start) + tail).split(b"\n")
                tail = lines.pop(0) if start else b""
                for line in reversed(lines):
                    if b'"assistant"' not in line:
                        continue
                    try:
                        row = json.loads(line)
                    except (ValueError, UnicodeError):
                        continue
                    if not isinstance(row, dict) or row.get("type") != "assistant" or row.get("isSidechain"):
                        continue
                    message = row.get("message") or {}
                    model = message.get("model") or row.get("requestedModel")
                    if not model or model == "<synthetic>":
                        continue
                    return {"model": model, "effort": row.get("perTurnEffort") or row.get("effort")}
                end = start
    return {}


def lookup(sessions):
    known = sorted(p.stem for p in (base / ".agents/roles").glob("*.md"))
    claude_dir = Path(os.environ.get("CLAUDE_CONFIG_DIR") or base / ".claude")
    claude = {}
    if any(item["app"] == "claude" for item in sessions):
        for path in sorted((claude_dir / "plugins/store").glob("role-switcher_*.json"), key=lambda p: p.stat().st_mtime):
            values = read(path, True)
            if isinstance(values, dict):
                claude.update(values)
    roles = {}
    for item in sessions:
        kind, sid = item["app"], item.get("sid")
        if kind == "claude":
            sid = claude_session(claude_dir, item)
        if not isinstance(sid, str) or not re.fullmatch(r"[\w-]{1,150}", sid):
            continue
        value = None
        if kind == "claude":
            value = claude.get("role:" + sid)
        elif kind == "codex":
            root = Path(os.environ.get("CODEX_HOME") or base / ".codex")
            value = read(root / "role-state" / sid)
        elif kind == "agy":
            for directory in [base, *(base / ".agy-homes").glob("*")]:
                record = read(directory / ".gemini/role-state" / sid, True)
                if isinstance(record, dict) and record.get("role"):
                    value = record["role"]
                    break
        if isinstance(value, str) and value.strip():
            roles[item["address"]] = value.strip()
    return {"known": known, "roles": roles}


request = json.loads(sys.argv[1])
print(json.dumps(last_claude_turn(request) if isinstance(request, dict) else lookup(request)))
