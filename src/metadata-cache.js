// 提供有 TTL 和容量上限的进程内元数据缓存。
class MetadataCache {
  constructor({ maxEntries = 300, defaultTtlMs = 60_000 } = {}) {
    this.maxEntries = maxEntries
    this.defaultTtlMs = defaultTtlMs
    this.items = new Map()
  }

  get(key) {
    const item = this.items.get(key)
    if (!item) {
      return undefined
    }

    if (item.expiresAt <= Date.now()) {
      this.items.delete(key)
      return undefined
    }

    // Reinsert so Map order can be used as a small LRU.
    this.items.delete(key)
    this.items.set(key, item)
    return item.value
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    this.items.delete(key)
    this.items.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    })

    while (this.items.size > this.maxEntries) {
      const oldestKey = this.items.keys().next().value
      this.items.delete(oldestKey)
    }
  }

  clear() {
    this.items.clear()
  }
}

module.exports = {
  MetadataCache,
}
