const effortWord = "(minimal|none|low|medium|high|xhigh|extra high|max|ultra)";
const codexFooter = new RegExp("^\\s*((?:gpt-|codex-|o[1-9]\\b)[\\w.-]*)\\s+" + effortWord + "\\b", "i");
const claudeBanner = new RegExp("^\\s*[▝▘▗▖▟▙▛▜▌▐█▀▄ ]*\\s*((?:Opus|Sonnet|Haiku)\\s+[\\w.-]+)\\s+with\\s+" + effortWord + "\\s+effort\\b", "i");
// agy's bottom line: a hint on the left ("? for shortcuts", "esc to cancel", …), then far
// right "<model> · <effort>", sometimes followed by " · N task(s) · /tasks".
const agyFooter = new RegExp("\\s{2,}([A-Za-z][\\w .()-]*?)\\s*[·•]\\s*" + effortWord + "\\b", "i");

function field(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function visibleModel(app, screen) {
  const lines = screen.trimEnd().split(/\r?\n/);
  // Match the CLI's own chrome without interpreting conversation text as settings.
  if (app.includes("claude")) {
    const banner = lines.findIndex(line => /Claude Code v\d/.test(line));
    return banner < 0 ? null : lines[banner+1]?.match(claudeBanner);
  }
  const footer = lines.slice(-3).reverse();
  const pattern = app.includes("codex") ? codexFooter : /agy|antigravity/.test(app) ? agyFooter : null;
  return pattern && footer.map(line => line.match(pattern)).find(Boolean);
}

export function describeAgent(term, screen = "", lastTurn = {}) {
  const report = term.report ?? (typeof term.status === "object" ? term.status : {}) ?? {};
  const app = String(report.app ?? term.program?.key ?? "").toLowerCase();
  const visible = visibleModel(app, screen);
  const reportedModel = field(report.model) ?? field(report.model_name);
  const reportedEffort = field(report.reasoning_effort) ?? field(report.effort);
  // A Claude welcome banner may still show the old model after a later turn.
  const model = reportedModel ?? field(lastTurn.model) ?? visible?.[1];
  const effort = reportedEffort ?? field(lastTurn.effort) ?? visible?.[2];
  return {
    model: model ?? "未回報", effort: effort ?? "未回報",
    lastTurn: Boolean((!reportedModel && lastTurn.model) || (!reportedEffort && lastTurn.effort))
  };
}
