import { div } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, hc, openOverlay, panes, props, run, terminals, theme } from "herdr";

const aliasKey = "herdr.display-name";
const originalName = term => term.labels?.["herdr.agent-name"] || term.paneName || term.name || term.address;
export const displayName = term => term.labels?.[aliasKey] || originalName(term);

export function editName(address) {
  openOverlay({mod:"tab-sort", kind:"dialog", width:440, props:{action:"rename", address}});
}

function target(address) {
  const term = terminals().find(term => term.address === address && term.state === "live");
  return term && {...term, paneName:panes().find(p => p.terminal === term.address)?.name};
}

export function initNameEditor(view, cx) {
  const {address,tab} = view.editor ?? props();
  const term = address && target(address);
  view.handle ??= cx.focus_handle();
  view.input = InputState.new({value:term ? displayName(term) : tab?.named ? tab.name : ""});
  view.input.set_selected_range({start:0, end:view.input.value().length});
  view.input.on("submit", (_e, ctx) => save(view, ctx));
  view.input.focus();
}

function finish(view, cx) {
  if (!view.editor) return closeOverlay(props().overlay);
  view.input.blur();
  view.input.release();
  view.input = null;
  view.editor = null;
  view.error = null;
  view.saving = false;
  view.handle.focus();
  cx.notify();
}

function save(view, cx) {
  const {address,tab} = view.editor ?? props();
  const value = view.input.value().trim();
  if (tab) {
    run("tab.rename",{id:tab.id, name:value});
    return finish(view,cx);
  }
  const term = target(address);
  if (!term || view.saving) return;
  const alias = value === originalName(term) ? "" : value;
  if (alias === (term.labels?.[aliasKey] || "")) return finish(view,cx);
  const input = view.input;
  view.saving = true;
  cx.notify();
  cx.spawn(async ctx => {
    try {
      const result = await hc(["label", term.address, aliasKey + "=" + alias, "--json"]);
      if (result.code !== 0) throw new Error(result.stderr.trim() || "無法儲存名稱");
      if (view.input === input) finish(view,ctx);
    } catch (error) {
      if (view.input !== input) return;
      view.error = String(error);
      view.saving = false;
      ctx.notify();
    }
  });
}

export function nameActions(view) {
  const t = theme(), p = view.editor ?? props(), term = p.address && target(p.address);
  const close = (_e,cx) => finish(view,cx);
  const box = v_flex().w_full().min_h(0).p(10).gap(5).bg(t.popover).text_color(t.foreground).text_size(13);
  const button = (id, text, click) => div().id(id).px(9).py(6).rounded(5).bg(t.raised)
    .cursor_pointer().hover(s => s.bg(t.hover)).on_click(click).child(text);
  if (!term && !p.tab) return box.child("這個 terminal 已離線或結束。").child(button("close","關閉",close));
  if (p.action === "menu") {
    const copy = value => (_e,cx) => { cx.write_to_clipboard(value); close(); };
    return box.child(button("copy","複製 Agent 名稱",copy(displayName(term))))
      .when(Boolean(term.name) && displayName(term) !== term.name, el =>
        el.child(button("core-name","複製 Herdr 名稱",copy(term.name))))
      .when(term.address !== displayName(term), el =>
        el.child(button("address","複製 terminal 位址",copy(term.address))))
      .child(button("rename","修改顯示名稱…",() => { close(); editName(term.address); }));
  }
  return box.p(16).gap(10).id("name-editor").track_focus(view.handle)
    .on_key_down((e,cx) => { if (e.key === "escape") { cx.stop_propagation(); finish(view,cx); } })
    .child(div().font_semibold().text_size(16).child(p.tab ? "重新命名分頁" : "修改顯示名稱"))
    .when(Boolean(term), el => el.child(div().text_color(t.muted).child("Herdr · " + (term.name || term.address))))
    .child(Input.new(view.input).h(36).px(8).rounded(5).border_1().border_color(t.input).bg(t.background))
    .when(Boolean(term), el => el.child(div().text_color(t.dim).child("清空可還原為 " + originalName(term))))
    .when(Boolean(view.error), el => el.child(div().text_color(t.blocked).child(view.error)))
    .child(h_flex().justify_end().gap(6).child(button("cancel","取消",close))
      .child(button("save",view.saving ? "儲存中…" : "儲存",(_e,cx) => save(view,cx))));
}
