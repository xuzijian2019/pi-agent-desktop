"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { APP_PREF_KEYS, getPref } from "@/lib/app-prefs";
import { useProcessThinking } from "@/hooks/useProcessThinking";
import { AnsiText } from "./AnsiText";

export const ExpandedCallGroup = createContext(false);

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

export function label(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Step thinking shows like the CLI's italic lines, unless the user chose to hide it. */
export function useCcStepThinking() {
  const inline = useInlineCalls();
  const { show } = useProcessThinking();
  return show || (inline && getPref(APP_PREF_KEYS.processThinking) !== "hide");
}

/** The CLI's line for a call whose arguments are still streaming; the host card without the package. */
export function PendingCallView({ name, preview, children }: { name: string; preview: string; children: ReactNode }) {
  if (!useInlineCalls()) return children;
  return <div className="cc-pending"><span aria-hidden="true" className="cc-spin">⋮</span> <strong>{label(name)}</strong> {preview || "..."}</div>;
}

export function OptionalCallView({ session, call, hasResult, children }: { session: string; call: string; hasResult: boolean; children: ReactNode }) {
  const available = useInlineCalls();
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const expansionId = `${session}/${call}`;
  const groupExpanded = useContext(ExpandedCallGroup);
  const [expanded, setExpanded] = useState(() => groupExpanded || isToolCallExpanded(expansionId));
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
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    async function refresh() {
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(session)}/cc-calls?${query}`, { signal: abort.signal, cache: "no-store" });
        const value = response.ok && response.status !== 204 ? await response.json() : null;
        if (abort.signal.aborted) return;
        if (Array.isArray(value) && value.length) {
          setLines(value);
          misses = 0;
          if (response.headers.get("X-Pi-Call-Live") === "1") timer = setTimeout(refresh, 500);
        } else if (response.status === 200 && misses++ < 3) {
          // The call can mount before execution starts or the final result reaches disk.
          timer = setTimeout(refresh, 250);
        } else setLines(null);
      } catch {
        if (!abort.signal.aborted) setLines(null);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [session, call, hasResult, expanded, width, available]);
  return <div ref={host}>{lines ? <button type="button" aria-expanded={expanded}
    style={{ display: "block", maxWidth: "100%", overflow: "auto", textAlign: "left", background: "transparent",
      color: "var(--text)", border: 0, cursor: "pointer", padding: 0, font: "13px/1.55 var(--font-mono)", whiteSpace: "pre" }}
    onClick={() => { setToolCallExpanded(expansionId, !expanded); setExpanded(!expanded); }}><AnsiText text={lines.join("\n")} /></button> : children}</div>;
}
