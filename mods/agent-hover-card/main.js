// Agent details card shown beside a hovered row in manager-view.
// manager-view opens it with props {address, name, previousName, title, program, state, info}
// and refreshes model/effort through shared("agent-hover-card.info").
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, terminals, agents, theme, setShared, shared } from "herdr";

const WIDTH = 340;
const STATUS = {blocked:"Pending", working:"Working", idle:"Idle", done:"Done", error:"Error"};
const DARK_STATUS = {blocked:"#FFBF69", working:"#86BFFF", done:"#7FD8A4", idle:"#C1ADEB", error:"#FF9797"};
const LIGHT_STATUS = {blocked:"#815000", working:"#14599A", done:"#17663C", idle:"#674891", error:"#A42F3C"};

function statusColor(t, state) {
  const hex = String(t.chrome ?? "").replace("#", "");
  const channel = i => parseInt(hex.slice(i, i + 2), 16) || 0;
  const light = channel(0) * .299 + channel(2) * .587 + channel(4) * .114 > 150;
  return (light ? LIGHT_STATUS : DARK_STATUS)[state] ?? t.muted;
}

const text = v => typeof v === "string" && v.trim() ? v.trim() : null;

function label(t, s) {
  return div().text_size(10).font_medium().text_color(t.dim).child(s);
}

// A label on the left, wrapping value on the right.
function row(t, name, value, opts = {}) {
  return h_flex().w_full().min_w(0).gap(10).items_start()
    .child(div().w(64).flex_none().pt(1).text_size(10.5).text_color(t.dim).child(name))
    .child(div().flex_1().min_w(0).whitespace_normal().line_height("16px")
      .text_size(opts.mono ? 11 : 12).text_color(opts.color ?? t.foreground)
      .when(Boolean(opts.mono), el => el.font_family("FiraCode Nerd Font Mono"))
      .child(value));
}

// Model / Effort tiles.
function tile(t, name, value) {
  const v = text(value);
  return v_flex().flex_1().min_w(0).gap(3).px(9).py(7).rounded(7).bg(t.raised)
    .child(label(t, name))
    .child(div().min_w(0).whitespace_normal().line_height("16px").text_size(12).font_medium()
      .text_color(v && v !== "未回報" ? t.foreground : t.dim).child(v ?? "未回報"));
}

export default class AgentHoverCard extends View {
  init() {
    const p = props() ?? {};
    this.address = p.address;
    this.overlay = p.overlay;
    if (this.overlay) setShared("agent-hover-card.open", this.overlay);
  }

  close() {
    if (shared("agent-hover-card.inside") === this.address) setShared("agent-hover-card.inside", null);
    if (this.overlay && shared("agent-hover-card.open") === this.overlay) setShared("agent-hover-card.open", null);
  }

  render() {
    const p = props() ?? {};
    const t = theme();
    const address = String(p.address ?? "");
    const term = terminals().find(item => item.address === address) ?? {};
    const live = agents().find(a => a.address === address);
    const state = live?.status ?? p.state ?? "idle";
    const color = statusColor(t, state);
    const fresh = shared("agent-hover-card.info");
    const info = (fresh?.address === address ? fresh.info : null) ?? p.info ?? {};
    const name = String(p.name || term.name || address || "Agent");
    const program = String(term.program?.name || p.program || "Agent");
    const title = text(p.title);
    const cwd = text(term.cwd) ?? text(term.foreground?.cwd);
    const machine = address.includes("/") ? address.split("/")[0] : "本機";
    const herdrName = text(term.name);
    // Space · session label, minus what the header or Herdr row already says.
    const shown = new Set([name, herdrName, title].filter(Boolean));
    const context = String(p.previousName ?? "").split(" · ").map(s => s.trim()).filter(s => s && !shown.has(s)).join(" · ") || null;

    return v_flex().id("agent-hover-card").w(WIDTH).min_w(0)
      .bg(t.popover).border_1().border_color(t.input).rounded(10).shadow_lg()
      .text_color(t.foreground).overflow_hidden()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_hover((on, cx) => {
        setShared("agent-hover-card.inside", on ? this.address : null);
        if (!on && this.overlay) closeOverlay(this.overlay);
        cx.notify();
      })
      // Status stripe
      .child(div().w_full().h(3).bg(color))
      // Header: name, program, status pill
      .child(v_flex().px(14).pt(11).pb(10).gap(4)
        .child(h_flex().w_full().min_w(0).gap(8).items_start()
          .child(div().flex_1().min_w(0).whitespace_normal().line_height("19px")
            .text_size(14).font_semibold().text_color(color).child(name))
          .child(h_flex().flex_none().gap(5).items_center().px(7).h(20).rounded(10)
            .bg(color + "22").text_color(color).text_size(10.5).font_semibold()
            .child(div().size(6).rounded(3).bg(color))
            .child(STATUS[state] ?? "Unknown")))
        .child(div().text_size(11).text_color(t.muted).child(`${program} · ${machine}`))
        .when(Boolean(title), el => el.child(div().pt(2).min_w(0).whitespace_normal()
          .line_height("17px").text_size(12).text_color(t.foreground).child(title))))
      .child(div().w_full().h(1).bg(t.border))
      // Model / effort
      .child(v_flex().px(14).pt(10).pb(4).gap(6)
        .child(h_flex().w_full().gap(8)
          .child(tile(t, "MODEL", info.model))
          .child(tile(t, "EFFORT", info.effort)))
        .when(Boolean(info.lastTurn), el => el.child(div().text_size(10.5).text_color(t.dim)
          .child("來源：最近一輪"))))
      // Details
      .child(v_flex().px(14).pt(6).pb(12).gap(6)
        .when(Boolean(context), el => el.child(row(t, "Session", context, {color: t.muted})))
        .when(Boolean(herdrName) && herdrName !== name, el => el.child(row(t, "Herdr", herdrName, {color: t.muted})))
        .when(Boolean(cwd), el => el.child(row(t, "Folder", cwd, {mono: true, color: t.muted})))
        .child(row(t, "Address", address, {mono: true, color: t.dim})));
  }
}
