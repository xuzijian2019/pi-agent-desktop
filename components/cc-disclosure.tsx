"use client";

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  for (let cur = el?.parentElement ?? null; cur; cur = cur.parentElement) {
    const style = getComputedStyle(cur);
    if ((style.overflowY === "auto" || style.overflowY === "scroll") && cur.scrollHeight > cur.clientHeight) {
      return cur;
    }
  }
  return null;
}

/** Scroll just enough to reveal an expanded detail block without pushing its toggle header off the top. */
export function revealExpandedRegion(headerEl: HTMLElement | null, detailEl: HTMLElement | null) {
  if (!headerEl || !detailEl) return;
  const scroller = findScrollContainer(headerEl);
  if (!scroller) return;
  const scrollRect = scroller.getBoundingClientRect();
  const headerRect = headerEl.getBoundingClientRect();
  const detailRect = detailEl.getBoundingClientRect();
  if (detailRect.bottom <= scrollRect.bottom) return;
  const needed = detailRect.bottom - scrollRect.bottom + 16;
  const maxShift = Math.max(0, headerRect.top - scrollRect.top - 12);
  const shift = Math.min(needed, maxShift);
  if (shift > 1) scroller.scrollBy({ top: shift, behavior: "smooth" });
}

/** After collapsing from a bottom action bar, bring the toggle header back into view if it scrolled above the top. */
export function keepHeaderInView(headerEl: HTMLElement | null) {
  if (!headerEl) return;
  const scroller = findScrollContainer(headerEl);
  if (!scroller) return;
  const scrollRect = scroller.getBoundingClientRect();
  const headerRect = headerEl.getBoundingClientRect();
  if (headerRect.top < scrollRect.top || headerRect.bottom > scrollRect.bottom) {
    headerEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

export function hasTextSelection() {
  return typeof window !== "undefined" && Boolean(window.getSelection()?.toString());
}

export function CcChevron() {
  return (
    <svg className="cc-toggle-chevron" width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="2 3.5 5 6.5 8 3.5" />
    </svg>
  );
}
