const local = new Map<string, Promise<unknown>>();

/**
 * Runs fn exclusively for `name`: across all tabs of this origin when the Web Locks API
 * is available, otherwise within this JS context.
 */
export function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks?.request) return locks.request(name, fn) as Promise<T>;
  const prev = local.get(name) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  local.set(name, next);
  return next;
}
