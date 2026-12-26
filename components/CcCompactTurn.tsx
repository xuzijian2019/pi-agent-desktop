"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { getAssistantErrorMessage, isAssistantAborted, isAssistantTruncated, isEmptyThinkingBlock } from "@/lib/message-display";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "@/lib/tool-names";
import type { AgentMessage, AssistantContentBlock, ToolCallContent, ToolResultMessage } from "@/lib/types";
import { CcToolActivity, label, useCcStepThinking } from "./OptionalCallView";
import { formatElapsed, useNow } from "./CcWorkingLine";
import { getToolPreview } from "./MessageView";
import { CcChevron, keepHeaderInView, revealExpandedRegion } from "./cc-disclosure";

type Results = ReadonlyMap<string, ToolResultMessage>;
type RunningTools = ReadonlyMap<string, number>;
export const NO_RUNNING_TOOLS: RunningTools = new Map();
type RenderSlice = { blocks: AssistantContentBlock[]; detail?: boolean; suppressAbort?: boolean; avoidRef?: boolean };
export type CompactItem = { idx: number; key?: string | number; message: AgentMessage; render: (slice?: RenderSlice) => ReactNode; streaming?: boolean };

function isEmptyTextBlock(block: AssistantContentBlock) {
  return block.type === "text" && !block.text.trim();
}

function isNonGroupableTool(call: ToolCallContent) {
  const name = call.toolName.toLowerCase();
  return isEditToolName(name) || isWriteToolName(name) || isApplyPatchToolName(name);
}

function separate(call: ToolCallContent, result?: ToolResultMessage) {
  const name = call.toolName.toLowerCase();
  return Boolean(result?.isError) || isNonGroupableTool(call)
    || name === "ask_user_question" || name.endsWith("_ask_user_question");
}

function toolCountsLabel(calls: ToolCallContent[], humanize = false) {
  const counts = new Map<string, number>();
  const readPaths = new Set<unknown>();
  for (const call of calls) {
    const name = call.toolName.toLowerCase();
    const path = call.input?.path ?? call.input?.file_path;
    if (!humanize && name === "read" && typeof path === "string" && path) {
      if (readPaths.has(path)) continue;
      readPaths.add(path);
    }
    const key = humanize ? label(call.toolName) : name;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => `${name}×${count}`).join(", ");
}

export function compactCounts(calls: ToolCallContent[]) {
  return toolCountsLabel(calls, false);
}

export type DefaultTurnNode =
  | { kind: "item"; item: CompactItem }
  | { kind: "slice"; item: CompactItem; blocks: AssistantContentBlock[]; suppressAbort: boolean; avoidRef: boolean }
  | { kind: "group"; entries: { item: CompactItem; block: ToolCallContent; suppressAbort: boolean }[] };

