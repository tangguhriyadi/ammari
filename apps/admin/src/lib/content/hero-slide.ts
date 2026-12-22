// Plain (non-client) helper for the hero form, so the server page can call it (see home-video.ts).
import type { HeroSlideFormValue } from "@/app/(shell)/content/_components/hero-form";

export function emptyHeroSlide(id: string): HeroSlideFormValue {
  return {
    id,
    isActive: true,
    mediaKind: "image",
    image: null,
    videoId: null,
    videoAltText: "",
    eyebrow: "",
    title: "",
    subtitle: "",
    ctaLabel: "",
    ctaTargetType: "anchor",
    ctaProduct: null,
    ctaPath: "",
    textTone: "dark",
    textColor: "default",
    textPosition: "left",
  };
}
