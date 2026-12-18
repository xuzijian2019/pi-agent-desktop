"use client";

import { Fragment, useLayoutEffect, useState, type ReactNode } from "react";
import { getAssistantErrorMessage, isAssistantAborted, isAssistantTruncated } from "@/lib/message-display";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "@/lib/tool-names";
import type { AgentMessage, AssistantContentBlock, ToolCallContent, ToolResultMessage } from "@/lib/types";
import { CcToolActivity, ExpandedCallGroup, label } from "./OptionalCallView";
import { formatElapsed, useNow } from "./CcWorkingLine";
import { getToolPreview } from "./MessageView";

type Results = ReadonlyMap<string, ToolResultMessage>;
type RunningTools = ReadonlyMap<string, number>;
export const NO_RUNNING_TOOLS: RunningTools = new Map();
type RenderSlice = { blocks: AssistantContentBlock[]; detail?: boolean; suppressAbort?: boolean; avoidRef?: boolean };
export type CompactItem = { idx: number; key?: string | number; message: AgentMessage; render: (slice?: RenderSlice) => ReactNode; streaming?: boolean };

function separate(call: ToolCallContent, result?: ToolResultMessage) {
  const name = call.toolName.toLowerCase();
  return Boolean(result?.isError) || isEditToolName(name) || isWriteToolName(name) || isApplyPatchToolName(name)
    || name === "ask_user_question" || name.endsWith("_ask_user_question");
}

export function planCompactTurn(items: CompactItem[], results: Results, partial: Results) {
  let shownAbort = false;
  const calls = new Map<string, ToolCallContent>();
  const rows = items.map(item => {
    const { message, streaming: isStreaming } = item;
    if (message.role !== "assistant") return { item };
    const options = { isStreaming };
    const aborted = isAssistantAborted(message, options);
    const suppressAbort = aborted && shownAbort;
    shownAbort ||= aborted;
    const status = (!suppressAbort && aborted) || isAssistantTruncated(message, options) || getAssistantErrorMessage(message, options);
    const ordinary = message.content.filter((block): block is ToolCallContent => {
      if (block.type !== "toolCall") return false;
      const result = results.get(block.toolCallId);
      return !separate(block, result === partial.get(block.toolCallId) ? undefined : result);
    });
    const hasTools = message.content.some(block => block.type === "toolCall");
    for (const call of ordinary) calls.set(call.toolCallId, call);
    const hiddenCalls = new Set<AssistantContentBlock>(ordinary);
    const details: AssistantContentBlock[] = [];
    const visible: AssistantContentBlock[] = [];
    for (const block of message.content) {
      ((hasTools && block.type === "thinking") || hiddenCalls.has(block) ? details : visible).push(block);
    }
    return { item, visible: details.length ? visible : message.content, details, suppressAbort, show: Boolean(visible.length || status) };
  });
  return { calls: [...calls.values()], rows };
}

export function compactCounts(calls: ToolCallContent[]) {
  const counts = new Map<string, number>();
  const readPaths = new Set<unknown>();
  for (const call of calls) {
    const name = call.toolName.toLowerCase();
    const path = call.input?.path ?? call.input?.file_path;
    if (name === "read" && typeof path === "string" && path) {
      if (readPaths.has(path)) continue;
      readPaths.add(path);
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => `${name}×${count}`).join(", ");
}

function CompactSummary({ calls, results, partial, running, live, tokens, startedAt, endedAt, open, toggle }: {
  calls: ToolCallContent[]; results: Results; partial: Results; running: RunningTools;
  live: boolean; tokens: number; startedAt?: number; endedAt?: number; open: boolean; toggle: () => void;
}) {
  const now = useNow(1000, live);
  const latest = calls.findLast(call => running.has(call.toolCallId)) ?? calls.at(-1);
  const started = latest && running.get(latest.toolCallId);
  const result = latest && results.get(latest.toolCallId);
  const completed = result && latest && result !== partial.get(latest.toolCallId) ? result : undefined;
  const end = live ? now : endedAt;
  const age = startedAt !== undefined && end !== undefined ? formatElapsed(end - startedAt) : undefined;
  const summary = live ? `Running…${age ? ` · ${age}` : ""}` : age ? `Ran for ${age}` : "Ran";
  return <>
    <button type="button" className="cc-batch-toggle cc-compact-summary" aria-expanded={open} onClick={toggle}>
      <span>{summary} · {compactCounts(calls)}{live && tokens > 0 && ` · ↓ ${tokens.toLocaleString()} tokens`}</span>
      <span> · {open ? "show less" : "click to show more"}</span>
    </button>
    {live && !open && latest && <div className="cc-batch-line">
      <span aria-hidden="true" className={started !== undefined ? "cc-spin" : completed ? "cc-ok" : undefined}>{started !== undefined ? "⋮" : completed ? "✓" : "·"}</span>
      <strong>{label(latest.toolName)}</strong> <span className="cc-call-args">{getToolPreview(latest)}</span>
      {started !== undefined && <span> · {formatElapsed(now - started)}</span>}
    </div>}
  </>;
}

export function CcCompactTurn({ items, results, partial, running, live, tokens, emptyLiveStatus, revealIndex, searchBlock, register, footer }: {
  items: CompactItem[]; results: Results; partial: Results; running: RunningTools; live: boolean;
  tokens: number; emptyLiveStatus?: ReactNode; revealIndex: number; searchBlock?: AssistantContentBlock; register: (idx: number, el: HTMLDivElement | null) => void;
  footer?: ReactNode;
}) {
  const { calls, rows } = planCompactTurn(items, results, partial);
  const detailRows = rows.filter(row => row.details?.length);
  const reveal = detailRows.some(({ item, details, show }) => item.idx === revealIndex && (searchBlock ? details?.includes(searchBlock) : !show));
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { if (reveal) setExpanded(true); }, [reveal]);
  const open = expanded || reveal;
  const startedAt = items[0]?.message.timestamp;
  const endedAt = items.reduce<number | undefined>((latest, { message }) => {
    if (message.role !== "assistant" && message.role !== "toolResult") return latest;
    if (typeof message.timestamp !== "number") return latest;
    return Math.max(latest ?? 0, message.timestamp + (message.role === "assistant" ? message.durationMs ?? 0 : 0));
  }, undefined);
  return <CcToolActivity.Provider value={running}>
    {rows.map(({ item, show, visible, details, suppressAbort }) => <Fragment key={item.key ?? item.idx}>
      {!visible ? item.render() : show && item.render({ blocks: visible, suppressAbort })}
      {open && details?.length ? <div className="cc-compact-detail">
        <ExpandedCallGroup.Provider value>{item.render({ blocks: details, detail: true, avoidRef: show })}</ExpandedCallGroup.Provider>
      </div> : null}
    </Fragment>)}
    {calls.length > 0 ? <div className="cc-batch" ref={open ? undefined : el => {
      for (const row of detailRows) if (!row.show) register(row.item.idx, el);
    }}>
      <CompactSummary calls={calls} results={results} partial={partial} running={running} live={live} tokens={tokens}
        startedAt={startedAt} endedAt={endedAt} open={open} toggle={() => setExpanded(!open)} />
    </div> : emptyLiveStatus}
    {footer}
  </CcToolActivity.Provider>;
}
