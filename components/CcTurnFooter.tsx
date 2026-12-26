"use client";

import { useEffect, useRef, useState } from "react";
import { useCcstyleRendererReady } from "@/hooks/useCcstyleMode";
import type { WrittenFile } from "@/lib/turn-written-files";
import { CcChevron, revealExpandedRegion } from "./cc-disclosure";

type TurnFile = { path: string; added?: number; removed?: number; created?: boolean };
type Summary = { segments: { text: string; tone: string }[]; duration: string; done: string; files?: TurnFile[] };

export function mergeTurnFiles(files: TurnFile[], patchFiles: WrittenFile[]) {
  const byPath = new Map(files.map(file => [file.path, file]));
  for (const { filePath: path, added, removed } of patchFiles) {
    const prior = byPath.get(path);
    const known = added !== undefined && removed !== undefined && (!prior || (prior.added !== undefined && prior.removed !== undefined));
    byPath.set(path, { path, created: prior?.created,
      added: known ? (prior?.added ?? 0) + added : undefined,
      removed: known ? (prior?.removed ?? 0) + removed : undefined });
  }
  return [...byPath.values()];
}

export function CcTurnFooter({ session, anchor, last, patchFiles, onOpenFile }: {
  session?: string; anchor?: string; last?: string; patchFiles: WrittenFile[]; onOpenFile?: (path: string) => void;
}) {
  const rendererReady = useCcstyleRendererReady();
  const query = rendererReady && session && anchor && last
    ? `/api/sessions/${encodeURIComponent(session)}/cc-calls?${new URLSearchParams({ anchor, summary: last })}` : null;
  const [response, setResponse] = useState<{ query: string; summary: Summary } | null>(null);
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLButtonElement>(null);
  const filesRef = useRef<HTMLDivElement>(null);
  const userOpenedRef = useRef(false);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    fetch(query, { signal: controller.signal, cache: "no-store" })
      .then(r => r.status === 200 ? r.json() : null)
      .then(summary => {
        if (!controller.signal.aborted && Array.isArray(summary?.segments)) setResponse({ query, summary });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [query]);
  useEffect(() => {
    if (!open || !userOpenedRef.current) return;
    userOpenedRef.current = false;
    const frame = requestAnimationFrame(() => revealExpandedRegion(headerRef.current, filesRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const summary = response?.query === query ? response.summary : undefined;
  const files = mergeTurnFiles(summary?.files ?? [], patchFiles);
  if (!summary?.segments.length && !files.length) return null;
  const line = summary?.segments.length ? <>{summary.segments.map(({ text, tone }, index) => <span key={index}>
    {index > 0 && ", "}{text.split(/(\d+)/).map((part, i) => i % 2
      ? <b key={i} className={tone === "failed" ? "cc-bad" : "cc-ok"}>{part}</b> : part)}
  </span>)}{summary.duration && ` · ${summary.duration}`}{summary.done && ` · done ${summary.done}`}</> : "Changed files";
  return <div className="cc-turn-end">
    {files.length ? <button ref={headerRef} type="button" className="cc-turn-summary cc-turn-toggle" aria-expanded={open} onClick={() => {
      userOpenedRef.current = !open;
      setOpen(!open);
    }}>
      <span className="cc-summary-text">{line}</span>
      <span className="cc-toggle-pill">{open ? "Hide files" : `Show files (${files.length})`} <CcChevron /></span>
    </button> : <div className="cc-turn-summary">{line}</div>}
    {open && <div ref={filesRef} className="cc-turn-files">{files.map((file, i) => <button type="button" key={file.path} title={file.path} onClick={() => onOpenFile?.(file.path)}>
      <span aria-hidden="true">{i + 1 === files.length ? "└" : "├"} </span><strong>{file.path.split(/[\\/]/).pop() || file.path}</strong>
      {file.added !== undefined && file.removed !== undefined && <> <span className="cc-ok">+{file.added}</span> <span className="cc-bad">-{file.removed}</span></>}
      {file.created !== undefined && <span> · {file.created ? "created" : "updated"}</span>}
    </button>)}</div>}
  </div>;
}
