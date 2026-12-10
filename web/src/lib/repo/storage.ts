/** Minimal key-value abstraction so the demo store is testable without a browser. */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): string[];
}

export function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const m = new Map(Object.entries(initial));
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

export function browserStore(): KeyValueStore {
  if (typeof window === "undefined" || !window.localStorage) return memoryStore();
  const ls = window.localStorage;
  return {
    get: (k) => ls.getItem(k),
    set: (k, v) => ls.setItem(k, v),
    remove: (k) => ls.removeItem(k),
    keys: () => Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter((k): k is string => k != null),
  };
}

/** Prefix for every key Stride writes on the device. Cleared on logout. */
export const STORAGE_PREFIX = "stride:";
