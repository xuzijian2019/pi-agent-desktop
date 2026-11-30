import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import { createCcstyleTool } from "pi-cc-extensions/extensions/renderer/tool/ccstyle-tool.ts";
import { renderExpandedToolResult } from "pi-cc-extensions/extensions/renderer/tool/tool-io.ts";
import { setToolVisualState } from "pi-cc-extensions/extensions/renderer/tool/tool-state.ts";
import { MAX_COMPARABLE_WRITE_BYTES, WriteExecutionMetadataStore, type WriteExecutionMeta } from "pi-cc-extensions/extensions/renderer/tool/diff/write-execution.ts";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

// Pi's extension loader and the Desktop route load this file separately; both must see one store.
const storeKey = Symbol.for("pi-desktop-ccstyle.writes.v1");
const shared = globalThis as typeof globalThis & { [storeKey]?: WriteExecutionMetadataStore };
const metadata = shared[storeKey] ??= new WriteExecutionMetadataStore();

/** What the CLI records before a write runs, so its diff can say created or overwritten. Kept in memory, as in the CLI. */
export async function recordWrite(toolCallId: string, cwd: string, path: string) {
  const file = resolve(cwd, path);
  let meta: WriteExecutionMeta;
  try {
    const info = await lstat(file);
    meta = !info.isFile() ? { fileExistedBeforeWrite: true, diffUnavailableReason: "previous path is not a regular file" }
      : info.size > MAX_COMPARABLE_WRITE_BYTES ? { fileExistedBeforeWrite: true, diffUnavailableReason: `previous file exceeds ${MAX_COMPARABLE_WRITE_BYTES} bytes` }
      : { fileExistedBeforeWrite: true, previousContent: new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file)) };
  } catch (error) {
    meta = (error as NodeJS.ErrnoException)?.code === "ENOENT" ? { fileExistedBeforeWrite: false }
      : { fileExistedBeforeWrite: true, diffUnavailableReason: "previous file is not comparable UTF-8 text" };
  }
  metadata.set(toolCallId, meta);
}

type Call = { block: ToolCall; result?: Pick<ToolResultMessage, "content" | "details" | "isError" | "durationMs"> };

export function collectCalls(entries: Iterable<SessionEntry>) {
  const calls = new Map<string, Call>();
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type === "toolCall") calls.set(block.id, { block, result: undefined });
      }
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      if (call) call.result = message;
    }
  }
  return calls;
}

export function draw(call: Call, theme: Theme, cwd: string, width: number, expanded: boolean, startedAt?: number): string[] {
  const { block, result } = call;
  if (!result) return [`… ${block.name}`];
  const renderer = createCcstyleTool({ name: block.name }, metadata, block.name);
  const live = startedAt !== undefined;
  const ctx = {
    args: block.arguments ?? {}, toolCallId: block.id, cwd, state: live ? { ccstyleShellStartedAt: startedAt } : {}, expanded,
    executionStarted: live, argsComplete: true, isPartial: live, showImages: false,
    isError: Boolean(result.isError), durationMs: result.durationMs, result, outputPad: 0,
    keyText: () => "Enter", keyHint: (_key: string, label: string) => `Enter ${label}`, invalidate() {},
  };
  setToolVisualState(ctx, live ? "pending" : ctx.isError ? "error" : "success");
  const title = renderer.renderCall(ctx.args, theme, ctx);
  const header: string[] = title?.render(width) ?? [];
  // Without the pre-write record (a write from before this process) keep the plain count.
  if (block.name === "write" && !live && !ctx.isError && typeof ctx.args.content === "string" && !metadata.get(block.id)) {
    const content = ctx.args.content;
    const count = content ? content.replace(/\r?\n$/, "").split("\n").length : 0;
    const summary = `${count} ${count === 1 ? "line" : "lines"} written`;
    if (!expanded) return [...header, theme.fg("dim", `   ↳ ${summary} · click to show more`)];
    const output = result.content.flatMap(item => item.type === "text" ? [item.text] : []).join("\n");
    return [...header, ...renderExpandedToolResult(output, theme, false, undefined, ctx.args, ctx, true).render(width)];
  }
  const body = renderer.renderResult(result, { expanded, isPartial: live }, theme, ctx);
  return [...header, ...(body?.render(width) ?? [])];
}
