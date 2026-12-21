import type { ButtonHTMLAttributes } from "react";
import { Play } from "lucide-react";
import { cn } from "@ammari/ui";

/** The big (64px) round play button over a paused PDP gallery video: soft translucent white circle
 * in the brand gray-red, never saturated. The only video control left on the storefront; playing
 * and pausing is a tap on the video itself. */
export function VideoPlayButton({ className, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "flex size-16 items-center justify-center rounded-full bg-white/80 text-brand shadow-[0_1px_6px_rgb(0_0_0/0.18)] backdrop-blur-sm transition-transform duration-150 motion-reduce:transition-none",
        "can-hover:hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand focus-visible:outline-solid",
        className,
      )}
    >
      <Play className="ml-0.5 size-6" strokeWidth={1.2} fill="currentColor" aria-hidden="true" />
    </button>
  );
}
