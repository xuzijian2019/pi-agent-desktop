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
  return settled(() => draw(call, theme, cwd, width, expanded));
};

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
  return draw(call, theme, call.cwd, width, expanded, call.startedAt);
};

exports.summary = async function (file, lastId, anchorId) {
  const { entries, saved, calls, cwd } = await load(file);
  const summary = turnSummary(entries, saved, lastId, anchorId);
  if (!summary) return null;
  const { callIds, ...rest } = summary;
  return { ...rest, files: turnFiles(callIds, calls, cwd) };
};
