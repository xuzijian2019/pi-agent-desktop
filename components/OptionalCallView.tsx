"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnsiText } from "./AnsiText";

let enabled = false;
let checked: Promise<void> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  checked ??= fetch("/api/sessions/_/cc-calls?enabled=1", { cache: "no-store" })
    .then(response => { enabled = response.status === 200; for (const notify of listeners) notify(); })
    .catch(() => {});
  return () => { listeners.delete(listener); };
}
export function useInlineCalls() {
  return useSyncExternalStore(subscribe, () => enabled, () => false);
}

export function OptionalCallView({ session, call, children }: { session: string; call: string; children: ReactNode }) {
  const available = useInlineCalls();
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [lines, setLines] = useState<string[] | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || !available) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(24, Math.floor(entry.contentRect.width / 8))));
    observer.observe(el);
    return () => observer.disconnect();
  }, [available]);
  useEffect(() => {
    if (!width || !available) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ call, width: String(width), expanded: expanded ? "1" : "0" });
    fetch(`/api/sessions/${encodeURIComponent(session)}/cc-calls?${query}`, { signal: abort.signal, cache: "no-store" })
      .then(async response => response.ok && response.status !== 204 ? response.json() : null)
      .then(value => { if (!abort.signal.aborted) setLines(Array.isArray(value) && value.length ? value : null); })
      .catch(() => { if (!abort.signal.aborted) setLines(null); });
    return () => abort.abort();
  }, [session, call, expanded, width, available]);
  return <div ref={host}>{lines ? <button type="button" aria-expanded={expanded}
    style={{ display: "block", maxWidth: "100%", overflow: "auto", textAlign: "left", background: "transparent",
      color: "var(--text)", border: 0, cursor: "pointer", padding: 0, font: "13px/1.55 var(--font-mono)", whiteSpace: "pre" }}
    onClick={() => setExpanded(value => !value)}><AnsiText text={lines.join("\n")} /></button> : children}</div>;
}
