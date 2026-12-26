import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, jsx: { runtime: "automatic" } });
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { createElement } = await jiti.import("react");
const { CcCompactTurn, CcDefaultTurn, planCompactTurn, planDefaultTurn } = await jiti.import("./CcCompactTurn.tsx");
const { mergeTurnFiles } = await jiti.import("./CcTurnFooter.tsx");

const tool = (name, id, path = id) => ({ type: "toolCall", toolName: name, toolCallId: id, input: { path, command: id } });
const item = (idx, content, stopReason = "toolUse") => ({ idx, message: { role: "assistant", content, stopReason }, render: slice =>
  slice?.blocks.map(block => block.toolCallId ?? block.text ?? block.thinking).join(" ") });
const render = props => renderToStaticMarkup(createElement(CcCompactTurn, {
  results: new Map(), partial: new Map(), running: new Map(), live: false, tokens: 0, revealIndex: -1, register() {}, ...props,
}));
const renderDefault = props => renderToStaticMarkup(createElement(CcDefaultTurn, {
  results: new Map(), partial: new Map(), running: new Map(), live: false, revealIndex: -1, register() {}, ...props,
}));

test("one compact turn counts even non-adjacent tools; mixed messages keep prose, failures and standalone tools outside", () => {
  const results = new Map([["failed-call", { isError: true }]]);
  const reads = Array.from({ length: 20 }, (_, i) => tool("read", `unique-${i}`, `path-${i % 2}`));
  const items = [item(0, reads.slice(0, 10)), item(1, [
    { type: "text", text: "Checking more." }, tool("ask_user_question", "ask-row"), tool("apply_patch", "patch-row"),
    tool("write", "write-row"), tool("edit", "edit-row"), tool("bash", "failed-call"), ...reads.slice(10),
  ])];
  const html = render({ items, results });
  assert.equal(html.match(/cc-compact-summary/g).length, 1);
  assert.match(html, /read×2/);
  assert.doesNotMatch(html, /unique-\d+/);
  assert.match(html, /Checking more\. ask-row patch-row write-row edit-row failed-call/);
});

test("only an actual start keeps the latest preview timing, even with no tool output", () => {
  const items = [item(0, [tool("bash", "silent-command"), tool("bash", "queued-command")])];
  const html = render({ items, live: true, running: new Map([["silent-command", Date.now() - 5000]]) });
  assert.match(html, /silent-command.*5s/);
  assert.doesNotMatch(html, /queued-command/);
  const ended = render({ items, live: true });
  assert.match(ended, /queued-command/);
  assert.doesNotMatch(ended, /cc-spin/);
});

test("a hit inside compact details opens the turn without repeating an abort", () => {
  const thinking = { type: "thinking", thinking: "hidden search hit", deferred: true };
  const items = [item(0, [thinking, tool("bash", "command")], "aborted"), item(1, [], "aborted")];
  assert.doesNotMatch(render({ items }), /hidden search hit/);
  assert.match(render({ items, revealIndex: 0, searchBlock: thinking }), /hidden search hit/);
  const { rows } = planCompactTurn(items, new Map(), new Map());
  assert.equal(rows[0].show, true);
  assert.equal(rows[1].suppressAbort, true);
});

test("patch changes merge with exact renderer counts and preserve unknown counts", () => {
  assert.deepEqual(mergeTurnFiles([{ path: "/a", added: 3, removed: 1 }, { path: "/b", created: true }], [
    { filePath: "/a", added: 1, removed: 2 }, { filePath: "/b", added: 2, removed: 1 }, { filePath: "/c" },
  ]), [
    { path: "/a", added: 4, removed: 3, created: undefined }, { path: "/b", added: undefined, removed: undefined, created: true },
    { path: "/c", added: undefined, removed: undefined, created: undefined },
  ]);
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

test("default mode groups consecutive groupable calls inline and keeps edit/write in chronological order", () => {
  const results = new Map([
    ["b1", { isError: false }],
    ["r1", { isError: true }],
    ["r2", { isError: false }],
    ["e1", { isError: false }],
    ["b2", { isError: false }],
  ]);
  const items = [
    item(0, [tool("bash", "b1"), tool("read", "r1"), { type: "text", text: "" }]),
    item(1, [tool("read", "r2"), { type: "text", text: "   " }]),
    item(2, [tool("edit", "e1"), { type: "text", text: "" }]),
    item(3, [tool("bash", "b2"), { type: "text", text: "" }]),
    item(4, [{ type: "text", text: "All done." }], "stop"),
  ];
  const nodes = planDefaultTurn(items, { showStepThinking: false });
  assert.deepEqual(nodes.map(n => n.kind), ["group", "slice", "slice", "slice"]);
  assert.equal(nodes[0].entries.length, 3);
  const html = renderDefault({ items, results });
  assert.match(html, /Multiple Tools.*2 done · 1 failed.*Bash×1, Read×2.*Show more/);
  // Collapsed to header line: individual grouped tool IDs are hidden until expanded.
  assert.doesNotMatch(html, /cc-compact-detail/);
  assert.match(html, /e1/);
  assert.match(html, /b2/);
  assert.match(html, /All done\./);
  // Search hit inside a collapsed group reveals it.
  const revealed = renderDefault({ items, results, revealIndex: 1, searchBlock: items[1].message.content[0] });
  assert.match(revealed, /cc-compact-detail.*r2/);
});

test("compact mode drops empty text blocks and places the summary before the final answer", () => {
  const items = [
    item(0, [{ type: "thinking", thinking: "plan" }, tool("bash", "b1"), { type: "text", text: "" }]),
    item(1, [tool("edit", "e1"), { type: "text", text: "  " }]),
    item(2, [{ type: "text", text: "Final answer." }], "stop"),
  ];
  const { rows } = planCompactTurn(items, new Map(), new Map());
  assert.equal(rows[0].show, false);
  assert.equal(rows[1].show, true);
  const html = render({ items, footer: createElement("div", { className: "test-footer" }, "FOOTER") });
  const summaryIdx = html.indexOf("cc-compact-summary");
  const answerIdx = html.indexOf("Final answer.");
  const footerIdx = html.indexOf("test-footer");
  assert.ok(summaryIdx > -1 && answerIdx > summaryIdx && footerIdx > answerIdx);
});

test("compact mode always expands details downward directly below the summary toggle", () => {
  const thinking = { type: "thinking", thinking: "step-plan", deferred: true };
  const items = [
    item(0, [thinking, tool("bash", "b1"), tool("read", "r1")]),
    item(1, [tool("read", "r2")]),
    item(2, [{ type: "text", text: "Final answer." }], "stop"),
  ];
  const html = render({ items, revealIndex: 0, searchBlock: thinking });
  const summaryIdx = html.indexOf("cc-compact-summary");
  const detailIdx = html.indexOf("cc-compact-detail");
  const detailContentIdx = html.indexOf("step-plan");
  const answerIdx = html.indexOf("Final answer.");
  assert.ok(summaryIdx > -1 && detailIdx > summaryIdx && detailContentIdx > detailIdx && answerIdx > detailContentIdx);
  assert.match(html, /Show less/);
  assert.match(html, /cc-collapse-bar/);
});
