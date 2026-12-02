import { div } from "gpui-kit";
import { h_flex, Input, InputState } from "gpui-base";

// Each sidebar keeps its own search history. Rows can reorder during a search.
export class PanelSearch {
  constructor(panel) {
    this.panel = panel;
    this.last = "";
    this.direction = 1;
    this.input = InputState.new({placeholder: "搜尋"});
    this.input.on("change", (_, cx) => {
      if (!this.editing) return;
      this.preview(this.input.value());
      cx.notify();
    });
    this.input.on("submit", (_, cx) => {
      if (!this.editing) return;
      this.last = this.input.value() || this.last;
      this.direction = this.editing;
      this.preview(this.last);
      this.editing = 0;
      this.panel.panelFocus.focus();
      cx.notify();
    });
    this.input.on("blur", (_, cx) => {
      if (!this.editing) return;
      this.editing = 0;
      this.pattern = this.previousPattern;
      this.message = "";
      cx.notify();
    });
  }

  highlight(query) {
    // Capture the literal match so split() keeps its original case and spelling.
    this.pattern = query ? new RegExp("(" + query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + ")", "iu") : null;
  }

  label(name, t, path = name) {
    const hit = this.pattern?.exec(path);
    if (!hit) return name;
    // Reveal the relative path when a Files match starts in a parent folder.
    const visible = hit.index < path.length - name.length ? path : name;
    const parts = visible.split(this.pattern);
    const rgb = parseInt(t.background.slice(1, 7), 16);
    const light = 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) > 150;
    const red = light ? "#BC252D" : "#FF777D";
    return h_flex().min_w(0).overflow_hidden().items_center()
      .children(parts.flatMap((part, i) => part ? [
        div().flex_none().whitespace_nowrap().when(i % 2 === 1, el => el.text_color(red)).child(part)
      ] : []));
  }

  move(query, direction, origin) {
    const rows = this.panel.navRows;
    let index = rows.findIndex(row => row.id === origin);
    if (index < 0 && direction < 0) index = 0;
    for (let i = 0; i < rows.length; i++) {
      index = (index + direction + rows.length) % rows.length;
      if (this.pattern.test(rows[index].text)) {
        this.panel.selectRow(rows[index]);
        this.message = "";
        return true;
      }
    }
    this.message = "找不到「" + query + "」";
    return false;
  }

  preview(query) {
    this.highlight(query);
    if (query && this.move(query, this.editing, this.origin)) return;
    if (!query) this.message = "";
    const original = this.panel.navRows.find(row => row.id === this.origin);
    if (original) this.panel.selectRow(original);
  }

  key(e, cx) {
    if (this.editing) {
      if (e.key === "escape") {
        cx.stop_propagation();
        this.preview("");
        this.pattern = this.previousPattern;
        this.editing = 0;
        this.panel.panelFocus.focus();
        cx.notify();
      }
      return true;
    }
    const {control, alt, platform, shift} = e.modifiers;
    if (control || alt || platform || !this.panel.panelFocus.is_focused()) return false;
    const char = e.key_char || e.key;
    if (char === "/" || char === "?" || e.key === "/") {
      cx.stop_propagation();
      this.input.set_value("");
      this.previousPattern = this.pattern;
      this.pattern = null;
      this.origin = this.panel.cursor;
      this.editing = char === "?" || shift ? -1 : 1;
      this.message = "";
      cx.notify();
      this.input.focus();
      return true;
    }
    if ((char === "n" || char === "N") && this.last) {
      cx.stop_propagation();
      this.highlight(this.last);
      this.move(this.last, (shift || char === "N" ? -1 : 1) * this.direction, this.panel.cursor);
      cx.notify();
      return true;
    }
    if (e.key === "escape" && this.pattern) {
      this.pattern = null;
      this.message = "";
      cx.stop_propagation();
      cx.notify();
      return true;
    }
    if (this.message) { this.message = ""; cx.notify(); }
    return false;
  }

  bar(t) {
    return h_flex().h(28).px(7).gap(5).items_center().flex_none()
      .when(Boolean(this.editing), el => el
        .child(div().text_color(t.accent).child(this.editing > 0 ? "/" : "?"))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_color(t.foreground)))
      .when(Boolean(this.message), el => el.child(div().truncate().text_size(11).text_color(t.muted)
        .child(this.editing ? "找不到" : this.message)));
  }
}
