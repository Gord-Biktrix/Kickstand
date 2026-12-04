"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A booking type's description (line breaks kept). In the wide card it shows in full beside the calendar; in
 * the narrower layouts, where it sits above the calendar, it shows its first line or two with a "Details"
 * toggle, so a long description doesn't push the calendar down the page. The toggle only shows when there is
 * more to read.
 */
export function BookingDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  // A guess for the first paint (no jump for the usual cases), then measured.
  const [more, setMore] = useState(text.length > 80 || text.includes("\n"));
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!el.dataset.open) setMore(el.scrollHeight > el.clientHeight + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div>
      <p ref={ref} data-open={open ? "1" : undefined} className={`whitespace-pre-line text-sm ${open ? "" : "line-clamp-2 @bk:line-clamp-1 @4xl:line-clamp-none"}`}>{text}</p>
      {(more || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-1 min-h-8 text-sm font-semibold text-accent underline @4xl:hidden">
          {open ? "Hide details" : "Details"}
        </button>
      )}
    </div>
  );
}
