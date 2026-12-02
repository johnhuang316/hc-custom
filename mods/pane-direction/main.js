import { View, div } from "gpui-kit";
import { checking, closeOverlay, nextCommand, props, run, shared, theme } from "herdr";

const moves = { left: "left", h: "left", j: "down", k: "up", l: "right" };
const splits = { s: "down", v: "right" };

export default class PaneDirection extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (!checking()) cx.spawn(async () => {
      const action = await nextCommand();
      if (action === "vertical") this.finish("pane.split", "right");
      else if (Object.values(moves).includes(action)) this.finish("pane.go", action);
    });
  }

  finish(command, direction) {
    if (this.finished) return;
    this.finished = true;
    const {overlay, side, source} = props();
    closeOverlay(overlay);
    if (command === "pane.go" && shared("layout") === "manager-workspace") {
      if (source === "manager-view" && direction === "up") return run("manager-view.go-to-spaces");
      if (source === "navigable-spaces" && direction === "down") return run("navigable-spaces.go-to-agents");
      if (direction === "left" || direction === "right") {
        if (!side) return run("herdr-name-tabs.go-" + direction);
        if (side !== direction && source) return run(source + ".return");
        if (side === direction) return;
      }
    }
    if (command) run(command, {direction});
  }

  render() {
    const t = theme();
    return div().id("pane-direction").track_focus(this.handle).p(12)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        const key = e.key.toLowerCase();
        if (["control", "ctrl", "shift", "alt", "meta"].includes(key)) return;
        cx.stop_propagation();
        if (key === "h" && e.modifiers.shift) this.finish("pane.split", "down");
        else if (Object.hasOwn(splits, key)) this.finish("pane.split", splits[key]);
        else if (Object.hasOwn(moves, key)) this.finish("pane.go", moves[key]);
        else this.finish();
      })
      .child("H ←　 J ↓　 K ↑　 L →")
      .child(div().pt(5).text_size(12).text_color(t.muted).child("V 左右分割　 S / Shift+H 上下分割"));
  }
}
