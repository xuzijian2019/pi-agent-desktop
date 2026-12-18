"use client";

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { AgentMessage, ToolCallContent, ToolResultMessage } from "@/lib/types";
import { codemodeCalls, codemodeScriptPreview } from "@/lib/codemode-view";
import { groupToolSteps, stepKind } from "@/lib/tool-step-groups";
import { getToolPreview } from "./MessageView";
import { ExpandedCallGroup, label, useCcStepThinking } from "./OptionalCallView";
import { useCcstyleRendererReady } from "@/hooks/useCcstyleMode";
import { useNow } from "./CcWorkingLine";

type Item = { idx: number; message: AgentMessage; node: () => ReactNode };
type Results = ReadonlyMap<string, ToolResultMessage>;

function callsIn(item: Item) {
  return item.message.role === "assistant" ? item.message.content.filter(block => block.type === "toolCall") : [];
}

function kind(item: Item) {
  if (callsIn(item).some(call => ["edit", "write", "apply_patch"].includes(call.toolName))) return "other";
  return stepKind(item.message);
}

// When each executing call was first seen, so a remount keeps counting (a reload restarts it).
const firstSeen = new Map<string, number>();

function formatDuration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function thoughtsIn(item: Item) {
  return item.message.role === "assistant"
    // A saved step carries only a preview (`deferred`); expanding the group loads the full text.
    ? item.message.content.flatMap(block => block.type === "thinking" && block.thinking.trim()
      ? [block.thinking.trim() + (block.deferred ? " …" : "")] : []) : [];
}

function callPreview(call: ToolCallContent, result?: ToolResultMessage) {
  if (call.toolName !== "codemode") return getToolPreview(call);
  const details = result?.details ?? (result as (ToolResultMessage & { nestedCalls?: unknown }) | undefined)?.nestedCalls;
  const { calls, omitted } = codemodeCalls(details);
  if (!calls.length) return typeof call.input?.code === "string" ? codemodeScriptPreview(call.input.code) : "";
  const total = calls.length + omitted;
  const running = calls.filter(child => child.status === "running").length;
  const failed = calls.filter(child => child.status === "error").length;
  return [running ? `${running} call${running === 1 ? "" : "s"} running` : `${total} call${total === 1 ? "" : "s"}`,
    running && total > running ? `${total - running} done` : "", failed ? `${failed} failed` : ""].filter(Boolean).join(" · ");
}

function MultipleTools({ calls, thoughts, results, active, live, reveal, register, children }: {
  calls: ToolCallContent[]; thoughts: string[]; results: Results; active: Results; live: boolean; reveal: boolean;
  register: (element: HTMLDivElement | null) => void; children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { if (reveal) setExpanded(true); }, [reveal]);
  const open = expanded || reveal;
  const showThoughts = useCcStepThinking();
  const names = new Map<string, number>();
  const settled = (call: ToolCallContent) => {
    const result = results.get(call.toolCallId);
    return result === active.get(call.toolCallId) ? undefined : result;
  };
  let done = 0, failed = 0, pending = 0;
  for (const call of calls) {
    names.set(call.toolName, (names.get(call.toolName) ?? 0) + 1);
    const result = settled(call);
    if (!result) pending++;
    else if (result.isError) failed++;
    else done++;
  }
  const now = useNow(1000, live);
  return <div className="cc-batch" ref={open ? undefined : register}>
    {!open && showThoughts && thoughts.map((text, i) => <div className="cc-thought" key={i}>{text}</div>)}
    <button className="cc-batch-toggle" type="button" aria-expanded={open} onClick={() => setExpanded(!open)}>
      <span aria-hidden="true" className={failed ? "cc-bad" : pending ? "" : "cc-ok"}>●</span>{" "}
      <strong>Multiple Tools: </strong>
      {pending > 0 && <>{pending} {live ? "running" : "interrupted"} · </>}
      {done > 0 && <><b className="cc-ok">{done}</b> done · </>}
      {failed > 0 && <><b className="cc-bad">{failed}</b> failed · </>}
      {[...names].map(([name, count]) => `${label(name)}×${count}`).join(", ")} · {open ? "show less" : "click to show more"}
      {!open && calls.map((call, i) => {
        const result = settled(call);
        // Only a call the stream reports executing counts up; one that ended waits for its saved result.
        const running = !result && live && active.has(call.toolCallId);
        let started = firstSeen.get(call.toolCallId);
        if (running && started === undefined) firstSeen.set(call.toolCallId, started = now);
        const duration = result ? result.durationMs : running && started !== undefined ? now - started : undefined;
        return <span className="cc-batch-line" key={call.toolCallId}>
          <span aria-hidden="true">{i + 1 === calls.length ? "└" : "├"} </span>
          <span className={result ? result.isError ? "cc-bad" : "cc-ok" : live ? "cc-spin" : ""}>{result ? result.isError ? "✗" : "✓" : live ? "⋮" : "–"}</span>{" "}
          <strong>{label(call.toolName)}</strong> <span className="cc-call-args">{callPreview(call, results.get(call.toolCallId))}</span>
          {duration !== undefined && (!result || ["bash", "powershell"].includes(call.toolName)) && <span> · {formatDuration(duration)}</span>}
        </span>;
      })}
    </button>
    {open && <ExpandedCallGroup.Provider value>{children()}</ExpandedCallGroup.Provider>}
  </div>;
}

