/**
 * @fileoverview Cancellation for BankFind reads that must succeed together.
 * @module services/fdic/read-group
 */

import type { Context } from '@cyanheads/mcp-ts-core';

/** Abort sibling reads on failure without cancelling the caller or other groups. */
export async function readGroup<const T extends readonly unknown[]>(
  ctx: Context,
  start: (readCtx: Context) => T,
) {
  ctx.signal.throwIfAborted();
  const local = new AbortController();
  const signal = AbortSignal.any([ctx.signal, local.signal]);
  try {
    return await Promise.all(start({ ...ctx, signal }));
  } catch (err) {
    local.abort();
    throw err;
  }
}

/** Keep input order while sharing a cancellation signal across at most `limit` workers. */
export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  ctx: Context,
  fn: (item: T, readCtx: Context) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const pending = items.entries();
  await readGroup(ctx, (readCtx) => {
    const worker = async () => {
      for (const [index, item] of pending) {
        readCtx.signal.throwIfAborted();
        results[index] = await fn(item, readCtx);
      }
    };
    return Array.from({ length: Math.min(limit, items.length) }, worker);
  });
  return results;
}