export function planDefaultTurn(items: CompactItem[], options?: { showStepThinking?: boolean; searchBlock?: AssistantContentBlock }) {
  const showStepThinking = options?.showStepThinking ?? true;
  const searchBlock = options?.searchBlock;
  let shownAbort = false;
  const nodes: DefaultTurnNode[] = [];
  let pendingGroup: { item: CompactItem; block: ToolCallContent; suppressAbort: boolean }[] = [];

  const flushGroup = () => {
    if (pendingGroup.length === 0) return;
    if (pendingGroup.length === 1) {
      const only = pendingGroup[0];
      nodes.push({ kind: "slice", item: only.item, blocks: [only.block], suppressAbort: only.suppressAbort, avoidRef: false });
    } else {
      nodes.push({ kind: "group", entries: pendingGroup });
    }
    pendingGroup = [];
  };

  for (const item of items) {
    const { message, streaming: isStreaming } = item;
    if (message.role === "toolResult") continue;
    if (message.role !== "assistant") {
      flushGroup();
      nodes.push({ kind: "item", item });
      continue;
    }
    const displayOptions = { isStreaming };
    const aborted = isAssistantAborted(message, displayOptions);
    const suppressAbort = aborted && shownAbort;
    shownAbort ||= aborted;
    const status = (!suppressAbort && aborted) || isAssistantTruncated(message, displayOptions) || getAssistantErrorMessage(message, displayOptions);
    const hasTools = message.content.some(block => block.type === "toolCall");
    let emittedForItem = false;
    let sliceBlocks: AssistantContentBlock[] = [];

    const flushSlice = () => {
      if (sliceBlocks.length === 0) return;
      nodes.push({ kind: "slice", item, blocks: sliceBlocks, suppressAbort, avoidRef: emittedForItem });
      emittedForItem = true;
      sliceBlocks = [];
    };

    for (const block of message.content) {
      if (isEmptyTextBlock(block) || Boolean(isEmptyThinkingBlock(block, displayOptions))) continue;
      if (block.type === "thinking" && hasTools && !showStepThinking && block !== searchBlock) continue;
      if (block.type === "toolCall" && !isNonGroupableTool(block)) {
        flushSlice();
        pendingGroup.push({ item, block, suppressAbort });
      } else {
        flushGroup();
        sliceBlocks.push(block);
      }
    }
    flushSlice();
    if (!emittedForItem && status) {
      flushGroup();
      nodes.push({ kind: "slice", item, blocks: [], suppressAbort, avoidRef: false });
    }
  }
  flushGroup();
  return nodes;
}

