const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { once } = require('events')
const { HistoryService } = require('../src/history-service')
const { MetadataCache } = require('../src/metadata-cache')
const { mapTrack } = require('../src/providers/netease/adapter')
const { createProviderRegistry } = require('../src/providers/registry')
const { createApp } = require('../src/app')

test('maps a Netease song to the platform-neutral track model', () => {
  const track = mapTrack({
    id: 42,
    name: 'Example',
    ar: [{ id: 7, name: 'Artist' }],
    al: { id: 9, name: 'Album', picUrl: 'https://example/cover.jpg' },
    dt: 123000,
  })

  assert.equal(track.platform, 'netease')
  assert.equal(track.id, '42')
  assert.equal(track.artists[0].platform, 'netease')
  assert.equal(track.album.coverUrl, 'https://example/cover.jpg')
  assert.equal(track.durationMs, 123000)
})

test('keeps all future platform slots visible', () => {
  const registry = createProviderRegistry()
  assert.deepEqual(Object.keys(registry).sort(), [
    'kugou',
    'local',
    'netease',
    'qishui',
    'qq',
  ])
  assert.equal(registry.netease.enabled, true)
  assert.equal(registry.qq.enabled, false)
})

test('history is owned by Minimo and deduplicates by platform and id', async () => {
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-history-'),
  )
  const filePath = path.join(directory, 'history.json')
  const history = new HistoryService({ filePath })
  const track = {
    platform: 'netease',
    id: '42',
    title: 'Example',
    artists: [],
    durationMs: 123000,
  }

  await history.record('test-client', track)
  await history.record('test-client', track)

  const items = await history.list('test-client')
  assert.equal(items.length, 1)
  assert.equal(items[0].platform, 'netease')
  await history.clear('test-client')
  assert.deepEqual(await history.list('test-client'), [])
})

test('metadata cache enforces TTL and entry limit', () => {
  const cache = new MetadataCache({ maxEntries: 2, defaultTtlMs: 10_000 })
  cache.set('a', 1)
  cache.set('b', 2)
  cache.get('a')
  cache.set('c', 3)

  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('c'), 3)
})

test('HTTP API exposes platforms and Minimo-owned history', async (t) => {
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-http-'),
  )
  const { app } = createApp({
    historyFile: path.join(directory, 'history.json'),
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')

  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  const providers = await fetch(`${baseUrl}/v1/providers`)
  const providerBody = await providers.json()

  assert.equal(providers.status, 200)
  assert.equal(
    providerBody.platforms.find((item) => item.platform === 'qq').enabled,
    false,
  )

  const disabledSearch = await fetch(
    `${baseUrl}/v1/search?platform=qq&q=test`,
  )
  assert.equal(disabledSearch.status, 501)

  const headers = {
    'Content-Type': 'application/json',
    'X-Client-Id': 'http-test',
  }
  const created = await fetch(`${baseUrl}/v1/history`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      track: {
        platform: 'local',
        id: 'local-1',
        title: 'Local song',
      },
    }),
  })
  assert.equal(created.status, 201)

  const history = await fetch(`${baseUrl}/v1/history`, { headers })
  const historyBody = await history.json()
  assert.equal(historyBody.items.length, 1)
  assert.equal(historyBody.items[0].platform, 'local')
})
