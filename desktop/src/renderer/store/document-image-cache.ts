export interface LruCacheOptions {
  maxEntries?: number
  maxTotalBytes?: number
}

/**
 * Simple bounded LRU cache for resolved DocumentImage data URLs.
 * Evicts least-recently-used entries when either entry count or total string length exceeds limits.
 */
export class DocumentImageLruCache {
  private readonly entries = new Map<string, { value: string; size: number }>()
  private readonly maxEntries: number
  private readonly maxTotalBytes: number
  private totalBytes = 0

  constructor(options: LruCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 64)
    this.maxTotalBytes = Math.max(1024, options.maxTotalBytes ?? 32 * 1024 * 1024)
  }

  get(key: string): string | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    // Refresh recency
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: string): void {
    const size = value.length
    if (size > this.maxTotalBytes) return
    const existing = this.entries.get(key)
    if (existing) {
      this.totalBytes -= existing.size
      this.entries.delete(key)
    }
    this.entries.set(key, { value, size })
    this.totalBytes += size
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxTotalBytes) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      const removed = this.entries.get(oldest.value)
      if (removed) this.totalBytes -= removed.size
      this.entries.delete(oldest.value)
    }
  }

  delete(key: string): void {
    const existing = this.entries.get(key)
    if (!existing) return
    this.totalBytes -= existing.size
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
    this.totalBytes = 0
  }

  get size(): number {
    return this.entries.size
  }

  get bytes(): number {
    return this.totalBytes
  }
}

export const documentImageCache = new DocumentImageLruCache()

export function buildDocumentImageCacheKey(projectId: string, src: string, basePath?: string): string {
  return `${projectId}\0${basePath ?? ''}\0${src}`
}