function CcToolGroup({ entries, results, partial, running, live, revealIndex, searchBlock, register }: {
  entries: { item: CompactItem; block: ToolCallContent; suppressAbort: boolean }[];
  results: Results; partial: Results; running: RunningTools; live: boolean;
  revealIndex: number; searchBlock?: AssistantContentBlock; register: (idx: number, el: HTMLDivElement | null) => void;
}) {
  const now = useNow(1000, live);
  const reveal = entries.some(({ item, block }) => item.idx === revealIndex && (!searchBlock || searchBlock === block));
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { if (reveal) setExpanded(true); }, [reveal]);
  const open = expanded || reveal;
  const headerRef = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const userOpenedRef = useRef(false);

  useEffect(() => {
    if (!open || !userOpenedRef.current) return;
    userOpenedRef.current = false;
    const frame = requestAnimationFrame(() => revealExpandedRegion(headerRef.current, detailRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const toggle = () => {
    userOpenedRef.current = !open;
    setExpanded(!open);
  };
  const collapseFromBottom = () => {
    setExpanded(false);
    requestAnimationFrame(() => keepHeaderInView(headerRef.current));
  };

  let doneCount = 0;
  let failedCount = 0;
  let runningCount = 0;
  let latestRunning: ToolCallContent | undefined;
  for (const { block } of entries) {
    const isExec = running.has(block.toolCallId);
    const result = results.get(block.toolCallId);
    const completed = result && result !== partial.get(block.toolCallId) ? result : undefined;
    if (isExec || (!completed && live)) {
      runningCount++;
      latestRunning = block;
    } else if (completed?.isError) {
      failedCount++;
    } else if (completed) {
      doneCount++;
    }
  }

  const calls = entries.map(entry => entry.block);
  const uniqueNames = new Set(calls.map(call => call.toolName.toLowerCase()));
  const title = uniqueNames.size === 1 ? label(calls[0].toolName) : "Multiple Tools";
  const statusParts: string[] = [];
  if (runningCount > 0) statusParts.push(`${runningCount} running`);
  if (doneCount > 0) statusParts.push(`${doneCount} done`);
  if (failedCount > 0) statusParts.push(`${failedCount} failed`);
  if (statusParts.length === 0) statusParts.push(`${calls.length} calls`);
  const counts = uniqueNames.size > 1 ? ` · ${toolCountsLabel(calls, true)}` : "";
  const dotClass = runningCount > 0 ? "cc-spin" : failedCount > 0 ? "cc-bad" : "cc-ok";
  const runningStarted = latestRunning && running.get(latestRunning.toolCallId);

  return <div className="cc-batch cc-tool-group" ref={open ? undefined : el => {
    for (const { item } of entries) register(item.idx, el);
  }}>
    <button ref={headerRef} type="button" className="cc-batch-toggle cc-compact-summary" aria-expanded={open} onClick={toggle}>
      <span className="cc-summary-text">
        <span aria-hidden="true" className={dotClass}>●</span>{" "}
        <strong>{title}</strong>: {statusParts.join(" · ")}{counts}
      </span>
      <span className="cc-toggle-pill">{open ? "Show less" : "Show more"} <CcChevron /></span>
    </button>
    {live && !open && latestRunning && <div className="cc-batch-line">
      <span aria-hidden="true" className={runningStarted !== undefined ? "cc-spin" : undefined}>{runningStarted !== undefined ? "⋮" : "·"}</span>
      <strong>{label(latestRunning.toolName)}</strong> <span className="cc-call-args">{getToolPreview(latestRunning)}</span>
      {runningStarted !== undefined && <span> · {formatElapsed(now - runningStarted)}</span>}
    </div>}
    {open && <div ref={detailRef} className="cc-compact-detail">
      {entries.map(({ item, block, suppressAbort }) => (
        <Fragment key={`${item.key ?? item.idx}-${block.toolCallId}`}>
          {item.render({ blocks: [block], detail: true, suppressAbort, avoidRef: false })}
        </Fragment>
      ))}
      {entries.length > 2 && <button type="button" className="cc-collapse-bar" aria-expanded="true" onClick={collapseFromBottom}>
        Show less <CcChevron />
      </button>}
    </div>}
  </div>;
}

export function CcDefaultTurn({ items, results, partial, running, live, liveStatus, revealIndex, searchBlock, register, footer }: {
  items: CompactItem[]; results: Results; partial: Results; running: RunningTools; live: boolean;
  liveStatus?: ReactNode; revealIndex: number; searchBlock?: AssistantContentBlock; register: (idx: number, el: HTMLDivElement | null) => void;
  footer?: ReactNode;
}) {
  const showStepThinking = useCcStepThinking();
  const nodes = planDefaultTurn(items, { showStepThinking, searchBlock });
  return <CcToolActivity.Provider value={running}>
    {nodes.map((node, index) => {
      if (node.kind === "item") return <Fragment key={node.item.key ?? node.item.idx}>{node.item.render()}</Fragment>;
      if (node.kind === "slice") {
        return <Fragment key={`${node.item.key ?? node.item.idx}-slice-${index}`}>
          {node.item.render({ blocks: node.blocks, suppressAbort: node.suppressAbort, avoidRef: node.avoidRef })}
        </Fragment>;
      }
      return <CcToolGroup key={`cc-group-${node.entries[0].item.key ?? node.entries[0].item.idx}-${node.entries[0].block.toolCallId}`}
        entries={node.entries} results={results} partial={partial} running={running} live={live}
        revealIndex={revealIndex} searchBlock={searchBlock} register={register} />;
    })}
    {live && liveStatus}
    {footer}
  </CcToolActivity.Provider>;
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
      if (isEmptyTextBlock(block) || Boolean(isEmptyThinkingBlock(block, options))) continue;
      ((hasTools && block.type === "thinking") || hiddenCalls.has(block) ? details : visible).push(block);
    }
    return { item, visible, details, suppressAbort, show: Boolean(visible.length || status) };
  });
  return { calls: [...calls.values()], rows };
}

