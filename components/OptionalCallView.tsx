"use client";

import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tool-call-expansion";
import { APP_PREF_KEYS, getPref } from "@/lib/app-prefs";
import { useProcessThinking } from "@/hooks/useProcessThinking";
import { useCcstyleRendererReady, useInlineCalls } from "@/hooks/useCcstyleMode";
import { useTheme } from "@/hooks/useTheme";
import { stripAnsi } from "@/lib/ansi";
import { CcTerminalText } from "./CcTerminalText";
import type { CcToolExpansion } from "./CcToolHeader";
import { CcChevron, hasTextSelection, keepHeaderInView, revealExpandedRegion } from "./cc-disclosure";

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

const cellWidths = new Map<string, number>();
/** The renderer lays out terminal cells, so the column count follows the rendered body's real mono advance. */
function monoCellWidth(host: HTMLElement) {
  const probe = document.createElement("span");
  probe.className = "cc-tool-rendered-body";
  probe.style.cssText = "position:absolute;visibility:hidden;display:inline-block;width:auto;max-width:none;padding:0;border:0";
  probe.textContent = "x".repeat(100);
  host.appendChild(probe);
  // Phone breakpoints change the body font, so the cache is keyed by the font in effect.
  const font = getComputedStyle(probe).font;
  let measured = cellWidths.get(font);
  if (measured === undefined) {
    measured = probe.getBoundingClientRect().width / 100;
    if (measured > 0) cellWidths.set(font, measured);
  }
  probe.remove();
  return measured > 0 ? measured : 8;
}

function hexColor(css: string) {
  const match = css.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (!match || (match[4] !== undefined && Number(match[4]) < 0.5)) return undefined;
  return match.slice(1, 4).map(n => Number(n).toString(16).padStart(2, "0")).join("");
}

/** The colors the call is drawn on, so the server renders it as a terminal with this background would. */
function surfaceColors(host: HTMLElement) {
  let bg: string | undefined;
  for (let el: HTMLElement | null = host; el && !bg; el = el.parentElement) bg = hexColor(getComputedStyle(el).backgroundColor);
  return { bg: bg ?? "", fg: hexColor(getComputedStyle(host).color) ?? "" };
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
  const headerRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const userOpenedRef = useRef(false);
  const rendererReady = useCcstyleRendererReady();
  const [width, setWidth] = useState(0);
  const { theme } = useTheme();
  const [surface, setSurface] = useState<{ bg: string; fg: string } | null>(null);
  const [expanded, setExpanded] = useState(() => defaultExpanded ?? isToolCallExpanded(call));
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimerRef.current), []);
  const toggle = () => {
    const next = !expanded;
    userOpenedRef.current = next;
    setToolCallExpanded(call, next);
    setExpanded(next);
  };
  const collapseFromBottom = () => {
    userOpenedRef.current = false;
    setToolCallExpanded(call, false);
    setExpanded(false);
    requestAnimationFrame(() => keepHeaderInView(headerRef.current));
  };
  const url = rendererReady && session && width && surface ? `/api/sessions/${encodeURIComponent(session)}/cc-calls?${new URLSearchParams({
    call, width: String(width), expanded: expanded ? "1" : "0", ...surface })}` : null;
  const frameKey = url && JSON.stringify([url, hasResult, live]);
  const [frame, setFrame] = useState<{ key: string; call: string; lines: string[] } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el || !session) return;
    const cell = monoCellWidth(el);
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(24, Math.floor(entry.contentRect.width / cell))));
    observer.observe(el);
    return () => observer.disconnect();
  }, [session]);
  useEffect(() => {
    if (!host.current || !session) return;
    const next = surfaceColors(host.current);
    setSurface(current => current?.bg === next.bg && current.fg === next.fg ? current : next);
  }, [session, theme]);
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
        setFrame({ key, call, lines });
        setUnavailable(false);
        misses = 0;
        if (isLive) timer = setTimeout(refresh, 500);
      } else if (retry && misses++ < 3) {
        timer = setTimeout(refresh, 250);
      } else {
        setFrame(null);
        setUnavailable(true);
      }
    }
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [url, frameKey, call]);
  // Keep the previous ccstyle frame while a toggle or resize refetches, so the native fallback never flashes in between.
  const lines = frame && frame.call === call ? frame.lines : null;
  const fresh = frame?.key === frameKey;
  useEffect(() => {
    if (!expanded || !userOpenedRef.current || !lines || !fresh) return;
    userOpenedRef.current = false;
    const frameId = requestAnimationFrame(() => revealExpandedRegion(headerRef.current, bodyRef.current ?? headerRef.current));
    return () => cancelAnimationFrame(frameId);
  }, [expanded, lines, fresh]);
  // Until the first ccstyle frame arrives, only the one-line header shows; the native body is for a missing renderer.
  if (!lines) return <div ref={host}>{fallback({ expanded: expanded && (unavailable || !rendererReady || !session), toggle })}</div>;
  const headerLine = lines[0];
  const bodyLines = lines.slice(1);
  const handlePreviewClick = () => {
    if (hasTextSelection()) return;
    toggle();
  };
  const copyBody = () => {
    const plain = stripAnsi(bodyLines.join("\n"));
    void navigator.clipboard?.writeText(plain).then(() => {
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };
  return <div ref={host} className="cc-tool-rendered-wrap" data-expanded={expanded ? "true" : "false"} aria-busy={fresh ? undefined : true}>
    <button ref={headerRef} type="button" className="cc-tool-rendered cc-tool-rendered-header" aria-expanded={expanded} onClick={toggle}>
      <CcTerminalText lines={[headerLine]} />
      <CcChevron />
    </button>
    {bodyLines.length > 0 && <div ref={bodyRef} className={expanded ? "cc-tool-rendered-body" : "cc-tool-rendered-body is-preview"}
      onClick={!expanded ? handlePreviewClick : undefined}>
      <CcTerminalText lines={bodyLines} />
      {expanded && fresh && <div className="cc-rendered-actions">
        <button type="button" className="cc-collapse-bar cc-copy-bar" onClick={copyBody}>
          {copied ? "Copied" : "Copy output"}
        </button>
        {bodyLines.length > 14 && <button type="button" className="cc-collapse-bar" aria-expanded="true" onClick={collapseFromBottom}>
          Show less <CcChevron />
        </button>}
      </div>}
    </div>}
  </div>;
}
