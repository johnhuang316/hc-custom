"""Read the visible messages for the agent attached to the source terminal."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from uuid import UUID


def codex_messages(path):
    with path.open("rb") as records:
        for raw in records:
            if b'"event_msg"' not in raw[:160]:
                continue
            try:
                record = json.loads(raw)
            except ValueError:
                # The active writer may still be appending the last record.
                continue
            if record.get("type") != "event_msg":
                continue
            event = record["payload"]
            kind = event.get("type")
            if kind == "item_completed":
                item = event["item"]
                role = {"UserMessage": "你", "AgentMessage": "Codex"}.get(item.get("type"))
                if role:
                    text = "\n".join(part["text"] for part in item.get("content", [])
                                     if part.get("type", "").lower() == "text" and part.get("text"))
                    if text:
                        yield role, text
            elif kind in ("user_message", "agent_message") and event.get("message"):
                yield ("你" if kind == "user_message" else "Codex"), event["message"]


def records(path):
    with path.open("rb") as stream:
        for line in stream:
            try:
                yield json.loads(line)
            except ValueError:
                continue


def descendants(pids):
    if not pids:
        return set()
    if os.name == "nt":
        cmd = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
               "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | "
               "ForEach-Object { '{0} {1}' -f $_.ProcessId,$_.ParentProcessId }"]
    else:
        cmd = ["ps", "-axo", "pid=,ppid="]
    children = {}
    for line in subprocess.check_output(cmd, timeout=8).splitlines():
        pid, parent = map(int, line.split())
        children.setdefault(parent, []).append(pid)
    pending = list(pids)
    result = set()
    while pending:
        pid = pending.pop()
        if pid not in result:
            result.add(pid)
            pending.extend(children.get(pid, ()))
    return result


def claude_messages(session, pids):
    root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    sessions = root / "sessions"

    def registered(ids):
        found = set()
        for pid in ids:
            try:
                record = json.loads((sessions / f"{pid}.json").read_bytes())
                if record.get("pid") == pid:
                    found.add(str(UUID(record["sessionId"])))
            except (OSError, KeyError, ValueError):
                continue
        return found

    active = registered(pids) or registered(descendants(pids))
    if len(active) > 1:
        return
    session = next(iter(active), session)
    if not session:
        return
    for path in (root / "projects").glob(f"*/{session}.jsonl"):
        for record in records(path):
            role = {"user": "你", "assistant": "Claude"}.get(record.get("type"))
            if not role or record.get("isSidechain") or record.get("isMeta"):
                continue
            content = record.get("message", {}).get("content")
            if isinstance(content, list):
                content = "\n".join(p["text"] for p in content if p.get("type") == "text")
            if isinstance(content, str) and content.strip():
                yield role, content
        return


def windows_holders(path):
    # FileProcessIdsUsingFileInformation reports PIDs with this file open.
    import ctypes
    import msvcrt
    word = ctypes.c_size_t
    iosb = (word * 2)()
    buf = (word * 256)()
    try:
        with path.open("rb") as stream:
            handle = ctypes.c_void_p(msvcrt.get_osfhandle(stream.fileno()))
            status = ctypes.windll.ntdll.NtQueryInformationFile(
                handle, iosb, buf, ctypes.sizeof(buf), 47)
    except OSError:
        return set()
    return set(buf[1:1 + buf[0]]) if status == 0 else set()


def agy_roots():
    home = Path.home()
    yield home / ".gemini/antigravity-cli"
    for profile in (home / ".agy-homes").glob("*"):
        yield profile / ".gemini/antigravity-cli"


def agy_thread(session, pids):
    active = descendants(pids)
    paths = set()
    if os.name == "nt":
        for root in agy_roots():
            for path in (root / "presence").glob("*.lock"):
                db = root / "conversations" / (path.stem + ".db")
                if active & windows_holders(db):
                    paths.add((root, path.stem))
    elif active and (lsof := shutil.which("lsof") or ("/usr/sbin/lsof" if sys.platform == "darwin" else None)):
        cmd = [lsof, "-nP", "-p", ",".join(map(str,active)), "-Fn"]
        output = subprocess.run(cmd, capture_output=True, timeout=6).stdout
        for line in os.fsdecode(output).splitlines():
            if line.startswith("n/") and "/antigravity-cli/presence/" in line and line.endswith(".lock"):
                lock = Path(line[1:])
                paths.add((lock.parent.parent, lock.stem))
    if len(paths) == 1:
        return paths.pop()
    if session:
        for root in agy_roots():
            if (root / "brain" / session).is_dir():
                return root, session
    return None


def agy_messages(session, pids):
    match = agy_thread(session, pids)
    if not match:
        return
    root, thread = match
    logs = root / "brain" / thread / ".system_generated/logs"
    for name in ("transcript_full.jsonl", "transcript.jsonl"):
        if not (logs / name).is_file():
            continue
        for record in records(logs / name):
            kind, text = record.get("type"), record.get("content")
            if not isinstance(text, str) or not text.strip():
                continue
            if kind == "USER_INPUT":
                request = re.search(r"<USER_REQUEST>(.*?)</USER_REQUEST>", text, re.S)
                yield "你", request[1].strip() if request else text
            elif kind == "PLANNER_RESPONSE":
                yield "agy", text
        return


def main():
    request = json.loads(sys.argv[1])
    session = str(UUID(request["id"])) if request.get("id") else None
    pids = request.get("pids", [])
    if request["kind"] == "codex" and session:
        root = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        path = next(root.glob(f"*/*/*/rollout-*-{session}.jsonl"), None)
        messages = codex_messages(path) if path else ()
    elif request["kind"] == "claude":
        messages = claude_messages(session, pids)
    elif request["kind"] == "agy":
        messages = agy_messages(session, pids)
    else:
        return
    for role, text in messages:
        sys.stdout.buffer.write(f"{role}  {text}\n\n".encode("utf-8"))


if __name__ == "__main__":
    main()
