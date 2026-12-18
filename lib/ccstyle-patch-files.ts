import { isApplyPatchToolName } from "./tool-names";
import { extractTurnWrittenFiles, type WrittenFile } from "./turn-written-files";
import type { ToolCallContent, ToolResultMessage } from "./types";

const cachedPatches = new WeakMap<ToolCallContent, { result: ToolResultMessage; cwd?: string; files: WrittenFile[] }>();

export function ccstylePatchFiles(calls: ToolCallContent[], results: Map<string, ToolResultMessage>, cwd?: string) {
  const byPath = new Map<string, WrittenFile>();
  for (const call of calls) {
    if (!isApplyPatchToolName(call.toolName)) continue;
    const result = results.get(call.toolCallId);
    if (!result) continue;
    let cached = cachedPatches.get(call);
    if (!cached || cached.result !== result || cached.cwd !== cwd) {
      cached = { result, cwd, files: extractTurnWrittenFiles([call], results, cwd) };
      cachedPatches.set(call, cached);
    }
    for (const file of cached.files) {
      const prior = byPath.get(file.filePath);
      if (!prior) byPath.set(file.filePath, file);
      else byPath.set(file.filePath, {
        filePath: file.filePath,
        added: prior.added !== undefined && file.added !== undefined ? prior.added + file.added : undefined,
        removed: prior.removed !== undefined && file.removed !== undefined ? prior.removed + file.removed : undefined,
      });
    }
  }
  return [...byPath.values()];
}
