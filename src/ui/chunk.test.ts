import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunk, LEAVE_GRACE_MS } from './chunk';

describe('chunk (step 158)', () => {
  afterEach(() => vi.useRealTimers());

  it('passes a loaded module straight through', async () => {
    await expect(chunk(Promise.resolve(42))).resolves.toBe(42);
  });

  it('holds a failed import back for the grace period, then rejects with the same error', async () => {
    vi.useFakeTimers();
    const error = new TypeError('Importing a module script failed.');
    let settled: unknown = 'pending';
    chunk(Promise.reject(error)).then(
      () => (settled = 'resolved'),
      (e: unknown) => (settled = e),
    );
    await vi.advanceTimersByTimeAsync(LEAVE_GRACE_MS - 1);
    expect(settled).toBe('pending'); // a page being left is gone before this point: nothing is logged or shown
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(error);
  });
});
