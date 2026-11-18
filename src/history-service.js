// 管理 Minimo 自有播放历史的读写、去重和容量限制。
const fs = require('fs')
const path = require('path')
const { AppError } = require('./errors')

const DEFAULT_HISTORY_FILE = path.join(
  __dirname,
  '..',
  'data',
  'minimo-history.json',
)

const PLATFORMS = new Set(['netease', 'qishui', 'qq', 'kugou', 'local'])

function cleanText(value, maxLength) {
  if (value === null || value === undefined) {
    return ''
  }
  return String(value).trim().slice(0, maxLength)
}

function normalizeClientId(clientId) {
  const value = cleanText(clientId || 'default', 128)
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) {
    throw new AppError(
      'INVALID_CLIENT_ID',
      'clientId 只能包含字母、数字、下划线和短横线',
      400,
    )
  }
  return value
}

function normalizeTrack(track) {
  if (!track || typeof track !== 'object') {
    throw new AppError('INVALID_TRACK', 'track 不能为空', 400)
  }

  const platform = cleanText(track.platform, 20)
  const trackId = cleanText(track.id ?? track.trackId, 128)
  const title = cleanText(track.title ?? track.name, 200)

  if (!PLATFORMS.has(platform)) {
    throw new AppError('INVALID_PLATFORM', '不支持的 platform', 400)
  }
  if (!trackId || !title) {
    throw new AppError('INVALID_TRACK', 'track.id 和 track.title 不能为空', 400)
  }

  return {
    platform,
    id: trackId,
    title,
    artists: Array.isArray(track.artists)
      ? track.artists.slice(0, 20).map((artist) => ({
          id: cleanText(artist?.id, 128),
          name: cleanText(artist?.name, 100),
        }))
      : [],
    album: track.album
      ? {
          id: cleanText(track.album.id, 128),
          title: cleanText(track.album.title ?? track.album.name, 200),
          coverUrl: cleanText(
            track.album.coverUrl ?? track.album.picUrl,
            2_000,
          ),
        }
      : null,
    coverUrl: cleanText(track.coverUrl, 2_000),
    durationMs: Math.max(0, Number(track.durationMs ?? track.dt) || 0),
  }
}

class HistoryService {
  constructor({
    filePath = DEFAULT_HISTORY_FILE,
    maxEntries = 200,
    maxClients = 50,
  } = {}) {
    this.filePath = filePath
    this.maxEntries = maxEntries
    this.maxClients = maxClients
    this.writeQueue = Promise.resolve()
  }

  async readStore() {
    try {
      const raw = await fs.promises.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw)
      return parsed && parsed.clients ? parsed : { version: 1, clients: {} }
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { version: 1, clients: {} }
      }
      throw error
    }
  }

  async writeStore(store) {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.tmp`
    await fs.promises.writeFile(
      temporaryPath,
      JSON.stringify(store, null, 2),
      'utf8',
    )
    await fs.promises.rename(temporaryPath, this.filePath)
  }

  enqueue(task) {
    const next = this.writeQueue.then(task, task)
    this.writeQueue = next.catch(() => {})
    return next
  }

  async list(clientId, limit = 100) {
    const safeClientId = normalizeClientId(clientId)
    const store = await this.readStore()
    const items = store.clients[safeClientId]?.items || []
    return items.slice(0, Math.max(1, Math.min(Number(limit) || 100, 200)))
  }

  async record(clientId, track) {
    const safeClientId = normalizeClientId(clientId)
    const normalizedTrack = normalizeTrack(track)

    return this.enqueue(async () => {
      const store = await this.readStore()
      const current = store.clients[safeClientId] || {
        updatedAt: 0,
        items: [],
      }
      const item = {
        ...normalizedTrack,
        playedAt: new Date().toISOString(),
      }

      const items = current.items.filter(
        (entry) =>
          entry.platform !== item.platform || entry.id !== item.id,
      )
      items.unshift(item)

      store.clients[safeClientId] = {
        updatedAt: Date.now(),
        items: items.slice(0, this.maxEntries),
      }

      const clientIds = Object.keys(store.clients)
      if (clientIds.length > this.maxClients) {
        clientIds
          .sort(
            (a, b) =>
              (store.clients[a].updatedAt || 0) -
              (store.clients[b].updatedAt || 0),
          )
          .slice(0, clientIds.length - this.maxClients)
          .forEach((id) => delete store.clients[id])
      }

      await this.writeStore(store)
      return item
    })
  }

  async clear(clientId) {
    const safeClientId = normalizeClientId(clientId)
    return this.enqueue(async () => {
      const store = await this.readStore()
      delete store.clients[safeClientId]
      await this.writeStore(store)
    })
  }
}

module.exports = {
  HistoryService,
  normalizeTrack,
}
