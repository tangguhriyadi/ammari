// The ingest's per-visitor limit (docs/plans/visitor-analytics.md §3.2 step 7): an in-memory token
// bucket per visitor key, so the endpoint never does a second DB write for rate limiting. Per process:
// during a prod slot flip two processes each allow the full rate, which is fine for statistics. The
// map is bounded; the least recently used keys go first.

export interface TokenBucketOptions {
  capacity: number;
  refillPerSecond: number;
  maxKeys: number;
  now?: () => number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(private readonly options: TokenBucketOptions) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  /** Takes one token for `key`; false when its bucket is empty. */
  take(key: string): boolean {
    const now = this.now();
    const existing = this.buckets.get(key);
    let tokens = this.options.capacity;
    if (existing) {
      const refilled = ((now - existing.updatedAt) / 1000) * this.options.refillPerSecond;
      tokens = Math.min(this.options.capacity, existing.tokens + refilled);
      // Re-inserted below so the Map's insertion order is least-recently-used first.
      this.buckets.delete(key);
    }
    const allowed = tokens >= 1;
    this.buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, updatedAt: now });
    while (this.buckets.size > this.options.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
    return allowed;
  }
}
