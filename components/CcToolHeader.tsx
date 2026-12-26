"use client";

import { label } from "./OptionalCallView";
import { CcChevron } from "./cc-disclosure";

export interface CcToolExpansion {
  expanded: boolean;
  toggle: () => void;
}

export function CcToolHeader({ name, preview, duration, status, statusLabel, expansion }: {
  name: string;
  preview: string;
  duration?: number;
  status: "pending" | "interrupted" | "error" | "done";
  statusLabel?: string;
  expansion: CcToolExpansion;
}) {
  const marker = { pending: "⋮", interrupted: "–", error: "✗", done: "✓" }[status];
  return <button type="button" className="cc-tool-header" aria-expanded={expansion.expanded} onClick={expansion.toggle}>
    <span className={`cc-tool-marker cc-tool-marker-${status}`} aria-hidden="true">{marker}</span>
    <strong>{label(name)}</strong>
    {preview && <span className="cc-call-args" title={preview}>{preview}</span>}
    {statusLabel && <span className="cc-tool-hint">· {statusLabel}</span>}
    {duration !== undefined && <span className="cc-tool-hint">· {duration}s</span>}
    <span className="cc-tool-hint cc-tool-chevron-wrap" aria-hidden="true"><CcChevron /></span>
  </button>;
}
