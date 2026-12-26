const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { mkdtemp, writeFile, appendFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const agentDir = mkdtempSync(join(tmpdir(), "ccstyle-agent-"));
test.after(() => rm(agentDir, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = agentDir;
writeFileSync(join(agentDir, "pi-cc-extensions.json"), JSON.stringify({ writeDiffCollapsedLines: 10 }));
const { render, fitCollapsed } = require("./desktop.cjs");
const theme = { fg: (_key, text) => text, bg: (_key, text) => text, bold: text => text, getFgAnsi: () => "", getBgAnsi: () => "" };

test("Pi loads the extension and discovers /cc-calls", async () => {
  const { DefaultResourceLoader } = await import("@earendil-works/pi-coding-agent");
  const loader = new DefaultResourceLoader({
    cwd: agentDir, agentDir, additionalExtensionPaths: [join(__dirname, "index.ts")],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  assert.deepEqual(errors, []);
  assert.equal(extensions.length, 1);
  assert.ok(extensions[0].commands.has("cc-calls"));
});

test("Code Mode keeps nested calls under one header, and a later result refreshes the index", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ccstyle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "history.jsonl");
  const code = 'text(await tools.read({path:"hello.ts"}))';
  const header = { type: "session", cwd: dir };
  const entry = message => JSON.stringify({ type: "message", message }) + "\n";
  await writeFile(file, JSON.stringify(header) + "\n" + entry({ role: "assistant", content: [{ type: "toolCall", name: "codemode", arguments: { code }, id: "c" }] }));
  const request = { file, callId: "c", width: 80, theme, expanded: false };
  assert.equal(await render(request), null);
  await appendFile(file, entry({ role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "hello" }],
    details: { calls: [{ id: "c/1", status: "ok", name: "read", args: '{"path":"hello.ts"}' }] } }));
  const folded = (await render(request)).join("\n");
  assert.match(folded, /Read hello.ts/);
  assert.doesNotMatch(folded, /await tools/);
  assert.match((await render({ ...request, expanded: true })).join("\n"), /await tools.read/);
  assert.equal(await render({ ...request, callId: "other" }), null);
});

test("live frames retain nested Code Mode progress and disappear when the run stops", () => {
  const { createJiti } = require("jiti");
  const { observeCalls } = createJiti(__filename)("./live.ts");
  const { renderLive } = require("./desktop.cjs");
  const handlers = new Map();
  observeCalls({ on: (name, handler) => handlers.set(name, handler) });
  const ctx = { sessionManager: { getSessionId: () => "live" }, cwd: "/project" };
  const parent = { toolCallId: "c", toolName: "codemode", args: { code: "text(1)" } };
  const request = { session: "live", callId: "c", theme, expanded: false, width: 100 };
  handlers.get("tool_execution_start")(parent, ctx);
  handlers.get("tool_execution_start")({ ...parent, toolCallId: "c/1", parentToolCallId: "c" }, ctx);
  assert.equal(renderLive({ ...request, callId: "c/1" }), null);
  assert.equal(renderLive({ ...request, session: "unrelated" }), null);
  handlers.get("tool_execution_update")({ ...parent, partialResult: { content: [], details: {
    calls: [{ id: "c/1", name: "read", args: '{"path":"config.ts"}', status: "ok" },
      { id: "c/2", name: "bash", args: '{"command":"sleep 8"}', status: "running" }],
  } } }, ctx);
  const frame = renderLive(request).join("\n");
  assert.match(frame, /Read config.ts/);
  assert.match(frame, /1 call running/);
  handlers.get("agent_end")({}, ctx);
  assert.equal(renderLive(request), null);
  handlers.get("tool_execution_start")(parent, ctx);
  handlers.get("tool_execution_end")(parent, ctx);
  assert.equal(renderLive(request), null);
});

test("a completed write reports the known line count and shows the recorded input", () => {
  const { draw } = require("jiti").createJiti(__filename)("./renderer.ts");
  const call = { block: { name: "write", id: "w", arguments: { path: "a.txt", content: "one\ntwo\n" } },
    result: { content: [{ type: "text", text: "Wrote a.txt" }] } };
  assert.match(draw(call, theme, "/project", 80, false).join("\n"), /2 lines written/);
  assert.match(draw(call, theme, "/project", 80, true).join("\n"), /Wrote a.txt/);
});

test("turn totals follow the selected branch, count unique paths and use the recorded done time", () => {
  const { summaryEntry, turnSummary } = require("./turn-summary.cjs");
  const entries = new Map();
  const add = (id, parentId, message) => entries.set(id, summaryEntry({ id, parentId, message }));
  const read = { type: "toolCall", name: "read", arguments: { path: "a.ts" } };
  add("u", null, { role: "user", timestamp: 1000 });
  add("a", "u", { role: "assistant", content: [read, read], stopReason: "toolUse", timestamp: 1100 });
  add("r", "a", { role: "toolResult", isError: true, timestamp: 2000 });
  add("other", "r", { role: "assistant", content: [{ type: "toolCall", name: "write", arguments: { path: "other" } }] });
  add("x", "r", { role: "assistant", content: [], stopReason: "aborted", timestamp: 7000 });
  assert.equal(turnSummary(entries, new Map(), "r", "u"), null);
  const summary = turnSummary(entries, new Map(), "x", "u");
  assert.deepEqual(summary.segments.map(segment => segment.text), ["Read 1 file", "1 failed"]);
  assert.equal(summary.aborted, true);
  assert.equal(summary.duration, "6s");
  assert.equal(turnSummary(entries, new Map(), "x", "other"), null);
  const recorded = { commands: 1, reads: 2, failed: 2, durationMs: 9200, endedAt: 10200 };
  assert.equal(turnSummary(entries, new Map([["x", recorded]]), "x", "u").duration, "9s");
});

test("turn totals include nested calls persisted by Code Mode", () => {
  const { summaryEntry, turnSummary } = require("./turn-summary.cjs");
  const entries = new Map([
    ["u", summaryEntry({ parentId: null, message: { role: "user", timestamp: 1000 } })],
    ["r", summaryEntry({ parentId: "u", message: { role: "toolResult", toolName: "codemode", timestamp: 2000,
      details: { calls: [
        { name: "tools.read", args: '{"path":"a.ts"}', status: "ok" },
        { name: "tools.read", args: '{"path":"a.ts"}', status: "ok" },
        { name: "tools.read", args: '{"path":"truncated', status: "ok" },
        { name: "tools.bash", args: '{"command":"false"}', status: "error" },
      ] },
    } })],
    ["a", summaryEntry({ parentId: "r", message: { role: "assistant", content: [], stopReason: "stop", timestamp: 3000 } })],
  ]);
  assert.deepEqual(turnSummary(entries, new Map(), "a", "u").segments.map(segment => segment.text),
    ["Ran 1 command", "read 1 file", "1 failed"]);
});

test("an edit diff has its final Shiki colours on the first answer", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ccstyle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "history.jsonl");
  const entry = message => JSON.stringify({ type: "message", message }) + "\n";
  const args = { path: join(dir, "a.py"), edits: [{ oldText: "def a():\n    return 1\n", newText: "def a():\n    return 2\n" }] };
  await writeFile(file, JSON.stringify({ type: "session", cwd: dir }) + "\n"
    + entry({ role: "assistant", content: [{ type: "toolCall", name: "edit", arguments: args, id: "e" }] })
    + entry({ role: "toolResult", toolCallId: "e", content: [{ type: "text", text: "ok" }],
      details: { diff: "-1 def a():\n-2     return 1\n+1 def a():\n+2     return 2" } }));
  const request = { file, callId: "e", width: 80, theme, expanded: false };
  const first = await render(request);
  await new Promise(done => setTimeout(done, 2500));
  assert.deepEqual(first, await render(request));
});

