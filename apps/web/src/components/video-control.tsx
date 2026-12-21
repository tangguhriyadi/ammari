import type { ButtonHTMLAttributes } from "react";
import { Pause, Play } from "lucide-react";
import { cn } from "@ammari/ui";

/** The face shared by every video control (PDP gallery, hero pause): soft translucent white
 * circle in the brand gray-red, never saturated. */
export const VIDEO_CONTROL_FACE =
  "flex items-center justify-center rounded-full bg-white/80 text-brand shadow-[0_1px_6px_rgb(0_0_0/0.18)] backdrop-blur-sm transition-transform duration-150 motion-reduce:transition-none";

/** Big (64px) play button or small (36px) pause/play toggle. */
export function VideoControlButton({
  size,
  icon,
  className,
  ...props
}: { size: "lg" | "sm"; icon: "play" | "pause" } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  const Icon = icon === "play" ? Play : Pause;
  return (
    <button
      type="button"
      {...props}
      className={cn(
        VIDEO_CONTROL_FACE,
        "can-hover:hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand focus-visible:outline-solid",
        size === "lg" ? "size-16" : "size-9",
        className,
      )}
    >
      <Icon className={cn(size === "lg" ? "size-6" : "size-4", icon === "play" && "ml-0.5")} strokeWidth={1.2} fill="currentColor" aria-hidden="true" />
    </button>
  );
}
