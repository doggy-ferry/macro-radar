/** Map-backed StorageLike with optional per-key failure injection. */
export function createMemoryStorage(initial = {}, { failSet = () => false, failGet = () => false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    writes: [],
    getItem(key) {
      if (failGet(key)) throw new Error(`get ${key} failed`);
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (failSet(key, value)) throw new Error(`QuotaExceededError: ${key}`);
      this.writes.push(key);
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}
