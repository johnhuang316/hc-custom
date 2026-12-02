// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, ScrollHandle } from "gpui-base";
import { PanelSearch } from "./panel-search.js";
import { listEnds } from "./list-ends.js";
import { materialIcon } from "./material-theme.js";
import { appHome, checking, spaces, panes, focused, exec, hc, pickFiles, pickFolder, readTextFile, watchFolder, theme, settings, window, nextCommand, openOverlay, run } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const parentOf = path => path.slice(0, Math.max(0,path.lastIndexOf("/")));
const leafOf = path => path.slice(path.lastIndexOf("/") + 1);
const DROP_BLUE = "#429DFF";

function fullPath(context, relative) {
  if (!relative) return context.cwd;
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(context.cwd);
  const sep = windows ? "\\" : "/";
  return context.cwd.replace(windows ? /[\\/]+$/ : /\/+$/, "") + sep + relative.split("/").join(sep);
}

function action(id, label, hint, fn, t) {
  return div().id(id).px(7).py(2).rounded(5).flex_none().cursor_pointer().text_color(t.muted)
    .hover(el => el.bg(t.raised).text_color(t.foreground)).tooltip(hint)
    .on_mouse_down("left", (_e,cx) => cx.stop_propagation())
    .on_click((_e,cx) => { cx.stop_propagation(); fn(cx); }).child(label);
}