test("a write recorded before it ran shows the CLI's created or overwritten diff", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ccstyle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { createJiti } = require("jiti");
  const { observeCalls } = createJiti(__filename)("./live.ts");
  const { draw } = createJiti(__filename)("./renderer.ts");
  const handlers = new Map();
  observeCalls({ on: (name, handler) => handlers.set(name, handler) });
  const ctx = { sessionManager: { getSessionId: () => "s" }, cwd: dir };
  const lines = n => Array.from({ length: n }, (_, i) => `row ${i}`).join("\n") + "\n";
  const drawWrite = (id, content) => draw({ block: { name: "write", id, arguments: { path: "a.txt", content } },
    result: { content: [{ type: "text", text: "ok" }] } }, theme, dir, 80, false).join("\n");
  await handlers.get("tool_call")({ toolName: "write", toolCallId: "new", input: { path: "a.txt" } }, ctx);
  const created = drawWrite("new", lines(21));
  assert.match(created, /\(\+21 -0\)/);
  assert.match(created, /created/);
  assert.match(created, /row 0/);
  assert.match(created, /11 more diff lines/);
  await writeFile(join(dir, "a.txt"), lines(3));
  await handlers.get("tool_call")({ toolName: "write", toolCallId: "again", input: { path: "a.txt" } }, ctx);
  assert.match(drawWrite("again", lines(4)), /overwritten/);
});

