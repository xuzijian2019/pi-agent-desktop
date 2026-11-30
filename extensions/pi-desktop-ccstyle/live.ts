import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { recordWrite } from "./renderer.ts";

type LiveCall = {
  block: ToolCall;
  result: Pick<ToolResultMessage, "content" | "details" | "isError">;
  cwd: string;
  startedAt: number;
};

// Pi loads extensions and the Desktop route through separate module loaders in the same process.
const key = Symbol.for("pi-desktop-ccstyle.live.v1");
const shared = globalThis as typeof globalThis & { [key]?: Map<string, Map<string, LiveCall>> };
const sessions = shared[key] ??= new Map();

export function liveCall(session: string, id: string) {
  return sessions.get(session)?.get(id);
}

export function observeCalls(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "write" && typeof event.input?.path === "string") await recordWrite(event.toolCallId, ctx.cwd, event.input.path);
  });
  pi.on("tool_execution_start", (event, ctx) => {
    if (event.parentToolCallId) return;
    const session = ctx.sessionManager.getSessionId();
    const calls = sessions.get(session) ?? new Map<string, LiveCall>();
    calls.set(event.toolCallId, {
      block: { type: "toolCall", id: event.toolCallId, name: event.toolName, arguments: event.args },
      result: { content: [], isError: false }, cwd: ctx.cwd, startedAt: Date.now(),
    });
    sessions.set(session, calls);
  });
  pi.on("tool_execution_update", (event, ctx) => {
    const call = liveCall(ctx.sessionManager.getSessionId(), event.toolCallId);
    if (call && event.partialResult) call.result = event.partialResult;
  });
  pi.on("tool_execution_end", (event, ctx) => {
    const session = ctx.sessionManager.getSessionId();
    const calls = sessions.get(session);
    calls?.delete(event.toolCallId);
    if (!calls?.size) sessions.delete(session);
  });
  pi.on("agent_end", (_event, ctx) => { sessions.delete(ctx.sessionManager.getSessionId()); });
  pi.on("session_shutdown", (_event, ctx) => { sessions.delete(ctx.sessionManager.getSessionId()); });
}
