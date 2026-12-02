// Inspect mode: point at any part of the window (click, or drag a box), add a note,
// and save a marked screenshot plus a JSON record an agent can read:
// <herdr home>/inspect/latest.json (and latest.txt, also put on the clipboard).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, openOverlay, closeOverlay, layout, shared, settings, theme, focused, spaces, panes, appHome, exec, readTextFile, window, checking } from "herdr";
import * as fs from "fs/promises";
import { nodeRects, blockAt, blocksIn, describe } from "./geometry.js";

const RED = "#FF4D4F";
const MIN_DRAG = 6;

// Marks the selection on the screenshot and saves a close-up next to it (Windows).
const ANNOTATE = String.raw`
param($png, $crop, [int]$x, [int]$y, [int]$w, [int]$h)
Add-Type -AssemblyName System.Drawing
$img = [Drawing.Image]::FromFile($png)
$bmp = [Drawing.Bitmap]::new($img); $img.Dispose()
$g = [Drawing.Graphics]::FromImage($bmp)
$pen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(255, 255, 77, 79), 3)
$g.DrawRectangle($pen, $x, $y, [Math]::Max(1, $w), [Math]::Max(1, $h)); $g.Dispose()
$bmp.Save($png, [Drawing.Imaging.ImageFormat]::Png)
$m = 160
$cx = [Math]::Max(0, $x - $m); $cy = [Math]::Max(0, $y - $m)
$cw = [Math]::Min($bmp.Width - $cx, $w + 2 * $m); $ch = [Math]::Min($bmp.Height - $cy, $h + 2 * $m)
$bmp.Clone([Drawing.Rectangle]::new($cx, $cy, $cw, $ch), $bmp.PixelFormat).Save($crop, [Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;

const stamp = d => d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0")
  + "-" + [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join("");

export default class Inspector extends View {
  init(_props, cx) {
    const p = props() ?? {};
    // Opened by the key or palette as a small popup: hand over to a frameless full-window one.
    // Any other copy (a check, a reload of the folder) does nothing.
    if (!p.phase) {
      if (p.overlay && !checking()) {
        openOverlay({ mod: "inspector", kind: "popup", frame: "none", at: { x: 0, y: 0 }, width: 1, height: 1, props: { phase: "pick" } });
        closeOverlay(p.overlay);
      }
      return;
    }
    this.phase = "pick";
    this.origin = { x: 0, y: 0 };
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.note = InputState.new({ value: "" });
    this.note.on("submit", (_e, cx) => this.save(cx));
    this.loadState(cx);
  }

  // The dragged sizes live beside the layout; read them once.
  loadState(cx) {
    const name = shared("layout");
    if (!name) return;
    cx.spawn(async ctx => {
      try { this.state = JSON.parse(await readTextFile(`${appHome()}/layouts/.state/${name}.json`) ?? "null"); } catch { this.state = null; }
      ctx.notify();
    });
  }

  rects() {
    const z = settings().zoom ?? 1;
    return this.size ? nodeRects(layout(), this.state, this.size.width, this.size.height, z) : [];
  }

  // Pointer in window px, from an event on the full-window root.
  point(e) { return { x: e.position.x, y: e.position.y }; }

  pick(e, cx) {
    const { x, y } = this.point(e);
    if (this.drag) {
      const d = this.drag;
      this.selection = { x: Math.min(d.x, x), y: Math.min(d.y, y), width: Math.abs(x - d.x), height: Math.abs(y - d.y) };
    } else {
      this.hovered = blockAt(this.rects(), x, y);
    }
    cx.notify();
  }

  release(e, cx) {
    if (!this.drag) return;
    const { x, y } = this.point(e), d = this.drag;
    this.drag = null;
    const rects = this.rects();
    if (Math.abs(x - d.x) < MIN_DRAG && Math.abs(y - d.y) < MIN_DRAG) {
      const block = blockAt(rects, x, y);
      if (!block) return;
      this.point0 = { x, y };
      this.selection = { ...block.rect };
    } else {
      this.point0 = null;
    }
    this.block = blockAt(rects, this.selection.x + this.selection.width / 2, this.selection.y + this.selection.height / 2);
    this.touched = blocksIn(rects, this.selection);
    this.phase = "note";
    this.note.focus();
    cx.notify();
  }

  async save(cx) {
    if (this.phase !== "note") return;
    const note = this.note.value().trim();
    this.phase = "saving";
    cx.notify();
    cx.spawn(async ctx => {
      try {
        await ctx.sleep(250); // let a frame without the overlay reach the screen
        const dir = `${appHome()}/inspect`, id = stamp(new Date());
        await fs.mkdir(dir, { recursive: true });
        const png = `${dir}/${id}.png`, crop = `${dir}/${id}-crop.png`;
        const shot = await exec("herdr-app", ["shot", png]);
        if (shot.code !== 0) throw new Error(shot.stderr || "herdr-app shot failed");
        const s = this.selection;
        // Screenshots are physical px; scale from the window size we measured.
        const scale = await this.imageScale(png);
        let cropped = null;
        if (window()?.platform === "windows") {
          const r = await exec("powershell", ["-NoProfile", "-Command", `& { ${ANNOTATE} } '${png}' '${crop}' ${Math.round(s.x * scale)} ${Math.round(s.y * scale)} ${Math.round(s.width * scale)} ${Math.round(s.height * scale)}`]);
          if (r.code === 0) cropped = crop;
        }
        const f = focused(), space = spaces().find(sp => sp.active), tab = space?.tabs.find(t => t.active);
        const record = {
          id, time: new Date().toISOString(), note,
          screenshot: png, closeUp: cropped,
          layout: shared("layout"), window: this.size, zoom: settings().zoom ?? 1, imageScale: scale,
          selection: s, clicked: this.point0,
          block: this.block && { id: this.block.id, shows: describe(this.block), content: this.block.content, path: this.block.path, rect: this.block.rect },
          touches: this.touched.map(b => ({ id: b.id, shows: describe(b) })),
          space: space && { id: space.id, name: space.name, machine: space.machine ?? null },
          tab: tab && { id: tab.id, name: tab.name },
          panes: panes().filter(p => p.tab === tab?.id).map(p => ({ pane: p.pane, name: p.name, terminal: p.terminal, program: p.program?.name, cwd: p.cwd, focused: p.focused })),
          focused: f,
        };
        const text = [
          `Herdr 檢查點 ${id}`,
          `位置：${this.block ? describe(this.block) : "（不在任何區塊）"}${this.point0 ? "，點選" : "，框選"} x=${Math.round(s.x)} y=${Math.round(s.y)} ${Math.round(s.width)}×${Math.round(s.height)}`,
          note ? `想改：${note}` : null,
          `截圖：${cropped ?? png}`,
          `完整資料：${dir}/${id}.json`,
        ].filter(Boolean).join("\n");
        const json = JSON.stringify(record, null, 2);
        await fs.writeFile(`${dir}/${id}.json`, json);
        await fs.writeFile(`${dir}/latest.json`, json);
        await fs.writeFile(`${dir}/latest.txt`, text);
        await this.copy(`${dir}/latest.txt`);
      } catch (error) {
        console.log("inspector: " + error);
      } finally {
        closeOverlay(props().overlay);
      }
    });
  }

  async imageScale(png) {
    if (window()?.platform !== "windows" || !this.size?.width) return 1;
    const r = await exec("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Drawing; $i=[Drawing.Image]::FromFile('${png}'); $i.Width; $i.Dispose()`]);
    const width = Number(r.stdout.trim());
    return width > 0 ? width / this.size.width : 1;
  }

  async copy(file) {
    const platform = window()?.platform;
    if (platform === "windows") await exec("powershell", ["-NoProfile", "-Command", `Get-Content -Raw -Encoding UTF8 -LiteralPath '${file}' | Set-Clipboard`]);
    else if (platform === "macos") await exec("sh", ["-c", 'pbcopy < "$1"', "copy", file]);
    else await exec("sh", ["-c", '(wl-copy || xclip -selection clipboard) < "$1"', "copy", file]).catch(() => null);
  }

  box(r, color, fill, label, t) {
    const z = settings().zoom ?? 1;
    return div().absolute().left(r.x / z).top(r.y / z).w(Math.max(1, r.width / z)).h(Math.max(1, r.height / z))
      .border_2().border_color(color).bg(fill)
      .when(Boolean(label), el => el.child(div().absolute().left(0).top(-20).px(6).h(18).rounded(4).bg(color)
        .text_size(11).text_color("#FFFFFF").flex().items_center().child(label)));
  }

  render() {
    const p = props() ?? {};
    if (!p.phase) return div();
    const t = theme();
    let root = div().id("inspect").size_full().relative()
      .on_size_change((size, cx) => { this.size = size; cx.notify(); });
    if (this.phase === "saving") return root;
    root = root.track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.phase === "note") { this.phase = "pick"; this.selection = null; this.handle.focus(); cx.notify(); }
        else closeOverlay(p.overlay);
      });
    if (this.phase === "pick") {
      root = root.cursor_crosshair().bg("#00000018")
        .on_mouse_move((e, cx) => this.pick(e, cx))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); const { x, y } = this.point(e); this.drag = { x, y }; this.selection = { x, y, width: 0, height: 0 }; cx.notify(); })
        .on_mouse_up("left", (e, cx) => this.release(e, cx))
        .when(Boolean(this.hovered) && !this.drag, el => el.child(this.box(this.hovered.rect, t.accent, t.accent + "1A", describe(this.hovered), t)))
        .when(Boolean(this.drag && this.selection), el => el.child(this.box(this.selection, RED, RED + "22", null, t)));
    } else {
      root = root.bg("#00000030").child(this.box(this.selection, RED, RED + "18", this.block ? describe(this.block) : null, t));
    }
    // Hint bar, or the note box once something is picked.
    const panel = this.phase === "pick"
      ? h_flex().gap(10).px(14).h(36).rounded(18).bg(t.popover).border_1().border_color(t.input).items_center().text_size(12.5)
        .child(div().text_color(RED).font_semibold().child("檢查模式"))
        .child(div().text_color(t.muted).child("點一下選區塊，或拖曳框選 · Esc 離開"))
      : v_flex().w(460).gap(8).p(14).rounded(12).bg(t.popover).border_1().border_color(t.input)
        .child(div().text_size(12).text_color(t.muted).whitespace_normal().child("已選：" + (this.block ? describe(this.block) : "框選區域")))
        .child(Input.new(this.note).h(36).px(10).rounded(8).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
        .child(div().text_size(11.5).text_color(t.dim).child("輸入想修正的地方（可留空）· Enter 存檔並複製到剪貼簿 · Esc 重選"));
    return root.child(h_flex().absolute().left(0).top(this.phase === "pick" ? 54 : 120).w_full().justify_center().child(panel));
  }
}