test("turn files count recorded writes exactly and drop counts nobody knows", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ccstyle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { createJiti } = require("jiti");
  const { recordWrite, turnFiles } = createJiti(__filename)("./renderer.ts");
  await writeFile(join(dir, "old.txt"), "a\nb\nc\n");
  await recordWrite("w1", dir, "old.txt");
  await recordWrite("w2", dir, "new.txt");
  const call = (id, name, args, details) => [id, { block: { id, name, arguments: args }, result: { content: [], details } }];
  const calls = new Map([
    call("w1", "write", { path: "old.txt", content: "a\nx\n" }),
    call("w2", "write", { path: "new.txt", content: "1\n2\n" }),
    call("e1", "edit", { path: "new.txt" }, { diff: "-1 1\n+1 one" }),
    call("w3", "write", { path: "lost.txt", content: "z\n" }),
  ]);
  assert.deepEqual(turnFiles(["w1", "w2", "e1", "w3"], calls, dir), [
    { path: join(dir, "old.txt"), added: 1, removed: 2, created: false },
    { path: join(dir, "new.txt"), added: 3, removed: 1, created: true },
    { path: join(dir, "lost.txt"), created: undefined },
  ]);
});

test("desktop config() tracks pi-cc-extensions.json changes live", () => {
  const { config } = require("./desktop.cjs");
  const configFile = join(agentDir, "pi-cc-extensions.json");
  writeFileSync(configFile, JSON.stringify({ mode: "on", enableAgentSummary: false, enableWorkingMessage: true }));
  assert.deepEqual(config(), { mode: "on", enableAgentSummary: false, enableWorkingMessage: true });
  writeFileSync(configFile, JSON.stringify({ mode: "compact", enableAgentSummary: true, enableWorkingMessage: false }));
  assert.deepEqual(config(), { mode: "compact", enableAgentSummary: true, enableWorkingMessage: false });
  writeFileSync(configFile, JSON.stringify({ writeDiffCollapsedLines: 10 }));
});

test("compact mode draws edit with the same rich diff as mode on", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ccstyle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configFile = join(agentDir, "pi-cc-extensions.json");
  t.after(() => writeFileSync(configFile, JSON.stringify({ writeDiffCollapsedLines: 10 })));
  const file = join(dir, "history.jsonl");
  const entry = message => JSON.stringify({ type: "message", message }) + "\n";
  const args = { path: join(dir, "a.py"), edits: [{ oldText: "x = 1\n", newText: "x = 2\n" }] };
  await writeFile(file, JSON.stringify({ type: "session", cwd: dir }) + "\n"
    + entry({ role: "assistant", content: [{ type: "toolCall", name: "edit", arguments: args, id: "e" }] })
    + entry({ role: "toolResult", toolCallId: "e", content: [{ type: "text", text: "ok" }], details: { diff: "-1 x = 1\n+1 x = 2" } }));
  const request = { file, callId: "e", width: 80, theme, expanded: false };
  writeFileSync(configFile, JSON.stringify({ mode: "on" }));
  const on = (await render(request)).join("\n");
  writeFileSync(configFile, JSON.stringify({ mode: "compact" }));
  const compact = (await render(request)).join("\n");
  const plain = compact.replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(plain, /diff · \+1 · -1/);
  assert.match(plain, /x = 2/);
  assert.doesNotMatch(plain, /oldText/);
  assert.equal(compact, on);
});

test("narrow collapsed rows give the CLI hint's room back to the summary", () => {
  const dim = text => `\x1b[2m${text}\x1b[22m`;
  const row = width => {
    const body = "26 lines returned · 1.8s";
    const room = width - 5 - 21;
    const shown = body.length <= room ? body : `${body.slice(0, room - 1)}…`;
    return ["✓ Bash ls", dim(`   ↳ ${shown}`) + dim(" · click to show more")];
  };
  const narrow = fitCollapsed(row, 40, false);
  assert.equal(narrow[1].replace(/\x1b\[[0-9;]*m/g, ""), "   ↳ 26 lines returned · 1.8s");
  assert.match(narrow[1], /\x1b\[22m$/);
  assert.deepEqual(fitCollapsed(row, 80, false), row(80));
  assert.deepEqual(fitCollapsed(row, 40, true), row(40));
});