async function sshTarget(machine) {
  if (!machine) return "";
  const reply = await hc(["machine","ls","--json"]);
  if (reply.code !== 0) throw new Error(reply.stderr || "無法取得機器清單");
  const item = JSON.parse(reply.stdout).machines.find(m => m.name === machine);
  if (!item?.target || item.via) throw new Error("檔案傳輸需要這台機器的 SSH 連線設定");
  return item.target;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.treeScroll = ScrollHandle.new();
    this.panelFocus = cx.focus_handle();
    this.navRows = [];
    this.search = new PanelSearch(this);
    this.dragTarget = null;
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    if (checking()) return;
    cx.spawn(async ctx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "navigate") {
          this.returnPane = focused()?.pane;
          openOverlay({mod:"pane-direction",kind:"dialog",width:280,props:{side:"right",source:"transfer-files"}});
        } else if (command === "return") {
          // Handle the return after the overlay's focus notification in this queue.
          const current = focused();
          const tabPanes = panes().filter(p => p.tab === current?.tab);
          const target = tabPanes.find(p => p.pane === this.returnPane)
            ?? tabPanes.find(p => p.focused) ?? tabPanes[0];
          if (target) run("pane.focus", {pane:target.pane});
          ctx.notify();
        } else if (command === "focus") {
          this.lastG = 0;
          this.panelFocus.focus();
          const index = this.navRows.findIndex(row => row.path === this.cursor);
          if (index >= 0) this.treeScroll.scroll_to_item(index);
          ctx.notify();
        }
      }
    });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const revision = (context.reads.get(path) ?? 0) + 1;
    context.reads.set(path, revision);
    const { on, cwd: root } = context;
    const folder = path ? `${root}/${path}` : root;
    const entries = await directory(folder, on);
    // The enumerator stops at 501. Check uploaded names outside that window
    // on disk so a refresh retains new files and still reflects deletions.
    const preferred = [...context.recent.keys()].reverse().filter(p => parentOf(p) === path).map(leafOf);
    if (entries.length > PER_FOLDER && preferred.length) {
      const listed = new Set(entries.map(e => e.name));
      const missing = preferred.filter(name => !listed.has(name));
      if (missing.length) {
        const probe = 'import json,os,sys; root=sys.argv[1]; print(json.dumps([n for n in sys.argv[2:] if os.path.isfile(os.path.join(root,n))]))';
        const win = /^[A-Za-z]:[\\/]|^\\\\/.test(folder);
        const result = await exec(win ? "python" : "python3", ["-I","-c",probe,folder,...missing], {on});
        if (result.code === 0) for (const name of JSON.parse(result.stdout)) entries.push({name,dir:false});
      }
    }
    if (!this.current(context) || context.reads.get(path) !== revision || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const limit = Math.max(0, Math.min(PER_FOLDER, TOTAL - used));
    if (entries.length > limit && preferred.length) {
      const rank = new Map(preferred.map((n,i) => [n,i]));
      entries.sort((a,b) => (rank.get(a.name) ?? preferred.length) - (rank.get(b.name) ?? preferred.length));
    }
    this.entries.set(path, entries.slice(0,limit).sort((a,b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0, reads: new Map(), recent: new Map() }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.dragTarget = null;
      this.cursor = null;
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${root}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.lastG = 0;
    this.search.editing = 0;
    this.search.message = "";
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  transfer(mode, relative, paths, cx) {
    const context = this.context;
    if (!context?.cwd) return;
    const destination = fullPath(context, relative);
    cx.spawn(async ctx => {
      let done = 0;
      const failures = [];
      try {
        const files = mode === "download" ? [destination] :
          paths ?? await pickFiles({prompt:"選取要上傳到 " + destination + " 的檔案", multiple:true});
        if (!files?.length) return;
        const folder = mode === "download" ? await pickFolder({prompt:"下載到這個資料夾"}) : destination;
        if (!folder) return;
        const target = await sshTarget(context.on);
        let saved, lastUploaded;
        for (const file of files) {
          const name = file.split(/[\\/]/).pop();
          context.transferStatus = (mode === "download" ? "下載" : "上傳") + "中 · " + name;
          ctx.notify();
          try {
            const result = await exec("python", ["-I", appHome()+"/mods/transfer-files/transfer.py", mode,
              target, file, folder], {timeout:600000});
            if (result.code !== 0) throw new Error(result.stderr.trim() || "檔案傳輸失敗");
            saved = JSON.parse(result.stdout).path;
            done++;
            if (mode === "upload" && this.context?.key === context.key) {
              const active = this.context;
              const leaf = /^[A-Za-z]:[\\/]|^\\\\/.test(saved) ? saved.split(/[\\/]/).pop() : leafOf(saved);
              const path = relative ? relative + "/" + leaf : leaf;
              for (let p = relative; p; p = parentOf(p)) this.folders.add(p);
              if (this.file) this.show(null);
              active.reads.set(relative, (active.reads.get(relative) ?? 0) + 1);
              active.recent.delete(path);
              active.recent.set(path, Date.now() + 4500);
              if (active.recent.size > 40) active.recent.delete(active.recent.keys().next().value);
              lastUploaded = active.reveal = path;
              // Publish the confirmed name immediately, even if Explorer still has focus.
              const entries = this.entries.get(relative) ?? [];
              if (!entries.some(entry => entry.name === leaf)) {
                this.entries.set(relative, [{name:leaf,dir:false}, ...entries]);
              }
              ctx.notify();
            }
          } catch (error) { failures.push(name + " · " + String(error)); }
        }
        if (failures.length) context.transferStatus = "成功 " + done + "，失敗 " + failures.length + " · " + failures.join("\n");
        else context.transferStatus = done === 1 ? "已儲存至 " + saved : "已上傳 " + done + " 個檔案至 " + destination;
        if (mode === "upload" && done && this.context?.key === context.key) {
          const active = this.context;
          active.transferStatus = context.transferStatus;
          await this.loadFolder(relative, active);
          if (this.current(active)) {
            active.reveal = lastUploaded;
            active.dirtyAt = Date.now();
            active.catchUp = true;
            ctx.timer.after(4600, tick => tick.notify());
          }
        }
      } catch (error) { context.transferStatus = String(error); }
      finally { ctx.notify(); }
    });
  }

  drop(files, relative, cx) {
    cx.stop_propagation();
    this.setDrag(null, cx);
    if (files?.length) this.transfer("upload", relative, files, cx);
  }

  setDrag(target, cx) {
    if (target === this.dragTarget) return;
    this.dragTarget = target;
    cx.notify();
  }

  panelMove(e, cx, parent) {
    const {x,y} = e.local_position, {width,height} = e.bounds;
    if (e.pressed_button !== "left" || x < 0 || y < 0 || x >= width || y >= height) {
      if (e.pressed_button !== "left") this.internalDrag = false;
      this.rowPoint = null;
      this.setDrag(null,cx);
    } else if (!this.internalDrag) {
      if (this.rowPoint?.x !== e.position.x || this.rowPoint?.y !== e.position.y) this.setDrag(parent,cx);
    }
  }

  selectRow(row) {
    this.cursor = row.path;
    this.treeScroll.scroll_to_item(this.navRows.indexOf(row));
  }

  navigate(e, cx) {
    if (!this.search.editing && (this.panelFocus.is_focused() || this.code) && listEnds(this, e, cx, last => {
      if (this.code) {
        const offset = last ? this.code.value().length : 0;
        this.code.set_selected_range({start:offset, end:offset});
      } else {
        const row = this.navRows[last ? this.navRows.length - 1 : 0];
        if (row) this.selectRow(row);
      }
    })) return;
    if (!this.file && this.search.key(e, cx)) return;
    if (e.modifiers.control || e.modifiers.alt || e.modifiers.platform || e.modifiers.shift) return;
    const key = e.key;
    if (this.file) {
      if (key !== "h") return;
      cx.stop_propagation();
      this.context.reveal = this.cursor = this.file;
      this.show(null);
      this.panelFocus.focus();
      cx.notify();
      return;
    }
    const rows = this.navRows, i = Math.max(0, rows.findIndex(row => row.path === this.cursor));
    const row = rows[i];
    if (!row || !["j","k","h","l","enter"].includes(key)) return;
    cx.stop_propagation();
    let next = i;
    if (key === "j" || key === "k") {
      next = Math.min(rows.length-1, Math.max(0,i + (key === "j" ? 1 : -1)));
    } else if (key === "h") {
      if (row.dir && this.folders.has(row.path)) this.toggle(row.path,cx);
      else {
        const parent = rows.findIndex(r => r.path === parentOf(row.path));
        if (parent >= 0) next = parent;
      }
    } else if (!row.dir) {
      this.show(row.path,cx);
    } else if (!this.folders.has(row.path)) {
      this.toggle(row.path,cx);
    } else if (rows[i+1] && parentOf(rows[i+1].path) === row.path) {
      next = i+1;
    }
    this.selectRow(rows[next]);
    cx.notify();
  }

  rows(prefix, depth, out, t, light) {
    if (out.length >= TOTAL || depth > 40) return out;
    const parent = prefix ? leafOf(prefix) : this.root?.split(/[\\/]/).filter(Boolean).pop() ?? "";
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      const destination = entry.dir ? path : prefix;
      const dragHere = entry.dir && this.dragTarget === path;
      const recent = this.context.recent.get(path) > Date.now();
      this.navRows.push({path,id:path,text:path,dir:entry.dir});
      this.cursor ??= path;
      if (this.context.reveal === path) { this.treeScroll.scroll_to_item(out.length); this.context.reveal = null; }
      out.push(h_flex().id(`file-${path}`).h(22).flex_none().pl(8 + depth * 8).pr(8).gap(4).items_center().rounded(3).cursor_pointer()
        .bg(dragHere ? DROP_BLUE + "58" : recent ? DROP_BLUE + "2C" : t.background)
        .hover(s => s.bg(dragHere ? DROP_BLUE + "58" : t.hover))
        .when(!dragHere && this.cursor === path && (this.panelFocus.is_focused() || this.search.editing),
          el => el.bg(t.selected).border_1().border_color(t.accent))
        .when(dragHere, el => el.border_1().border_color(DROP_BLUE).text_color(t.foreground))
        .on_mouse_move((e,cx) => {
          if (e.pressed_button === "left" && !this.internalDrag) { this.rowPoint = e.position; this.setDrag(destination,cx); }
        })
        .on_drop((e,cx) => this.drop(e.paths, entry.dir ? path : prefix, cx))
        .on_click((_e, cx) => {
          this.cursor = path;
          this.panelFocus.focus();
          entry.dir ? this.toggle(path, cx) : this.show(path, cx);
          cx.notify();
        })
        .child(entry.dir ? svg(`mods/transfer-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(materialIcon(parent, entry.name, entry.dir, open, light)).size(16).flex_none())
        .child(div().id("path-"+path).flex_1().min_w(0).truncate()
          .drag_paths([fullPath(this.context,path)], {on:this.on ?? null}).child(this.search.label(entry.name, t, path)))
        .child(entry.dir
          ? action("upload-"+path,"↑","上傳到 "+entry.name,cx=>this.transfer("upload",path,null,cx),t)
          : action("download-"+path,"↓","選擇 Windows 資料夾並下載",cx=>this.transfer("download",path,null,cx),t))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, light);
    }
    return out;
  }

  render(cx) {
    if (!checking()) {
      if (key() !== this.context?.key) this.refresh(cx);
      else this.refreshIfDue(cx);
    }
    const t = theme();
    const font = settings();
    const parent = this.file?.split("/").slice(0,-1).join("/") ?? "";
    const dragging = this.dragTarget !== null;
    this.navRows = [];
    const rows = this.file ? [] : this.rows("", 0, [], t, !font.dark);
    if (!this.file && !this.navRows.some(r => r.path === this.cursor)) this.cursor = this.navRows[0]?.path;
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(dragging ? DROP_BLUE : t.border).text_color(t.foreground).text_size(13)
      .when(dragging, el => el.border_dashed())
      .track_focus(this.panelFocus).focus(s => s.border_color(t.accent))
      .on_key_down((e,cx) => this.navigate(e,cx))
      .on_mouse_down("left", () => { this.internalDrag = true; })
      .on_window_mouse_move((e,cx) => this.panelMove(e,cx,parent))
      .on_window_mouse_up("left", (_e,cx) => { this.internalDrag = false; this.setDrag(null,cx); })
      .on_drop((e,cx) => this.drop(e.paths,parent,cx))
      .child(h_flex().id("files-head").h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(dragging, el => el.bg(DROP_BLUE + "38").border_color(DROP_BLUE))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(div().font_semibold().child(dragging ? "↑ 放開以上傳" : "Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(dragging ? t.foreground : t.dim)
          .child(dragging ? this.dragTarget || this.root : this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(!dragging && Boolean(this.root),el=>el.child(action("files-upload","上傳","選取 Windows 檔案",cx=>this.transfer("upload",parent,null,cx),t)))
        .when(!dragging && Boolean(this.file),el=>el.child(action("files-download","下載","選擇 Windows 資料夾並下載",cx=>this.transfer("download",this.file,null,cx),t))))
      .when(!this.file && Boolean(this.search.editing || this.search.message), el => el.child(this.search.bar(t)))
      .when(Boolean(this.context?.transferStatus),el=>el.child(div().id("transfer-status").px(10).py(5).text_size(11).text_color(t.muted)
        .tooltip(this.context.transferStatus).truncate().child(this.context.transferStatus)))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.treeScroll).p(6)
        .when(dragging, tree => tree.bg(DROP_BLUE + "14")).children(rows)
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
