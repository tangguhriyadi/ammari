// Plain (non-client) form-value shapes + helper for Konten > Beranda > Video. Lives outside the
// "use client" form so the server page can call emptyHomeVideoItem() (a function exported from a
// client module can't be invoked from the server).

export interface HomeVideoItemFormValue {
  /** Client-side identity (React key, upload target); not stored. */
  key: string;
  videoId: string | null;
  description: string;
  linkedProductId: string | null;
}

export interface HomeVideoFormValues {
  isVisible: boolean;
  title: string;
  subtitle: string;
  videos: HomeVideoItemFormValue[];
}

export function emptyHomeVideoItem(key: string): HomeVideoItemFormValue {
  return { key, videoId: null, description: "", linkedProductId: null };
}
