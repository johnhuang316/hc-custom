// fzf for the Files panel: find a file by name (fzf's own walker) or by its text
// (ripgrep reloading on every keystroke), in Herdr's peek, on the space's machine.
// The pick comes back through a small JSON file the launcher writes.
import { exec, hc, terminals, run, readTextFile, appHome } from "herdr";
import { pythonCommand } from "./platform.js";
import { fileOp } from "./ops.js";

const SKIP = ".git,node_modules,dist,build,out,.next,.nuxt,target,Pods,.venv,venv,__pycache__,.gradle,.expo,.turbo,coverage";

// Runs inside the peek terminal: finds fzf／rg (also where winget and Homebrew put
// them, which a terminal's PATH may lack), runs fzf, writes {key, line} to `out`.
const LAUNCHER = String.raw`
import glob, json, os, shutil, subprocess, sys
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")
    except Exception:
        pass
mode, out, skip = sys.argv[1], sys.argv[2], sys.argv[3]
nt = os.name == "nt"
extra = []
if nt:
    local = os.environ.get("LOCALAPPDATA", "")
    extra.append(os.path.join(local, "Microsoft", "WinGet", "Links"))
    for name in ("fzf.exe", "*/rg.exe"):
        extra += [os.path.dirname(p) for p in glob.glob(os.path.join(local, "Microsoft", "WinGet", "Packages", "*", name))]
else:
    extra += ["/opt/homebrew/bin", "/usr/local/bin", os.path.expanduser("~/.local/bin"), os.path.expanduser("~/bin")]
os.environ["PATH"] = os.pathsep.join(extra + [os.environ.get("PATH", "")])
fzf, rg = shutil.which("fzf"), shutil.which("rg")

def fail(message):
    print(message)
    try:
        input("按 Enter 關閉")
    except EOFError:
        pass
    sys.exit(1)

if not fzf:
    fail("找不到 fzf：Windows 用 winget install junegunn.fzf，macOS 用 brew install fzf")
keys = "Enter 開啟 · Ctrl-V 用 Vim · Ctrl-R 在 Files 定位 · Esc 取消"
common = ["--layout=reverse", "--height=100%", "--info=inline-right", "--expect=ctrl-r,ctrl-v"]
env = dict(os.environ)
env.pop("FZF_DEFAULT_COMMAND", None)
# Herdr's terminals on Windows carry NO_COLOR=1, which turns fzf (and rg's
# --color=always output) monochrome; this is an interactive color terminal.
env.pop("NO_COLOR", None)
if nt:
    # fzf runs reload／preview commands with $SHELL, which Herdr sets to Windows
    # PowerShell; the commands below are cmd.exe's, fzf's default without it.
    env.pop("SHELL", None)
if mode == "files":
    args = [fzf, "--walker=file,follow,hidden", "--walker-skip=" + skip, "--scheme=path",
            "--prompt=檔案> ", "--header=" + keys,
            "--preview=" + ("type {}" if nt else "head -n 300 {}"),
            "--preview-window=right,55%,border-left"] + common
else:
    if not rg:
        fail("找不到 rg：Windows 用 winget install BurntSushi.ripgrep.MSVC，macOS 用 brew install ripgrep")
    # Plain "rg": its folder is on PATH now, and cmd.exe (fzf's shell on Windows) mangles
    # a command line that starts with a quoted path. The skipped folders go in an ignore
    # file: fzf runs cmd.exe with delayed expansion, which eats the "!" of --glob=!dir.
    import tempfile
    ignore = os.path.join(tempfile.gettempdir(), "herdr-fzf-ignore-%d" % os.getpid())
    with open(ignore, "w", encoding="utf-8") as f:
        f.write("".join(name + "/\n" for name in skip.split(",")))
    search = 'rg --column --line-number --no-heading --color=always --smart-case --hidden --ignore-file "%s" -- {q}' % ignore
    search += " || exit /b 0" if nt else " || true"
    args = [fzf, "--disabled", "--ansi", "--delimiter=:", "--prompt=內文> ",
            "--header=輸入關鍵字（不分大小寫，含大寫時區分） · " + keys,
            "--bind=change:reload:" + search,
            "--preview=" + ('findstr /n "^" {1}' if nt else "cat -n {1}"),
            "--preview-window=right,55%,border-left,+{2}-/2"] + common
try:
    result = subprocess.run(args, stdout=subprocess.PIPE, env=env)
finally:
    if mode != "files":
        try:
            os.remove(ignore)
        except OSError:
            pass
lines = result.stdout.decode("utf-8", "replace").splitlines()
if len(lines) >= 2 and lines[1].strip():
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"key": lines[0], "line": lines[1]}, f)
`;

// A pick: {path (relative, "/"), line (number|null), key: "" | "ctrl-v" | "ctrl-r"}, or null.
export async function runFinder(mode, root, on, sleep) {
  const stamp = Date.now().toString(36);
  const out = on ? `/tmp/herdr-fzf-${stamp}.json` : `${appHome()}/data/herdr-fzf-${stamp}.json`;
  if (!on) await exec(pythonCommand(null), ["-I", "-c", "import os,sys; os.makedirs(sys.argv[1], exist_ok=True)", `${appHome()}/data`]);
  // A terminal gets the core's environment: name the interpreter exactly.
  const python = on ? ["/usr/bin/env", "python3"]
    : [(await exec(pythonCommand(null), ["-I", "-c", "import sys; print(sys.executable)"])).stdout.trim()];
  const launched = await hc(["run", "--bg", "--rm", "--no-parent", "--no-notify", ...(on ? ["--on", on] : []),
    "--cwd", root, "--label", "herdr.files-fzf=" + mode, "--", ...python, "-I", "-c", LAUNCHER, mode, out, SKIP]);
  if (launched.code !== 0) throw new Error(launched.stderr.trim() || "無法啟動 fzf");
  const address = JSON.parse(launched.stdout).address;
  for (let waited = 0; !terminals().some(t => t.address === address); waited += 25) {
    if (waited > 5000) throw new Error("Herdr 還沒接上 fzf 的 terminal");
    await sleep(25);
  }
  run("terminal.peek", { terminal: address });
  // Wait for fzf to end (Enter, Esc); the terminal removes itself then.
  while (terminals().some(t => t.address === address && t.state === "live")) await sleep(250);
  const text = await readTextFile(out, { on }).catch(() => null);
  if (!text) return null;
  await fileOp("delete", { paths: [out] }, on).catch(() => null);
  const { key, line } = JSON.parse(text);
  const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
  let path = plain, at = null;
  if (mode === "grep") {
    const m = plain.match(/^(.+?):(\d+):(\d+):/);
    if (!m) return null;
    path = m[1]; at = Number(m[2]);
  }
  return { key, line: at, path: path.replace(/\\/g, "/").replace(/^\.\//, "") };
}
