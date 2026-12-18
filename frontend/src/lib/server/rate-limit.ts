/**
 * Per-process sliding-window limiter for model-calling routes (cost protection).
 * In-memory: correct for one Next.js instance; a multi-instance deployment needs a shared store
 * (documented in docs/known-limitations.md).
 */
const windows = new Map<string, number[]>();

export function allow(key: string, limit: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, hits);
    return false;
  }
  hits.push(now);
  windows.set(key, hits);
  return true;
}
