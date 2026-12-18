import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, jsx: { runtime: "automatic" } });
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { renderCcSteps } = await jiti.import("./CcTranscript.tsx");

test("only adjacent tools share a tree and a single assistant entry can contain a parallel batch", () => {
  const tool = (name, id) => ({ type: "toolCall", toolName: name, toolCallId: id, input: { path: id } });
  const items = [
    [tool("read", "a"), tool("bash", "b")], [{ type: "text", text: "Checking more." }],
    [tool("edit", "c")], [tool("read", "d")], [tool("read", "e")], [tool("write", "f")],
  ].map((content, idx) => ({ idx, message: { role: "assistant", content }, node: () => `step ${idx}` }));
  const results = new Map([["a", { isError: true }], ["b", { durationMs: 2910 }]]);
  const html = renderToStaticMarkup(renderCcSteps(items, results, new Map(), true, -1, i => i, () => {}));
  assert.equal(html.match(/Multiple Tools:/g).length, 2);
  assert.match(html, /Bash<\/strong>.*?>b<\/span>.*?2\.9s/);
  assert.match(html, /Read×1, Bash×1/);
  assert.match(html, /Read×2/);
  for (const idx of [1, 2, 5]) assert.ok(html.includes(`step ${idx}`));
  assert.ok(!html.includes("step 0"));
});

test("a group times only executing calls and keeps short durations in ms", () => {
  const tool = (name, id) => ({ type: "toolCall", toolName: name, toolCallId: id, input: { command: id } });
  const items = [{ idx: 0, node: () => "", message: { role: "assistant", content: [
    { type: "thinking", thinking: "Plan the reads.", deferred: true }, tool("bash", "a"), tool("bash", "b"), tool("bash", "c")] } }];
  const active = new Map([["b", { content: [] }]]);
  const results = new Map([["a", { durationMs: 31 }], ["b", active.get("b")]]);
  const html = renderToStaticMarkup(renderCcSteps(items, results, active, true, -1, i => i, () => {}));
  assert.match(html, />a<\/span>.*?31ms/);
  assert.match(html, />b<\/span><span> · 0ms/);
  assert.doesNotMatch(html, />c<\/span><span> ·/);
});

test("the working line counts the running turn's output and its elapsed time", async () => {
  const { turnProgress, formatElapsed } = await jiti.import("./CcWorkingLine.tsx");
  const { getTurnAnchors } = await jiti.import("../lib/message-display.ts");
  const messages = [
    { role: "user", content: "go", timestamp: 1000 },
    { role: "assistant", content: [], usage: { output: 999 }, stopReason: "stop" },
    { role: "custom", content: "follow up", customType: "extension", display: false, timestamp: 5000 },
    { role: "assistant", content: [], usage: { output: 200 } },
  ];
  const anchorIndex = getTurnAnchors(messages, { openTail: true }).lastIndexOf(true);
  assert.deepEqual(turnProgress(messages, { role: "assistant", content: [{ type: "text", text: "x".repeat(40) }] }, anchorIndex),
    { startedAt: 5000, tokens: 210 });
  assert.equal(formatElapsed(5400), "5s");
  assert.equal(formatElapsed(63000), "1m 3s");
});
