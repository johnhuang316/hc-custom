// Notifications as cards: a color per status, the agent's latest reply (three lines
// at most), and a bar counting down 5 s. Hovering a card holds it; leaving starts the
// 5 s again. Chosen by the layout's root "toast": "toast-card".
//
// Herdr closes a toast when its own timeout ends, whatever the mod wants. So the toast
// Herdr opens posts the same notification once more with a timeout long enough never to
// matter, closes itself, and that second copy closes itself on the countdown.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, hc, notify, props, readTextFile, run, setShared, shared, terminals, theme } from "herdr";
import { pythonCommand } from "./platform.js";

const SHOW = 5000;
const HOLD = 3600000; // the second copy's Herdr timeout; the countdown closes it first
const REPOSTS = "toast-card.reposts";
const LINES = 3, TEXT = 11; // Herdr's toast is 70 px tall: a title row and three lines
const ENTER = 280, LEAVE = 180, SLIDE = 28;

// Each status its own color (theme names) and word.
const TONES = {
  done: { color: "done", glyph: "✓", word: "完成" },
  blocked: { color: "blocked", glyph: "!", word: "需要你" },
  working: { color: "working", glyph: "•", word: "進行中" },
  idle: { color: "muted", glyph: "–", word: "閒置" },
  success: { color: "done", glyph: "✓", word: "成功" },
  error: { color: "blocked", glyph: "✕", word: "錯誤" },
  warning: { color: "working", glyph: "!", word: "注意" },
  info: { color: "accent", glyph: "i", word: "通知" },
};

const machineOf = address => address.includes("/") ? address.slice(0, address.indexOf("/")) : "";
const keyOf = p => JSON.stringify([p.title ?? "", p.body ?? "", p.level ?? "", p.action ?? null]);

// "#rgb" / "#rrggbb" / "#rrggbbaa" with a new alpha; null for anything else.
function tint(color, alpha) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color ?? "");
  if (!m) return null;
  const rgb = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
  return "#" + rgb + alpha;
}

