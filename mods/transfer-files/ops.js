// File operations for the Files panel: run on the space's machine with Python,
// so a local Windows folder and a remote Unix one behave the same.
import { exec, window } from "herdr";

const SCRIPT = String.raw`
import json, os, shutil, sys

# Windows consoles default to a legacy code page; Herdr reads UTF-8.
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)

def leaf(path):
    return os.path.basename(os.path.normpath(path))

def same(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))

def inside(child, parent):
    c, p = os.path.normcase(os.path.realpath(child)), os.path.normcase(os.path.realpath(parent))
    return c == p or c.startswith(p.rstrip(os.sep) + os.sep)

def copy_name(folder, name):
    base, ext = (name, "") if os.path.isdir(os.path.join(folder, name)) else os.path.splitext(name)
    candidate, n = name, 1
    while os.path.lexists(os.path.join(folder, candidate)):
        candidate = base + (" copy" if n == 1 else " copy %d" % n) + ext
        n += 1
    return os.path.join(folder, candidate)

def is_dir(path):
    return os.path.isdir(path) and not os.path.islink(path)

op, args = sys.argv[1], json.loads(sys.argv[2])
out = []
try:
    if op == "create":
        path = args["path"]
        if os.path.lexists(path):
            fail("已經有同名的項目：" + leaf(path))
        if args.get("dir"):
            os.makedirs(path)
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "x").close()
        out.append(path)
    elif op == "rename":
        src, dst = args["src"], args["dst"]
        if os.path.lexists(dst) and not same(src, dst):
            fail("已經有同名的項目：" + leaf(dst))
        os.rename(src, dst)
        out.append(dst)
    elif op in ("copy", "move"):
        folder = args["dst"]
        if not os.path.isdir(folder):
            fail("目的地不是資料夾：" + folder)
        for src in args["srcs"]:
            if not os.path.lexists(src):
                fail("找不到：" + src)
            if is_dir(src) and inside(folder, src):
                fail("不能把資料夾放進它自己裡面：" + leaf(src))
            if op == "move":
                if same(os.path.dirname(os.path.normpath(src)), folder):
                    out.append(src)
                    continue
                target = os.path.join(folder, leaf(src))
                if os.path.lexists(target):
                    fail("目的地已經有同名的項目：" + leaf(src))
                shutil.move(src, target)
            else:
                target = copy_name(folder, leaf(src))
                if is_dir(src):
                    shutil.copytree(src, target, symlinks=True)
                else:
                    shutil.copy2(src, target, follow_symlinks=False)
            out.append(target)
    elif op == "delete":
        for path in args["paths"]:
            if is_dir(path):
                shutil.rmtree(path)
            elif os.path.lexists(path):
                os.remove(path)
            out.append(path)
    else:
        fail("unknown operation " + op)
except OSError as error:
    fail(error.strerror and "%s：%s" % (error.strerror, error.filename or "") or str(error))
print(json.dumps({"paths": out}))
`;

// Runs one operation; resolves with the resulting absolute paths.
export async function fileOp(op, args, on) {
  const python = on || window()?.platform !== "windows" ? "python3" : "python";
  // ASCII-only JSON, so non-Latin file names survive any argv code page.
  const json = JSON.stringify(args).replace(/[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const result = await exec(python, ["-I", "-c", SCRIPT, op, json], { on, timeout: 600000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "檔案操作失敗");
  return JSON.parse(result.stdout).paths;
}

// A name typed for a new item: may hold "/" for subfolders, a trailing "/" makes a folder.
export function checkNewName(name) {
  const parts = name.replace(/\\/g, "/").split("/");
  const dir = parts[parts.length - 1] === "";
  const clean = parts.filter(Boolean);
  if (!clean.length) return { error: "請輸入名稱" };
  if (clean.some(p => p === "." || p === "..")) return { error: "名稱不能是 . 或 .." };
  return { relative: clean.join("/"), dir };
}

export function checkRename(name) {
  const n = name.trim();
  if (!n) return { error: "請輸入名稱" };
  if (n === "." || n === "..") return { error: "名稱不能是 . 或 .." };
  if (/[\\/]/.test(n)) return { error: "名稱不能包含 / 或 \\" };
  return { name: n };
}
