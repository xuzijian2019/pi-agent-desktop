"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { APP_PREF_KEYS, getPref } from "@/lib/app-prefs";
import { useProcessThinking } from "@/hooks/useProcessThinking";
import { useCcstyleRendererReady, useInlineCalls } from "@/hooks/useCcstyleMode";
import { AnsiText } from "./AnsiText";
import type { CcToolExpansion } from "./CcToolHeader";

export const ExpandedCallGroup = createContext(false);
export const CcToolActivity = createContext<ReadonlyMap<string, number> | null>(null);

export function label(name: string) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Step thinking shows like the CLI's italic lines, unless the user chose to hide it. */
export function useCcStepThinking() {
  const inline = useInlineCalls();
  const { show } = useProcessThinking();
  return show || (inline && getPref(APP_PREF_KEYS.processThinking) !== "hide");
}

export function OptionalCallView({ session, call, hasResult, live, defaultExpanded, fallback }: {
  session?: string;
  call: string;
  hasResult?: boolean;
  live?: boolean;
  defaultExpanded?: boolean;
  fallback: (expansion: CcToolExpansion) => ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const rendererReady = useCcstyleRendererReady();
  const [width, setWidth] = useState(0);
  const groupExpanded = useContext(ExpandedCallGroup);
  const [expanded, setExpanded] = useState(() => defaultExpanded ?? (groupExpanded || isToolCallExpanded(call)));
  const toggle = () => {
    setToolCallExpanded(call, !expanded);
    setExpanded(!expanded);
  };
  const url = rendererReady && session && width ? `/api/sessions/${encodeURIComponent(session)}/cc-calls?${new URLSearchParams({ call, width: String(width), expanded: expanded ? "1" : "0" })}` : null;
  const frameKey = url && JSON.stringify([url, hasResult, live]);
  const [frame, setFrame] = useState<{ key: string; lines: string[] } | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || !session) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(24, Math.floor(entry.contentRect.width / 8))));
    observer.observe(el);
    return () => observer.disconnect();
  }, [session]);
  useEffect(() => {
    if (!url || !frameKey) return;
    const requestUrl = url;
    const key = frameKey;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    async function refresh() {
      let lines: unknown;
      let retry = true;
      let isLive = false;
      const request = new AbortController();
      const cancel = () => request.abort();
      abort.signal.addEventListener("abort", cancel, { once: true });
      const deadline = setTimeout(cancel, 6000);
      try {
        const response = await fetch(requestUrl, { signal: request.signal, cache: "no-store" });
        retry = response.status === 200 || response.status >= 500;
        if (response.status === 200) lines = await response.json();
        isLive = response.headers.get("X-Pi-Call-Live") === "1";
      } catch {
        // The inline fallback remains usable while the renderer is unavailable.
      } finally {
        clearTimeout(deadline);
        abort.signal.removeEventListener("abort", cancel);
      }
      if (abort.signal.aborted) return;
      if (Array.isArray(lines) && lines.length && lines.every(line => typeof line === "string")) {
        setFrame({ key, lines });
        misses = 0;
        if (isLive) timer = setTimeout(refresh, 500);
      } else {
        setFrame(null);
        if (retry && misses++ < 3) timer = setTimeout(refresh, 250);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [url, frameKey]);
  const lines = frame && frame.key === frameKey ? frame.lines : null;
  return <div ref={host}>{lines ? <button type="button" className="cc-tool-rendered" aria-expanded={expanded}
    onClick={toggle}><AnsiText text={lines.join("\n")} /></button> : fallback({ expanded, toggle })}</div>;
}