// Markdown and line breaks flattened into one run of text.
function flatten(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// The text split into at most `count` lines where each runs out of room. The last line
// truncates natively (…), so only the breaks before it are estimated (CJK about 1 em,
// Latin about 0.6 em in the monospaced UI font).
function wrapLines(text, width, size, count) {
  const lines = [];
  let chars = Array.from(text);
  while (chars.length && lines.length < count - 1) {
    let used = 0, i = 0;
    for (; i < chars.length; i++) {
      const w = chars[i].codePointAt(0) > 0x2e7f ? size : size * 0.62;
      if (used + w > width) break;
      used += w;
    }
    if (i >= chars.length) break;
    const space = chars.lastIndexOf(" ", i);
    if (space > 0 && space > i - 14) i = space;
    lines.push(chars.slice(0, i).join("").trimEnd());
    chars = Array.from(chars.slice(i).join("").trimStart());
  }
  if (chars.length) lines.push(chars.join(""));
  return lines;
}

let helperSource;
async function lastMessage(address) {
  const term = terminals().find(t => t.address === address);
  if (!term) return null;
  const kind = String(term.status?.app ?? term.report?.app ?? term.program?.key ?? "").toLowerCase();
  const app = kind.includes("claude") ? "claude" : kind.includes("codex") ? "codex" : null;
  if (!app) return null;
  const argv = [...(term.foreground?.argv ?? []), ...(term.argv ?? [])];
  const inline = argv.join(" ").match(/(?:^|\s)(?:resume|--resume|--session-id|--conversation-id)[\s=]+([\w-]{8,150})(?=\s|$)/);
  const sid = term.labels?.session_id ?? inline?.[1] ?? null;
  let pids = [term.foreground?.pid, term.pid].filter(Number.isInteger);
  if (app === "claude" && pids.length < 2) {
    const reply = await hc(["get", address, "--json"]);
    if (reply.code === 0) {
      const full = JSON.parse(reply.stdout);
      pids = [full.foreground?.pid, full.pid].filter(Number.isInteger);
    }
  }
  helperSource ??= await readTextFile(appHome() + "/mods/toast-card/last_message.py");
  if (!helperSource) return null;
  const machine = machineOf(address);
  const result = await exec(pythonCommand(machine || null), ["-I", "-c", helperSource, JSON.stringify({ app, sid, pids })],
    { on: machine || null, timeout: 5000 });
  return result.code === 0 ? JSON.parse(result.stdout).text ?? null : null;
}

// Motion is worked out from the clock on every frame: Herdr's native transitions don't
// run inside a toast, and its loops keep a shared phase, so neither can start on cue.
// The ticker redraws only while something moves (sliding in or out, counting down).
const FRAME = 33;
const easeOut = x => 1 - Math.pow(1 - x, 3);

export default class ToastCard extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.p = p;
    this.width = 338;
    if (checking()) return;
    if (!this.claim(p)) {
      try {
        const { overlay, timeout, ...rest } = p;
        notify({ ...rest, timeout: HOLD });
        this.gone = true;
        closeOverlay(p.overlay);
        return;
      } catch { /* Show this copy, on Herdr's clock, rather than lose it. */ }
    }
    const terminal = p.action?.name === "agent.focus" ? p.action.args?.terminal : null;
    const status = terminal && agents().find(a => a.address === terminal)?.status;
    // Herdr's own: "<agent> finished" / "<agent> needs you". Else the agent's state, else the level.
    const said = /\bfinished\b/i.test(p.title ?? "") ? "done" : /\bneeds you\b/i.test(p.title ?? "") ? "blocked" : null;
    this.tone = TONES[said ?? status] ?? TONES[p.level] ?? TONES.info;
    this.born = this.countFrom = Date.now();
    this.ticker = cx.timer.every(FRAME, c => this.tick(c));
    if (terminal) {
      cx.spawn(async c => {
        try {
          const text = flatten(await lastMessage(terminal));
          if (text) { this.preview = text; c.notify(); }
        } catch { /* The body stays. */ }
      });
    }
  }

  // True for the copy this mod posted: it counts down. False for Herdr's original.
  claim(p) {
    if (p.timeout === HOLD) return true;
    const now = Date.now(), key = keyOf(p);
    const list = (shared(REPOSTS) ?? []).filter(r => now - r.at < 3000);
    const i = list.findIndex(r => r.key === key);
    if (i >= 0) list.splice(i, 1); else list.push({ key, at: now });
    setShared(REPOSTS, list);
    return i >= 0;
  }

  tick(cx) {
    const now = Date.now();
    if (this.leaveAt) {
      if (now - this.leaveAt >= LEAVE) {
        this.ticker?.cancel();
        closeOverlay(this.p.overlay);
        return;
      }
    } else if (!this.hovered && now - this.countFrom >= SHOW) {
      this.leaveAt = now;
    } else if (this.hovered && now - this.born >= ENTER) {
      return; // held and settled: nothing moves
    }
    cx.notify();
  }

  render() {
    if (this.gone) return div();
    const t = theme(), p = this.p, tone = this.tone ?? TONES[p.level] ?? TONES.info;
    const color = t[tone.color] ?? t.accent;
    const now = Date.now();
    // Slides in from the right while fading in; slides back out while fading out.
    const enter = this.born ? easeOut(Math.min(1, (now - this.born) / ENTER)) : 1;
    const leave = this.leaveAt ? Math.min(1, (now - this.leaveAt) / LEAVE) : 0;
    const offset = SLIDE * (1 - enter) + SLIDE * leave * leave;
    const opacity = Math.max(0, Math.min(enter, 1 - leave));
    // The countdown: full while held, else what is left of SHOW since the pointer left.
    const left = this.hovered || !this.countFrom ? 1 : Math.max(0, 1 - (now - this.countFrom) / SHOW);
    const text = this.preview ?? flatten(p.body);
    const lines = text ? wrapLines(text, (this.width - 30) * 0.97, TEXT, LINES) : [];
    return div()
      .id("toast-card")
      .size_full()
      .relative()
      .overflow_hidden()
      .bg(t.popover)
      .cursor_pointer()
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .on_hover((hovered, cx) => {
        if (this.leaveAt || this.gone) return;
        this.hovered = hovered;
        if (!hovered) this.countFrom = Date.now();
        cx.notify();
      })
      .on_click(() => {
        this.ticker?.cancel();
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(div().absolute().left(0).top(0).size_full().bg(tint(color, this.hovered ? "24" : "16") ?? t.popover))
      .child(h_flex().relative().size_full()
        .child(div().w(3).h_full().flex_none().bg(color))
        .child(v_flex().flex_1().min_w(0).h_full()
          .child(
            v_flex()
              .relative()
              .flex_1()
              .min_h(0)
              .pl(11).pr(12).pt(5).pb(3)
              .gap(1)
              .left(offset)
              .opacity(opacity)
              .child(
                h_flex().gap(7).items_center().h(16).flex_none()
                  .child(h_flex().size(15).flex_none().rounded(8).bg(color).text_size(10).font_semibold()
                    .text_color(t.popover).items_center().justify_center().child(tone.glyph))
                  .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(p.title ?? ""))
                  .child(div().flex_none().text_size(11).text_color(this.hovered ? t.muted : color)
                    .child(this.hovered ? "暫停" : tone.word)),
              )
              .children(lines.map((line, i) => div().id("line-" + i).w_full().truncate().text_size(TEXT).line_height(1.2)
                .text_color(t.muted).child(line))),
          )
          .child(div().w_full().h(3).flex_none().bg(tint(color, "33") ?? t.border)
            .child(div().h_full().bg(color).w(Math.max(0, this.width - 3) * left)))));
  }
}
