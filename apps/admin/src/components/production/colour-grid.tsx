import type { CSSProperties } from "react";
import { ColorSwatch } from "@ammari/ui";

// Server-safe (no "use client"): a function exported from a client module cannot be called from a
// server component, so these live apart from ProductPanel.

/** The colour's real hex as a filled circle (ColorSwatch has a neutral ring, so white and beige stay
 * visible) and its name. Server-safe. */
export function ColourName({ name, hex, className = "" }: { name: string; hex: string | null; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 text-base font-medium text-neutral-900 ${className}`} data-testid="colour-name">
      <ColorSwatch hex={hex} className="size-5" />
      {name}
    </span>
  );
}

/** Equal size columns, at least 4.5rem each: S/M/L/XL fit a 390px phone, more scroll sideways inside
 * the row (put it in an `overflow-x-auto` wrapper). */
export function sizeColumnsStyle(columns: number): CSSProperties {
  return { gridTemplateColumns: `repeat(${columns}, minmax(4.5rem, 1fr))` };
}
