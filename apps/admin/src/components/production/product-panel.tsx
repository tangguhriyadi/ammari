"use client";

import { useId, useState, type ReactNode } from "react";

/** One accordion panel per product, shared by the production receive page and batch detail page
 * (product -> colour -> size, see lib/production/group-lines.ts). A real button with
 * aria-expanded / aria-controls, so Enter and Space work; the body stays mounted while closed
 * (`hidden`), so a form inside keeps what was typed. Uncontrolled via `defaultOpen`, or controlled
 * with `open` + `onOpenChange` (the receive form opens a panel itself when a field in it is wrong). */
export function ProductPanel({
  title,
  summary,
  badge,
  open,
  defaultOpen = false,
  onOpenChange,
  testId = "product-panel",
  panelKey,
  children,
}: {
  title: string;
  /** The totals line under the title. */
  summary?: ReactNode;
  /** Sits at the right of the header, e.g. an error badge. */
  badge?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId?: string;
  /** Stable id of the product, exposed for tests. */
  panelKey?: string;
  children: ReactNode;
}) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const isOpen = open ?? innerOpen;
  const baseId = useId();
  const buttonId = `${baseId}-button`;
  const bodyId = `${baseId}-body`;

  function toggle() {
    if (open === undefined) setInnerOpen(!isOpen);
    onOpenChange?.(!isOpen);
  }

  return (
    <section data-testid={testId} data-product-id={panelKey} className="rounded-lg border border-neutral-200 bg-white">
      <h3 className="m-0">
        <button
          type="button"
          id={buttonId}
          aria-expanded={isOpen}
          aria-controls={bodyId}
          onClick={toggle}
          className="flex min-h-11 w-full items-start gap-2 rounded-lg p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className={`mt-1 size-4 shrink-0 text-neutral-600 transition-transform ${isOpen ? "rotate-90" : ""}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M7 4l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-base font-semibold text-neutral-900">{title}</span>
            {summary && <span className="text-sm font-normal text-neutral-600 tabular-nums">{summary}</span>}
          </span>
          {badge}
        </button>
      </h3>
      <div id={bodyId} role="region" aria-labelledby={buttonId} hidden={!isOpen} className="border-t border-neutral-200 p-3">
        {children}
      </div>
    </section>
  );
}
