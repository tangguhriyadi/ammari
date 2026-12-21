"use client";

import { useSyncExternalStore } from "react";

// Browser preferences as React state, through useSyncExternalStore: the server (and hydration)
// sees the conservative default, the client re-renders with the real value, and changes (a
// rotated phone, the OS reduced-motion switch, a hidden tab) re-render without an effect.

function subscribeMedia(query: string) {
  return (onChange: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  };
}

const mediaSubscribers = new Map<string, (onChange: () => void) => () => void>();

/** One stable subscribe function per query, so React does not re-subscribe on every render. */
function mediaSubscriber(query: string) {
  let subscriber = mediaSubscribers.get(query);
  if (!subscriber) {
    subscriber = subscribeMedia(query);
    mediaSubscribers.set(query, subscriber);
  }
  return subscriber;
}

export function useMediaQuery(query: string, serverValue = false): boolean {
  return useSyncExternalStore(
    mediaSubscriber(query),
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** prefers-reduced-motion. The server assumes REDUCED, so nothing autoplays before the client
 * knows (no motion flash for those who asked for none). */
export function usePrefersReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)", true);
}

type NetworkInformation = { saveData?: boolean; addEventListener?: (type: "change", listener: () => void) => void; removeEventListener?: (type: "change", listener: () => void) => void };

function connection(): NetworkInformation | undefined {
  return (navigator as Navigator & { connection?: NetworkInformation }).connection;
}

/** Save-Data (Chrome's "Lite"/data saver). Server assumes on, for the same reason as above. */
function subscribeSaveData(onChange: () => void) {
  const info = connection();
  info?.addEventListener?.("change", onChange);
  return () => info?.removeEventListener?.("change", onChange);
}

export function useSaveData(): boolean {
  return useSyncExternalStore(subscribeSaveData, () => connection()?.saveData === true, () => true);
}

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

export function useDocumentHidden(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.hidden, () => false);
}