function CompactSummary({ calls, results, partial, running, live, tokens, startedAt, endedAt, open, toggle, buttonRef }: {
  calls: ToolCallContent[]; results: Results; partial: Results; running: RunningTools;
  live: boolean; tokens: number; startedAt?: number; endedAt?: number; open: boolean; toggle: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const now = useNow(1000, live);
  const latest = calls.findLast(call => running.has(call.toolCallId)) ?? calls.at(-1);
  const started = latest && running.get(latest.toolCallId);
  const result = latest && results.get(latest.toolCallId);
  const completed = result && latest && result !== partial.get(latest.toolCallId) ? result : undefined;
  const end = live ? now : endedAt;
  const age = startedAt !== undefined && end !== undefined ? formatElapsed(end - startedAt) : undefined;
  const summary = live ? `Running…${age ? ` · ${age}` : ""}` : age ? `Ran for ${age}` : "Ran";
  const detailLabel = calls.length > 0 ? compactCounts(calls) : "thinking";
  return <>
    <button ref={buttonRef} type="button" className="cc-batch-toggle cc-compact-summary" aria-expanded={open} onClick={toggle}>
      <span className="cc-summary-text">{summary} · {detailLabel}{live && tokens > 0 && ` · ↓ ${tokens.toLocaleString()} tokens`}</span>
      <span className="cc-toggle-pill">{open ? "Show less" : "Show more"} <CcChevron /></span>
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
  const headerRef = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const userOpenedRef = useRef(false);

  useEffect(() => {
    if (!open || !userOpenedRef.current) return;
    userOpenedRef.current = false;
    const frame = requestAnimationFrame(() => revealExpandedRegion(headerRef.current, detailRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const toggle = () => {
    userOpenedRef.current = !open;
    setExpanded(!open);
  };
  const collapseFromBottom = () => {
    setExpanded(false);
    requestAnimationFrame(() => keepHeaderInView(headerRef.current));
  };
  const startedAt = items[0]?.message.timestamp;
  const endedAt = items.reduce<number | undefined>((latest, { message }) => {
    if (message.role !== "assistant" && message.role !== "toolResult") return latest;
    if (typeof message.timestamp !== "number") return latest;
    return Math.max(latest ?? 0, message.timestamp + (message.role === "assistant" ? message.durationMs ?? 0 : 0));
  }, undefined);

  // Place the compact summary after working steps and before the final assistant answer
  // (matching pi-cc-extensions compact mode and avoiding collision with CcTurnFooter).
  let summaryInsertIdx = rows.length;
  if (!live) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      const msg = row.item.message;
      if (msg.role === "toolResult") continue;
      if (msg.role === "assistant" && !msg.content.some(block => block.type === "toolCall") && row.visible?.some(block => block.type === "text")) {
        summaryInsertIdx = i;
      }
      break;
    }
  }

  const hasSummary = calls.length > 0 || detailRows.length > 0;
  const summaryNode = hasSummary ? <div className="cc-batch" ref={open ? undefined : el => {
    for (const row of detailRows) if (!row.show) register(row.item.idx, el);
  }}>
    <CompactSummary calls={calls} results={results} partial={partial} running={running} live={live} tokens={tokens}
      startedAt={startedAt} endedAt={endedAt} open={open} toggle={toggle} buttonRef={headerRef} />
    {open && detailRows.length > 0 && <div ref={detailRef} className="cc-compact-detail">
      {detailRows.map(({ item, details, show }) => (
        <Fragment key={item.key ?? item.idx}>
          {item.render({ blocks: details!, detail: true, avoidRef: show })}
        </Fragment>
      ))}
      {(detailRows.length > 1 || calls.length > 2) && <button type="button" className="cc-collapse-bar" aria-expanded="true" onClick={collapseFromBottom}>
        Show less <CcChevron />
      </button>}
    </div>}
  </div> : emptyLiveStatus;

  return <CcToolActivity.Provider value={running}>
    {rows.map(({ item, show, visible, suppressAbort }, index) => <Fragment key={item.key ?? item.idx}>
      {index === summaryInsertIdx && summaryNode}
      {!visible ? item.render() : show && item.render({ blocks: visible, suppressAbort })}
    </Fragment>)}
    {summaryInsertIdx === rows.length && summaryNode}
    {footer}
  </CcToolActivity.Provider>;
}
