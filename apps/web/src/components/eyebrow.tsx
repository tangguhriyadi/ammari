import { cn } from "@ammari/ui";

/** docs/design/storefront.md §3 "Eyebrow / labels" — TeX Gyre Heros 13px/400, letter-spacing 0.12em,
 * uppercase. e.g. "KOLEKSI PERDANA", "KEUNGGULAN". */
export function Eyebrow({ className, children }: { className?: string; children: string }) {
  return <p className={cn("text-[13px] font-normal tracking-[0.12em] text-brand uppercase", className)}>{children}</p>;
}
