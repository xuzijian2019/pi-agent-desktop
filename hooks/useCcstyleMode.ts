"use client";

import { useEffect, useSyncExternalStore } from "react";
import { fetchWithDeadline } from "@/lib/fetch-timeout";

type Mode = "checking" | "native" | "ccstyle" | "ccstyle-fallback";
let mode: Mode = "checking";
let revision = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function refreshCcstyleMode() {
  if (listeners.size !== 0) void check(++revision);
}

async function check(current: number) {
  clearTimeout(retry);
  try {
    const response = await fetchWithDeadline("/api/sessions/_/cc-calls?enabled=1", undefined, { cache: "no-store" });
    let next: Mode;
    if (response.status === 204) {
      next = "native";
    } else if (response.status === 200) {
      const capability = await response.json();
      if (capability?.enabled !== true || typeof capability.rendererReady !== "boolean") throw new Error("Invalid ccstyle capability");
      next = capability.rendererReady ? "ccstyle" : "ccstyle-fallback";
    } else {
      throw new Error(`HTTP ${response.status}`);
    }
    if (current !== revision) return;
    if (mode !== next) {
      mode = next;
      listeners.forEach(listener => listener());
    }
  } catch {
    // An unavailable server cannot tell us that the user disabled ccstyle.
    if (current === revision) retry = setTimeout(refreshCcstyleMode, 1500);
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("focus", refreshCcstyleMode);
    window.addEventListener("online", refreshCcstyleMode);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size !== 0) return;
    ++revision;
    clearTimeout(retry);
    window.removeEventListener("focus", refreshCcstyleMode);
    window.removeEventListener("online", refreshCcstyleMode);
  };
}

const getMode = () => mode;
const getServerMode = (): Mode => "checking";

export function isInlineCalls(value: Mode) {
  return value === "ccstyle" || value === "ccstyle-fallback";
}

export function useCcstyleMode() {
  const value = useSyncExternalStore(subscribe, getMode, getServerMode);
  useEffect(refreshCcstyleMode, []);
  return value;
}

export function useInlineCalls() {
  return useSyncExternalStore(subscribe, () => isInlineCalls(mode), () => false);
}

export function useCcstyleRendererReady() {
  return useSyncExternalStore(subscribe, () => mode === "ccstyle", () => false);
}
