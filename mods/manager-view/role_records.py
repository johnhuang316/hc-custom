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


def parent_map():
    """pid -> parent pid for every process, or {} if it can't be read."""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        class Entry(ctypes.Structure):
            _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                        ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                        ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                        ("szExeFile", ctypes.c_char * 260)]
        k32 = ctypes.windll.kernel32
        k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        snap = k32.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
        if snap in (None, wintypes.HANDLE(-1).value):
            return {}
        parents, entry = {}, Entry()
        entry.dwSize = ctypes.sizeof(Entry)
        try:
            ok = k32.Process32First(snap, ctypes.byref(entry))
            while ok:
                parents[entry.th32ProcessID] = entry.th32ParentProcessID
                ok = k32.Process32Next(snap, ctypes.byref(entry))
        finally:
            k32.CloseHandle(snap)
        return parents
    import subprocess
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    parents = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            parents[int(parts[0])] = int(parts[1])
    return parents


def descends(pid, ancestors, parents):
    for _ in range(32):
        if pid in ancestors:
            return True
        pid = parents.get(pid)
        if not pid:
            return False
    return False


def claude_session(directory, item):
    pids = [pid for pid in item.get("pids", []) if isinstance(pid, int) and pid > 0]
    for pid in pids:
        record = read(directory / "sessions" / f"{pid}.json", True)
        if isinstance(record, dict) and record.get("pid") == pid and record.get("sessionId"):
            return record["sessionId"]
    if item.get("sid"):
        return item["sid"]
    # The terminal's process is a wrapper (cmd.exe, a launcher script); Claude's record
    # is named after claude itself, somewhere below it.
    if pids:
        parents = parent_map()
        for path in (directory / "sessions").glob("*.json"):
            record = read(path, True)
            if isinstance(record, dict) and isinstance(record.get("pid"), int) and record.get("sessionId") \
                    and descends(record["pid"], set(pids), parents):
                return record["sessionId"]
    return None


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
