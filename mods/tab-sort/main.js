import { View, div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { closeOverlay, focused, machines, panes, props, run, spaces, terminals, theme } from "herdr";
import { displayName, initNameEditor, nameActions } from "./names.js";

export default class TabSort extends View {
  init(_props, cx) {
    if (props()?.action === "rename") return initNameEditor(this, cx);
    if (props()?.action === "menu") return;
    const space = spaces().find(s => s.active);
    this.space = space?.id;
    this.selected = focused()?.pane === null ? focused()?.terminal : space?.tabs.find(t => t.active)?.id;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  rename(tab, term, cx) {
    this.editor = term ? {address:term.address} : {tab};
    initNameEditor(this,cx);
    cx.notify();
  }

  move(tab, position, tabs) {
    const index = Math.max(0, Math.min(position, tabs.length-1));
    if (!tab || tab.id === tabs[index]?.id) return;
    this.selected = tab.id;
    run("tab.move", {id:tab.id, index:index+1});
    this.scroll.scroll_to_item(index);
  }

  render() {
    if (this.editor || props()?.action) return nameActions(this);
    const t = theme(), space = spaces().find(s => s.id === this.space);
    const tabs = space?.tabs ?? [];
    const info = panes(), inventory = terminals(), byAddress = new Map(inventory.map(term => [term.address, term]));
    const rows = tabs.map(tab => {
      const candidates = info.filter(p => p.tab === tab.id && p.terminal);
      const lead = candidates.find(p => p.focused && p.program?.agent) ?? candidates.find(p => p.program?.agent)
        ?? candidates.find(p => p.focused) ?? candidates[0];
      return {id:tab.id, tab, term:byAddress.get(lead?.terminal)};
    });
    const shown = new Set(rows.map(row => row.term?.address));
    const paneByAddress = new Map(info.map(p => [p.terminal,p]));
    const tempMachines = new Set(machines().filter(m => m.temporary).map(m => m.name));
    for (const term of inventory) {
      if (term.state !== "live" || shown.has(term.address) || !(term.program?.agent || term.report?.app)) continue;
      const pane = paneByAddress.get(term.address);
      if (pane && !tabs.some(tab => tab.id === pane.tab)) continue;
      if (term.address.includes("/") && tempMachines.has(term.address.split("/")[0])) continue;
      rows.push({id:term.address, term, pane});
    }
    const index = rows.findIndex(row => row.id === this.selected || row.term?.address === this.selected);
    const i = index >= 0 ? index : Math.max(0,tabs.findIndex(tab => tab.active));
    const current = rows[i], tab = current?.tab;
    const name = row => row.term ? displayName({...row.term,paneName:paneByAddress.get(row.term.address)?.name}) : row.tab.name;
    const copy = cx => { cx.write_to_clipboard(name(current)); this.copied = current.id; cx.notify(); };
    const go = () => {
      if (!current) return;
      closeOverlay(props().overlay);
      if (tab) run("tab.select",{id:tab.id});
      else if (current.pane) run("pane.focus",{pane:current.pane.pane});
      else {
        const address = current.term.address, machine = address.includes("/") ? address.split("/")[0] : null;
        const homes = spaces().filter(s => (s.machine ?? null) === machine);
        const parentTab = paneByAddress.get(current.term.parent)?.tab;
        const home = homes.find(s => s.active) ?? homes.find(s => s.tabs.some(tab => tab.id === parentTab)) ?? homes[0];
        if (!home) return run("terminal.show",{terminal:address});
        if (!home.active) run("space.select",{id:home.id});
        run("terminal.keep",{terminal:address,place:"tab"});
      }
    };
    const button = (id, label, fn) => div().id(id).px(9).py(5).rounded(5).bg(t.raised).cursor_pointer()
      .hover(s => s.bg(t.hover)).on_click(fn).child(label);
    return v_flex().id("tab-sort").track_focus(this.handle).w_full().min_h(0).p(16).gap(8)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e,cx) => {
        const k = e.key.toLowerCase(), shift = e.modifiers.shift || e.key !== k;
        if (k === "escape" || k === "q") closeOverlay(props().overlay);
        else if (!current) return;
        else if (tab && (k === "space" || k === " ")) this.picked = !this.picked;
        else if (k === "j" || k === "k" || k === "up" || k === "down") {
          const next = Math.max(0, Math.min(i + (k === "down" || k === "j" ? 1 : -1), rows.length-1));
          if (tab && (shift || this.picked)) this.move(tab, next, tabs);
          else { this.selected = rows[next].id; this.scroll.scroll_to_item(next); }
        } else if (tab && k === "g") this.move(tab, shift ? tabs.length-1 : 0, tabs);
        else if (k === "e" || k === "enter") this.rename(tab,current.term,cx);
        else if (k === "c") copy(cx);
        else if (k === "o") go();
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(div().text_size(16).font_semibold().child("Tab Sort"))
      .child(div().text_color(t.muted).child(space?.name ?? "沒有工作區"))
      .child(v_flex().id("tab-list").h(Math.min(320, Math.max(40, rows.length*34))).min_h(0)
        .overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows.map((item,n) => {
          return h_flex().id("row-"+item.id).h(34).flex_none().px(8).gap(9).items_center().rounded(5)
            .border_1().border_color(i === n ? t.accent : t.popover)
            .bg(i === n ? t.selected : t.popover).when(i !== n, el => el.hover(s => s.bg(t.hover)))
            .on_mouse_down("left",(e,cx) => {
              this.drag = item.tab?.id; this.selected = item.id; this.picked = false; this.copied = null; this.handle.focus(); cx.notify();
              if (e.click_count === 2) this.rename(item.tab,item.term,cx);
            })
            .on_mouse_up("left",(_e,cx) => {
              if (this.drag && item.tab) this.move(tabs.find(x => x.id === this.drag), n, tabs);
              this.drag = null; cx.notify();
            })
            .child(div().w(28).text_color(t.dim).child(item.tab ? String(n+1) : "›"))
            .child(div().flex_1().truncate().child(name(item)))
            .when(!item.tab, el => el.child(div().text_color(t.dim).child(item.term.address)))
            .when(i === n && this.picked, el => el.child("移動中"))
            .when(item.tab?.active, el => el.child(div().text_color(t.muted).child("目前")));
        })))
      .when(Boolean(current), el => el.child(h_flex().gap(5)
        .when(Boolean(tab), bar => bar.child(button("up","上移",() => this.move(tab,i-1,tabs)))
          .child(button("down","下移",() => this.move(tab,i+1,tabs))))
        .child(button("rename","改名",(_e,cx) => this.rename(tab,current.term,cx)))
        .child(button("copy",this.copied === current.id ? "已複製" : "複製名稱",(_e,cx) => copy(cx)))
        .child(button("go","前往",go))))
      .child(div().text_size(11).text_color(t.muted).child("j/k 選列 · Shift+j/k 排序分頁 · Enter 改名 · C 複製名稱 · O 前往"));
  }
}
