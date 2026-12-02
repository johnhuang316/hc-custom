// Track the gg prefix on the focused view; other keys cancel it.
export function listEnds(view, e, cx, jump) {
  const pending = view.lastG;
  view.lastG = 0;
  const {control, alt, platform, shift} = e.modifiers;
  if (control || alt || platform || e.key.toLowerCase() !== "g") return false;
  cx.stop_propagation();
  if (e.is_held) return true;
  const last = shift || e.key_char === "G" || e.key === "G";
  if (last || (pending && Date.now() - pending <= 1000)) {
    jump(last);
    cx.notify();
  } else {
    view.lastG = Date.now();
  }
  return true;
}
