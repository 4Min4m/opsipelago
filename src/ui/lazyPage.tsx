import { ComponentType, lazy } from 'react';
import { chunk } from './chunk';

/**
 * A page loaded on demand that can also be fetched ahead (step 133b). `preload()` fetches its chunk; once it is in,
 * the page draws in the same render instead of suspending, so a prerendered page is replaced by the same page and
 * not by a loading line first.
 */
export function lazyPage<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> & { preload: () => Promise<ComponentType<P>> } {
  let ready: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  const preload = () =>
    (pending ??= chunk(load()).then(
      (c) => (ready = c),
      (e: unknown) => {
        pending = undefined;
        throw e;
      },
    ));
  const Lazy = lazy(() => preload().then((c) => ({ default: c }))) as unknown as ComponentType<P>;
  function Page(props: P) {
    const Ready = ready;
    return Ready ? <Ready {...props} /> : <Lazy {...props} />;
  }
  return Object.assign(Page, { preload });
}
