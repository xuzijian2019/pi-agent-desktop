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
