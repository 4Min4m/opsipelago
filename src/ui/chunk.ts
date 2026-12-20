import { lazy, type ComponentType } from 'react';

/**
 * Code loaded on demand (step 158). When a visitor leaves a page while one of its chunks is still loading, Safari's
 * and Firefox's engines cancel the request and reject the import; React then logs the error and the error screen
 * ("Opsipelago was updated") can flash before the next page appears. Chromium drops such an import silently.
 *
 * `chunk()` holds a failed import back for a moment before passing the error on. A page that is being left never
 * reaches the end of that moment (its timers stop with it), so nothing is logged or shown; a real failure (offline, a
 * new version) still reaches the error screen, `LEAVE_GRACE_MS` later.
 */
export const LEAVE_GRACE_MS = 1000;

export function chunk<T>(load: Promise<T>): Promise<T> {
  return load.catch((e: unknown) => new Promise<T>((_, reject) => setTimeout(() => reject(e), LEAVE_GRACE_MS)));
}

/** `React.lazy` through `chunk()`: use it instead of `lazy` for every component loaded on demand. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyChunk<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() => chunk(factory()));
}