type TurnFile = { path: string; added?: number; removed?: number; created?: boolean };
type Summary = { segments: { text: string; tone: string }[]; duration: string; done: string; aborted: boolean; files?: TurnFile[] };

function baseName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

/** The CLI's turn summary; when the turn changed files it opens a list of them (Desktop's file card, folded in). */
export function CcTurnFooter({ session, anchor, last, onOpenFile }: {
  session: string; anchor: string; last: string; onOpenFile?: (path: string) => void;
}) {
  const rendererReady = useCcstyleRendererReady();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!rendererReady) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ anchor, summary: last });
    fetch(`/api/sessions/${encodeURIComponent(session)}/cc-calls?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(r => r.ok && r.status !== 204 ? r.json() : null)
      .then(value => { if (!controller.signal.aborted) setSummary(value); })
      .catch(() => { if (!controller.signal.aborted) setSummary(null); });
    return () => controller.abort();
  }, [session, anchor, last, rendererReady]);
  if (!rendererReady || !summary?.segments?.length) return null;
  const files = summary.files ?? [];
  const line = <>{summary.segments.map(({ text, tone }, index) => <span key={index}>
    {index > 0 && ", "}{text.split(/(\d+)/).map((part, i) => i % 2
      ? <b key={i} className={tone === "failed" ? "cc-bad" : "cc-ok"}>{part}</b> : part)}
  </span>)}{summary.duration && ` · ${summary.duration}`}{summary.done && ` · done ${summary.done}`}</>;
  return <div className="cc-turn-end">
    {summary.aborted && <div className="cc-bad cc-aborted">Operation aborted</div>}
    {files.length ? <button type="button" className="cc-turn-summary cc-turn-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      {line} · {open ? "hide files" : "click to show files"}
    </button> : <div className="cc-turn-summary">{line}</div>}
    {open && <div className="cc-turn-files">{files.map((file, i) => <button type="button" key={file.path} title={file.path} onClick={() => onOpenFile?.(file.path)}>
      <span aria-hidden="true">{i + 1 === files.length ? "└" : "├"} </span><strong>{baseName(file.path)}</strong>
      {file.added !== undefined && <> <span className="cc-ok">+{file.added}</span> <span className="cc-bad">-{file.removed ?? 0}</span></>}
      {file.created !== undefined && <span> · {file.created ? "created" : "updated"}</span>}
    </button>)}</div>}
  </div>;
}

export function renderCcSteps(items: Item[], results: Results, active: Results, live: boolean,
  searchIndex: number, keyFor: (idx: number) => string | number, register: (idx: number, el: HTMLDivElement | null) => void): ReactNode[] {
  return groupToolSteps(items, kind).map(segment => {
    const members = segment.kind === "group" ? segment.items : [segment.item];
    const calls = members.flatMap(callsIn);
    if (segment.kind === "single" && (calls.length < 2 || kind(segment.item) !== "tool")) return segment.item.node();
    return <MultipleTools key={`cc-group-${keyFor(members[0].idx)}`} calls={calls} thoughts={members.flatMap(thoughtsIn)} results={results} active={active} live={live}
      reveal={members.some(item => item.idx === searchIndex)}
      register={el => { for (const item of members) register(item.idx, el); }}>
      {() => members.map(item => item.node())}
    </MultipleTools>;
  });
}
