// Cache UI reads only. The backend still resolves each skill against the
// current profile at send time and validates the exact preview on install.
export function recent<T>(limit = 16, lifetime = 60_000) {
  const values = new Map<string, { expires: number, promise: Promise<T> }>()
  function read(key: string, fetch: () => Promise<T>, force = false) {
    const entry = values.get(key)
    if (!force && entry && entry.expires > Date.now()) return entry.promise
    const promise = fetch()
    values.delete(key)
    if (values.size >= limit) values.delete(values.keys().next().value!)
    values.set(key, { expires: Date.now() + lifetime, promise })
    void promise.catch(() => {
      if (values.get(key)?.promise === promise) values.delete(key)
    })
    return promise
  }
  return { read, clear: () => values.clear() }
}
