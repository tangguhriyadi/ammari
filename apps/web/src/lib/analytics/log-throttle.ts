// At most one log line per key per interval (S2 silent-failure review). A condition that drops every
// event (a misconfigured DEPLOY_ENV, a missing CF-Connecting-IP, a dead database) must keep saying so
// while it lasts, including after it was fixed once and broke again, without flooding the log at
// beacon rate. The next line after a quiet spell reports how many it held back.

export class LogThrottle {
  private readonly last = new Map<string, { at: number; suppressed: number }>();

  constructor(
    private readonly intervalMs = 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Calls `emit(suppressed)` unless `key` was emitted less than `intervalMs` ago. */
  log(key: string, emit: (suppressed: number) => void): void {
    const now = this.now();
    const entry = this.last.get(key);
    if (entry && now - entry.at < this.intervalMs) {
      entry.suppressed += 1;
      return;
    }
    emit(entry?.suppressed ?? 0);
    this.last.set(key, { at: now, suppressed: 0 });
  }
}
