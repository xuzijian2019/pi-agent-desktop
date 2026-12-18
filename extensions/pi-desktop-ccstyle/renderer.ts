import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import { createCcstyleTool } from "pi-cc-extensions/extensions/renderer/tool/ccstyle-tool.ts";
import { renderExpandedToolResult } from "pi-cc-extensions/extensions/renderer/tool/tool-io.ts";
import { expandedBodyComponent, insetComponent } from "pi-cc-extensions/extensions/renderer/tool/result.ts";
import { renderRichToolResult } from "pi-cc-extensions/extensions/renderer/tool/diff/index.ts";
import { config, getToolDisplayConfig } from "pi-cc-extensions/extensions/config/config.ts";
import { setToolVisualState } from "pi-cc-extensions/extensions/renderer/tool/tool-state.ts";
import { MAX_COMPARABLE_WRITE_BYTES, WriteExecutionMetadataStore, type WriteExecutionMeta } from "pi-cc-extensions/extensions/renderer/tool/diff/write-execution.ts";
import { countWriteDiffStats } from "pi-cc-extensions/extensions/renderer/tool/diff/diff-write-render.ts";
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

type TurnFile = { path: string; added?: number; removed?: number; created?: boolean };

/** Files a turn's successful write/edit calls changed. Counts are left out when any call's change is unknown. */
export function turnFiles(ids: string[], calls: Map<string, Call>, cwd: string): TurnFile[] {
  const files = new Map<string, TurnFile & { known: boolean }>();
  for (const id of ids) {
    const call = calls.get(id);
    const args = call?.block.arguments as Record<string, unknown> | undefined;
    const target = args?.path ?? args?.file_path;
    if (!call?.result || call.result.isError || typeof target !== "string" || !["write", "edit"].includes(call.block.name)) continue;
    const path = resolve(cwd, target);
    const meta = call.block.name === "write" ? metadata.get(id) : undefined;
    const stats = call.block.name === "write"
      ? countWriteDiffStats(args?.content as string | undefined, meta?.previousContent, meta?.fileExistedBeforeWrite)
      : editStats(call.result.details);
    const file = files.get(path) ?? { path, added: 0, removed: 0, known: true, created: meta ? !meta.fileExistedBeforeWrite : undefined };
    file.known &&= Boolean(stats);
    file.added = (file.added ?? 0) + (stats?.added ?? 0);
    file.removed = (file.removed ?? 0) + (stats?.removed ?? 0);
    files.set(path, file);
  }
  return [...files.values()].map(({ known, ...file }) => known ? file : { path: file.path, created: file.created });
}

function editStats(details: unknown) {
  const diff = (details as { diff?: unknown } | undefined)?.diff;
  if (typeof diff !== "string") return undefined;
  const stats = { added: 0, removed: 0 };
  for (const line of diff.split(/\r?\n/)) {
    if (/^\+\s*\d+ /.test(line)) stats.added++;
    else if (/^-\s*\d+ /.test(line)) stats.removed++;
  }
  return stats;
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
  // Compact mode draws edit/write with the same rich diff as mode on (the CLI's paintCompactEditWrite).
  if (!live && !ctx.isError && config.mode !== "off" && (block.name === "edit" || block.name === "write")) {
    const rich = renderRichToolResult(block.name, result, { expanded, isPartial: false, isHovered: () => false },
      theme, ctx, metadata, getToolDisplayConfig);
    if (rich) return [...header, ...(expanded ? expandedBodyComponent(rich) : insetComponent(rich)).render(width)];
  }
  const body = renderer.renderResult(result, { expanded, isPartial: live }, theme, ctx);
  return [...header, ...(body?.render(width) ?? [])];
}
