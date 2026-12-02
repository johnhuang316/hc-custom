// Where each layout node sits in the window, worked out from the layout tree
// and the sizes the person dragged (layouts/.state/<name>.json). Herdr exposes
// no geometry, so this mirrors its row／column／stack rules: px sizes are fixed,
// weights share the rest, gap and divider sit between children, padding insets.

function merged(node, over) {
  const o = over[node.id];
  return o ? { ...node, ...o, size: o.size ?? node.size } : node;
}

// Every visible node as {id, type, content, rect, path}, rects in window px.
export function nodeRects(root, state, width, height, zoom = 1) {
  const over = state?.nodes ?? {};
  const out = [];
  const visit = (raw, rect, path) => {
    const node = merged(raw, over);
    if (node.hidden) return;
    const pad = node.padding == null ? [0, 0] : Array.isArray(node.padding) ? node.padding : [node.padding, node.padding];
    const inner = { x: rect.x + pad[1] * zoom, y: rect.y + pad[0] * zoom, width: rect.width - 2 * pad[1] * zoom, height: rect.height - 2 * pad[0] * zoom };
    const here = [...path, node.id];
    out.push({ id: node.id, type: node.type, content: node.content ?? null, rect: inner, path: here });
    if (node.type === "row" || node.type === "column") {
      const kids = (node.children ?? []).map(c => merged(c, over)).filter(c => !c.hidden);
      const across = node.type === "row";
      const between = ((node.gap ?? 0) + (node.divider?.width ?? 0)) * zoom;
      const fixed = kids.map(c => c.size?.px != null ? c.size.px * zoom : null);
      const free = Math.max(0, (across ? inner.width : inner.height) - between * Math.max(0, kids.length - 1) - fixed.reduce((a, b) => a + (b ?? 0), 0));
      const weights = kids.map((c, i) => fixed[i] != null ? 0 : c.size?.weight ?? 1);
      const total = weights.reduce((a, b) => a + b, 0) || 1;
      let at = across ? inner.x : inner.y;
      kids.forEach((child, i) => {
        const length = fixed[i] ?? free * weights[i] / total;
        visit(child, across ? { x: at, y: inner.y, width: length, height: inner.height } : { x: inner.x, y: at, width: inner.width, height: length }, here);
        at += length + between;
      });
    } else if (node.type === "stack") {
      const kids = node.children ?? [];
      const shown = kids.find(c => c.id === node.active) ?? kids[0];
      if (shown) visit(shown, inner, here);
    }
  };
  if (root) visit(root, { x: 0, y: 0, width, height }, []);
  return out;
}

const inside = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;

// The innermost block under a point.
export function blockAt(rects, x, y) {
  return rects.filter(n => n.type === "block" && inside(n.rect, x, y)).pop() ?? null;
}

// Blocks a selection rectangle touches.
export function blocksIn(rects, s) {
  return rects.filter(n => n.type === "block" && n.rect.x < s.x + s.width && s.x < n.rect.x + n.rect.width && n.rect.y < s.y + s.height && s.y < n.rect.y + n.rect.height);
}

// What a block shows, in words.
export function describe(node) {
  const c = node?.content;
  if (!c) return node?.id ?? "";
  if (c.mod) return `${node.id}（mod: ${c.mod}${c.props ? " " + JSON.stringify(c.props) : ""}）`;
  if (c.tab) return `${node.id}（目前分頁的 pane 區）`;
  if (c.terminal) return `${node.id}（terminal ${c.terminal}）`;
  if (c.agent) return `${node.id}（agent 區）`;
  return node.id;
}
