"use client";

import { useEffect, useState } from "react";
import type { AgentMessage, AssistantMessage } from "@/lib/types";

const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

/** Ticks every `ms` while mounted; returns the current time. */
export function useNow(ms: number, active = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms, active]);
  return now;
}

export function formatElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Output tokens of the running turn: finished replies' usage plus a length estimate of the one streaming. */
export function turnProgress(messages: readonly AgentMessage[], streaming: AssistantMessage | null) {
  let start = messages.length;
  while (start > 0 && messages[start - 1].role !== "user") start--;
  const user = messages[start - 1];
  let tokens = 0;
  for (const message of messages.slice(start)) if (message.role === "assistant") tokens += message.usage?.output ?? 0;
  for (const block of streaming?.content ?? []) {
    const text = block.type === "text" ? block.text : block.type === "thinking" ? block.thinking
      : block.type === "toolCall" ? block.rawInput ?? JSON.stringify(block.input ?? {}) : "";
    tokens += Math.round(text.length / 4);
  }
  return { startedAt: typeof user?.timestamp === "number" ? user.timestamp : undefined, tokens };
}

/** The CLI's "⠋ Working... (↓ 278 tokens · 5s)" line, shown for the whole run; between replies it names the phase. */
export function CcWorkingLine({ label, messages, streaming }: {
  label: string | null; messages: readonly AgentMessage[]; streaming: AssistantMessage | null;
}) {
  const now = useNow(100);
  const [mountedAt] = useState(() => Date.now());
  const { startedAt, tokens } = turnProgress(messages, streaming);
  const stats = [tokens > 0 && `↓ ${tokens.toLocaleString()} tokens`, formatElapsed(now - (startedAt ?? mountedAt))].filter(Boolean).join(" · ");
  return <div className="cc-working" role="status">
    <span aria-hidden="true">{FRAMES[Math.floor(now / 100) % FRAMES.length]}</span> {streaming?.content.length ? "Working..." : label ?? "Working..."} <span className="cc-working-stats">({stats})</span>
  </div>;
}
