import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createE2EServerEnv } from "../scripts/e2e-server-env.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const agentDir = await mkdtemp(join(tmpdir(), "pi-web-ccstyle-e2e-"));
const env = createE2EServerEnv(process.env, agentDir, "dev");
const workspace = join(agentDir, "project");
const sessions = join(agentDir, "sessions", "e2e");
const pkg = join(agentDir, "ccstyle");
const settings = join(agentDir, "settings.json");
const id = "ccstyle-inline-e2e";
const fauxProvider = "ccstyle-faux";
const fauxModel = "ccstyle-faux-model";
const timestamp = "2026-12-18T12:00:00.000Z";
const at = Date.parse(timestamp);
const text = text => ({ type: "text", text });
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
const entries = [{ type: "session", id, version: 3, timestamp, cwd: workspace }];
function message(id, data) {
  entries.push({ type: "message", id, parentId: entries.length === 1 ? null : entries.at(-1).id,
    timestamp, message: { timestamp: at, ...data } });
}

let browser;
let server;
let exited;
try {
  await Promise.all([mkdir(env.HOME), mkdir(workspace), mkdir(pkg), mkdir(sessions, { recursive: true })]);
  await writeFile(settings, JSON.stringify({ packages: [pkg] }));
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "pi-desktop-ccstyle", pi: { extensions: ["./index.mjs"] } }));
  await writeFile(join(pkg, "index.mjs"), "export default function () {}\n");

  message("u1", { role: "user", content: "Read a fixture" });
  message("a1", { role: "assistant", stopReason: "toolUse", content: [call("r", "read", { path: "demo.txt" })] });
  message("r1", { role: "toolResult", toolName: "read", toolCallId: "r", content: [text("Fixture contents")], isError: false });
  message("many", { role: "assistant", stopReason: "toolUse", content: Array.from({ length: 19 }, (_, i) => call(`read-${i}`, "read", { path: `file-${i}.txt` })) });
  message("s1", { role: "assistant", stopReason: "stop", content: [text("Read completed.")] });
  message("u2", { role: "user", content: "Read a picture" });
  message("a2", { role: "assistant", stopReason: "toolUse", content: [call("img", "read", { path: "pixel.png" })] });
  message("r2", { role: "toolResult", toolName: "read", toolCallId: "img", isError: false, content: [{ type: "image", mimeType: "image/png", data: pixel }] });
  message("s2", { role: "assistant", stopReason: "stop", content: [text("Image read.")] });
  message("u3", { role: "user", content: "Interrupt this read" });
  message("a3", { role: "assistant", stopReason: "aborted", content: [call("stop", "read", { path: "stopped.txt" })] });
  message("abort2", { role: "assistant", stopReason: "aborted", content: [] });
  message("b1", { role: "bashExecution", command: "echo ccstyle-fixture", output: "ccstyle-fixture", exitCode: 0, cancelled: false, truncated: false });
  message("u4", { role: "user", content: "Save a file" });
  message("a4", { role: "assistant", stopReason: "toolUse", content: [call("save", "save_to_downloads", { path: "saved.txt" })] });
  const savedPath = join(env.XDG_DOWNLOAD_DIR, "saved.txt");
  message("r4", { role: "toolResult", toolName: "save_to_downloads", toolCallId: "save", isError: false, content: [text("File saved")],
    details: { path: savedPath, name: "saved.txt", size: 12 } });
  message("s4", { role: "assistant", stopReason: "stop", content: [text("Saved.")] });
  message("u5", { role: "user", content: "Patch a file" });
  message("a5", { role: "assistant", stopReason: "toolUse", content: [call("patch", "apply_patch", { input: "*** Begin Patch\n*** Add File: patched.txt\n+Patch fixture contents\n*** End Patch" })] });
  message("r5", { role: "toolResult", toolName: "apply_patch", toolCallId: "patch", isError: false, content: [text("Applied")],
    details: { result: { appliedFiles: ["patched.txt", "other.txt"], failures: [] } } });
  message("s5", { role: "assistant", stopReason: "stop", content: [text("Patched.")] });
  await writeFile(join(workspace, "patched.txt"), "Patch fixture contents\n");
  entries.push({ type: "session_info", id: "title", parentId: "s5", timestamp, name: "CCStyle regression fixture" });
  await writeFile(join(sessions, `2026-12-18T12-00-00-000Z_${id}.jsonl`), entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");

  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(port)],
    { cwd: root, env, stdio: "inherit" });
  exited = once(server, "exit");

  const route = `/api/sessions/${id}/cc-calls`;
  const request = path => fetch(base + path, { signal: AbortSignal.timeout(30000) });
  const deadline = Date.now() + 90000;
  for (;;) {
    assert.ok(Date.now() < deadline && server.exitCode === null, "Desktop dev server did not start");
    const response = await request(`${route}?enabled=1`).catch(() => null);
    if (response?.ok) {
      assert.deepEqual(await response.json(), { enabled: true, rendererReady: false, styleMode: "on", enableAgentSummary: true, enableWorkingMessage: true });
      break;
    }
    await delay(300);
  }
  assert.equal((await request(`${route}?call=r`)).status, 503);
  await writeFile(join(pkg, "desktop.cjs"), `
const { existsSync } = require("node:fs");
const { join } = require("node:path");
exports.config = () => ({ mode: "compact" });
exports.render = ({ callId, expanded }) => callId === "r" && existsSync(join(__dirname, "render-ready"))
  ? [expanded ? "Rendered by ccstyle: r (expanded)" : "Rendered by ccstyle: r"]
  : null;
`);

  browser = await chromium.launch({ channel: process.env.E2E_BROWSER_CHANNEL || undefined });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  await page.addInitScript(() => {
    window.nativeProcessSeen = false;
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(".process-details") || node.querySelector(".process-details"))) {
            window.nativeProcessSeen = true;
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });

  let releaseProbe;
  const gate = new Promise(resolve => { releaseProbe = resolve; });
  let capabilityRequests = 0;
  let failRecheck = false;
  await page.route(/cc-calls\?enabled=1$/, async route => {
    const attempt = ++capabilityRequests;
    await gate;
    if (attempt === 1 || failRecheck) await route.fulfill({ status: 503 });
    else await route.continue();
  });
  await page.goto(base);
  const opened = page.waitForResponse(response => response.url().endsWith(`/api/sessions/${id}`) || response.url().includes(`/api/sessions/${id}?`));
  await page.getByText("CCStyle regression fixture", { exact: true }).first().click();
  await opened;
  assert.equal(await page.locator(".process-details").count(), 0);
  assert.equal(await page.getByText("Read completed.", { exact: true }).count(), 0);
  releaseProbe();

  const header = page.locator(".cc-tool-header");
  const read = header.filter({ hasText: "demo.txt" });
  const summaries = page.locator(".cc-compact-summary");
  const reads = summaries.filter({ hasText: "read×20" });
  await reads.waitFor();
  assert.equal(await read.count(), 0);
  assert.equal(await page.locator(".cc-batch-line").count(), 0);
  await reads.click();
  await read.click();
  await page.getByText("Fixture contents", { exact: true }).waitFor();
  const image = page.locator(".cc-tool-fallback img").first();
  assert.equal(await image.count(), 0);
  await summaries.nth(1).click();
  await header.filter({ hasText: "pixel.png" }).click();
  await image.waitFor();
  await summaries.nth(2).click();
  await header.filter({ hasText: "stopped.txt" }).locator(".cc-tool-marker-interrupted").waitFor();
  assert.equal(await page.getByText("Stopped", { exact: true }).count(), 1);
  await header.filter({ hasText: "echo ccstyle-fixture" }).click();
  await page.getByText("ccstyle-fixture", { exact: true }).waitFor();
  await summaries.filter({ hasText: "save_to_downloads×1" }).click();
  await header.filter({ hasText: "Save_to_downloads" }).click();
  await page.route("**/api/chat-downloads/reveal", route => route.fulfill({ json: { ok: true } }));
  const [reveal] = await Promise.all([
    page.waitForRequest(request => request.url().endsWith("/api/chat-downloads/reveal")),
    page.locator(".cc-tool-fallback .saved-file-card-reveal").click({ timeout: 5000 }),
  ]);
  assert.deepEqual(reveal.postDataJSON(), { path: savedPath });
  await page.getByRole("button", { name: /Changed files/ }).click();
  const writtenFiles = page.locator(".cc-turn-files");
  assert.match(await writtenFiles.getByRole("button", { name: /patched.txt/ }).innerText(), /\+1.*-0/);
  assert.doesNotMatch(await writtenFiles.getByRole("button", { name: /other.txt/ }).innerText(), /[+-]\d/);
  await writtenFiles.getByRole("button", { name: /patched.txt/ }).click();
  await page.getByText("Patch fixture contents", { exact: true }).waitFor();

  failRecheck = true;
  const failedProbe = page.waitForResponse(response => response.url().endsWith("cc-calls?enabled=1") && response.status() === 503);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await failedProbe;
  assert.equal(await read.getAttribute("aria-expanded"), "true");
  assert.equal(await page.evaluate(() => window.nativeProcessSeen), false);
  failRecheck = false;

  let failure = 503;
  await page.route(/cc-calls\?call=r&/, async route => {
    if (failure === 503) await route.fulfill({ status: 503 });
    else if (failure === 200) await route.fulfill({ json: [42] });
    else await route.continue();
  });
  const failedCall = page.waitForResponse(response => response.url().includes("cc-calls?call=r&") && response.status() === 503);
  await read.click();
  await failedCall;
  assert.equal(await read.getAttribute("aria-expanded"), "false");
  failure = 200;
  const invalidCall = page.waitForResponse(response => response.url().includes("cc-calls?call=r&") && response.status() === 200);
  await read.click();
  await invalidCall;
  await read.waitFor();
  await writeFile(join(pkg, "render-ready"), "");
  failure = 0;
  const rendered = page.locator(".cc-tool-rendered").filter({ hasText: /^Rendered by ccstyle: r( \(expanded\))?$/ });
  await rendered.filter({ hasText: "(expanded)" }).waitFor();
  await rendered.click();
  await rendered.filter({ hasNotText: "(expanded)" }).waitFor();
  assert.equal(await page.evaluate(() => window.nativeProcessSeen), false);

  // The settings UI disables a package by leaving its path with empty resource lists.
  await writeFile(settings, JSON.stringify({ packages: [{ source: pkg, extensions: [], skills: [], prompts: [], themes: [] }] }));
  assert.equal((await request(`${route}?enabled=1`)).status, 204);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.locator(".process-details").first().waitFor();
  await writeFile(settings, JSON.stringify({ packages: [{ source: pkg, extensions: ["index.mjs"] }] }));
  assert.deepEqual(await (await request(`${route}?enabled=1`)).json(), { enabled: true, rendererReady: true, styleMode: "compact", enableAgentSummary: true, enableWorkingMessage: true });
  await page.reload();
  await page.getByText("CCStyle regression fixture", { exact: true }).first().click();
  await reads.click();
  await rendered.waitFor();
  assert.equal(await page.evaluate(() => window.nativeProcessSeen), false);

  await mkdir(join(agentDir, "extensions"));
  await writeFile(join(agentDir, "extensions", "faux.js"), `
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
const model = fauxProvider({ provider: ${JSON.stringify(fauxProvider)}, models: [{ id: ${JSON.stringify(fauxModel)} }], tokensPerSecond: 100 });
const silent = () => fauxAssistantMessage([fauxText("Preparing a silent tool."), fauxToolCall("bash", { command: ${JSON.stringify('node -e "setTimeout(() => {}, 9000)"')} })], { stopReason: "toolUse" });
model.setResponses([
  silent(),
  fauxAssistantMessage([fauxText("Silent run completed.")]),
  silent(),
]);
export default function (pi) { pi.registerProvider(model.provider); }
`);
  const liveSession = await fetch(`${base}/api/agent/new`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ cwd: workspace, type: "prompt", message: "Run the silent tool", provider: fauxProvider, modelId: fauxModel }),
  });
  const created = await liveSession.json();
  assert.ok(liveSession.ok && created.success, JSON.stringify(created));
  assert.deepEqual(created.model, { provider: fauxProvider, modelId: fauxModel });
  await page.goto(`${base}/?session=${created.sessionId}`);
  const live = page.locator(".cc-batch-line").filter({ hasText: "setTimeout" });
  await live.locator(".cc-spin").waitFor();
  await live.getByText(/· [2-5]s/).waitFor();
  assert.equal(await page.locator(".message-assistant-model").count(), 0);
  assert.equal(await page.locator(".cc-working").count(), 0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await live.getByText(/· [2-9]s/).waitFor();
  await page.getByText("Silent run completed.", { exact: true }).waitFor();
  await summaries.filter({ hasText: /Ran for.*bash×1/ }).waitFor();
  const composer = page.locator("textarea").last();
  await composer.fill("Start a tool and then stop it");
  await composer.press("Enter");
  await live.locator(".cc-spin").waitFor();
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByText("Stopped", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("Stopped", { exact: true }).count(), 1);
  await live.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.nativeProcessSeen), false);
  console.log("PASS: compact history, renderer failures, patch files, and real silent-tool timing across reload");
} finally {
  await browser?.close();
  server?.kill();
  await exited;
  await rm(agentDir, { recursive: true, force: true });
}
