// Loaded by the optional Desktop adapter from the globally installed local package.
const { createJiti } = require("jiti");
const { createReadStream, readFileSync, statSync } = require("node:fs");
const { stat } = require("node:fs/promises");
const { createInterface } = require("node:readline");
const loadModule = createJiti(__filename);
const { collectCalls, draw, turnFiles } = loadModule("./renderer.ts");
const { liveCall } = loadModule("./live.ts");
const { shikiHighlightCache } = loadModule("pi-cc-extensions/extensions/renderer/tool/diff/shiki-highlight.ts");
const { CONFIG_PATH, config: ccConfig, normalizeConfig, setConfig } = loadModule("pi-cc-extensions/extensions/config/config.ts");

const { summaryEntry, turnSummary } = require("./turn-summary.cjs");

let configKey;
function syncConfig() {
  let key = "missing";
  try {
    const info = statSync(CONFIG_PATH);
    key = `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {}
  if (key === configKey) return ccConfig;
  configKey = key;
  let parsed = {};
  if (key !== "missing") {
    try { parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")); } catch {}
  }
  setConfig(normalizeConfig(parsed));
  return ccConfig;
}

exports.config = function () {
  const current = syncConfig();
  return {
    mode: current.mode,
    enableAgentSummary: current.enableAgentSummary,
    enableWorkingMessage: current.enableWorkingMessage,
  };
};

let cached;
async function load(file) {
  const info = await stat(file);
  const key = JSON.stringify([file, info.ino, info.size, info.mtimeMs]);
  if (cached?.key === key) return cached.value;
  const value = (async () => {
    const messages = [];
    const entries = new Map();
    const saved = new Map();
    let cwd = "";
    const stream = createReadStream(file, { encoding: "utf8" });
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        if (entry.type === "session") cwd = entry.cwd;
        if (entry.type === "message" && ["assistant", "toolResult"].includes(entry.message?.role)) messages.push(entry);
        if (entry.id) entries.set(entry.id, summaryEntry(entry));
        if (entry.type === "custom" && entry.customType === "agent-summary" && entry.data) saved.set(entry.parentId, entry.data);
      }
      return { cwd, entries, saved, calls: collectCalls(messages) };
    } finally { stream.destroy(); }
  })();
  cached = { key, value };
  try { return await value; } catch (error) {
    if (cached?.value === value) cached = undefined;
    throw error;
  }
}

exports.render = async function ({ file, callId, width, expanded, theme }) {
  syncConfig();
  const { calls, cwd } = await load(file);
  const call = calls.get(callId);
  if (!call?.result || call.result.content?.some(item => item.type === "image")) return null;
  return settled(() => fitCollapsed(w => draw(call, theme, cwd, w, expanded), width, expanded));
};

const HINT = " · click to show more";
const TERMINAL_TOKEN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\s\S]/gu;
const isEscape = token => token.length > 1 && token.charCodeAt(0) === 0x1b;
const plain = line => (line.match(TERMINAL_TOKEN) ?? []).filter(token => !isEscape(token)).join("");

/** Drops the visible tail after `keep` characters but keeps its style codes, so colours still close. */
function keepVisible(line, keep) {
  let seen = 0;
  return (line.match(TERMINAL_TOKEN) ?? []).filter(token => isEscape(token) || seen++ < keep).join("");
}

// Desktop rows are clickable and carry a chevron, so on narrow widths the CLI hint gives its room back to the summary.
function fitCollapsed(drawAt, width, expanded) {
  const lines = drawAt(width);
  if (expanded || !lines?.length) return lines;
  const last = plain(lines.at(-1));
  if (!last.endsWith(HINT) || !last.trimStart().startsWith("↳")) return lines;
  const wide = drawAt(width + HINT.length);
  const wideLast = wide?.length === lines.length ? plain(wide.at(-1)) : undefined;
  if (!wideLast?.endsWith(HINT) || wideLast === last) return lines;
  return [...lines.slice(0, -1), keepVisible(wide.at(-1), [...wideLast].length - [...HINT].length)];
}
exports.fitCollapsed = fitCollapsed;

// The CLI repaints when Shiki's colours arrive; Desktop answers once, so wait for them (bounded).
async function settled(paint) {
  const first = paint();
  const pending = [...(shikiHighlightCache.pending?.values() ?? [])].map(item => item.work);
  if (!pending.length) return first;
  await Promise.race([Promise.all(pending), new Promise(done => setTimeout(done, 2000))]);
  return paint();
}

exports.renderLive = function ({ session, callId, width, expanded, theme }) {
  syncConfig();
  const call = liveCall(session, callId);
  if (!call || call.result.content?.some(item => item.type === "image")) return null;
  return fitCollapsed(w => draw(call, theme, call.cwd, w, expanded, call.startedAt), width, expanded);
};

exports.summary = async function (file, lastId, anchorId) {
  const { entries, saved, calls, cwd } = await load(file);
  const summary = turnSummary(entries, saved, lastId, anchorId);
  if (!summary) return null;
  const { callIds, ...rest } = summary;
  return { ...rest, files: turnFiles(callIds, calls, cwd) };
};
