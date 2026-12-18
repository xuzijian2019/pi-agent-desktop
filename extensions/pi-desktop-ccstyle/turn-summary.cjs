// Use the CLI's counters and formatting for both native history and Desktop runs.
const { createJiti } = require("jiti");
const loadModule = createJiti(__filename);
const { AgentRunSummary, summarySegments } = loadModule("pi-cc-extensions/extensions/feature/agent-summary/core.ts");
const { formatDuration, formatTimestamp } = loadModule("pi-cc-extensions/extensions/utils/format.ts");
const { codemodeCalls } = loadModule("pi-cc-extensions/extensions/renderer/tool/codemode.ts");

function nestedArgs(call) {
  if (typeof call.args !== "string") return call.arguments;
  try { return JSON.parse(call.args); } catch { return undefined; }
}

function summaryEntry(entry) {
  const m = entry.message;
  const calls = [];
  if (m?.role === "assistant" && Array.isArray(m.content)) {
    for (const part of m.content) if (part.type === "toolCall") calls.push({ id: part.id, name: part.name, path: part.arguments?.path ?? part.arguments?.file_path });
  }
  let failed = Number(m?.role === "toolResult" && m.isError === true);
  if (m?.role === "toolResult") {
    const nested = m.toolName === "codemode" && Array.isArray(m.details?.calls)
      ? codemodeCalls(m) : Array.isArray(m.nestedCalls?.calls) ? m.nestedCalls.calls : [];
    for (const call of nested) {
      if (typeof call?.name !== "string") continue;
      const args = nestedArgs(call);
      calls.push({ name: call.name, path: args?.path ?? args?.file_path });
      if (call.status === "error") failed++;
    }
  }
  return { parentId: entry.parentId, role: m?.role, calls, failed, finished: m?.role === "assistant" &&
      (["stop", "length", "error", "aborted"].includes(m.stopReason) || (!m.stopReason && !calls.length)), aborted: m?.stopReason === "aborted",
    at: (m?.timestamp ?? Date.parse(entry.timestamp)) + (m?.role === "assistant" ? m.durationMs ?? 0 : 0) };
}

function turnSummary(entries, saved, lastId, anchorId) {
  const anchor = entries.get(anchorId);
  if (!anchor || !entries.has(lastId)) return null;
  const run = new AgentRunSummary(anchor.at);
  let end = 0, aborted = false, finished;
  const callIds = [];
  let id = lastId;
  const seen = new Set();
  while (id && id !== anchorId && !seen.has(id)) {
    seen.add(id);
    const entry = entries.get(id);
    if (!entry || entry.role === "user") return null;
    if (finished === undefined && (entry.role === "assistant" || entry.role === "toolResult")) finished = entry.finished;
    if (entry.aborted) aborted = true;
    for (const call of entry.calls) {
      run.recordToolStart(call.name, { path: call.path });
      if (call.id) callIds.unshift(call.id);
    }
    for (let n = 0; n < entry.failed; n++) run.recordToolResult(true);
    if (Number.isFinite(entry.at)) end = Math.max(end, entry.at);
    id = entry.parentId;
  }
  if (id !== anchorId || !run.toolCount || (!finished && !saved.has(lastId))) return null;
  const data = saved.get(lastId) ?? run.snapshot(end);
  return { callIds, segments: summarySegments(data), duration: Number.isFinite(data.durationMs) ? formatDuration(data.durationMs) : "", done: formatTimestamp(data.endedAt), aborted };
}

module.exports = { summaryEntry, turnSummary };
