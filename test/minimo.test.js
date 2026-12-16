const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { once } = require('events')
const { HistoryService } = require('../src/history-service')
const { MetadataCache } = require('../src/metadata-cache')
const { MusicService } = require('../src/music-service')
const { mapTrack } = require('../src/providers/netease/mapper')
const { mapTrack: mapQQTrack } = require('../src/providers/qq/mapper')
const { createProviderRegistry } = require('../src/providers/registry')
const { createQQMusicProvider } = require('../src/providers/qq')
const { createKugouProvider } = require('../src/providers/kugou')
const {
  createNativeKugouClient,
} = require('../src/providers/kugou/native-client')
const {
  mapPlayback: mapKugouPlayback,
  mapTrack: mapKugouTrack,
} = require('../src/providers/kugou/mapper')
const { createUpstreamClient } = require('../src/providers/shared/upstream-client')
const { allowedCorsOrigin, createApp } = require('../src/app')
const { AccountService } = require('../src/accounts/account-service')
const { CredentialVault } = require('../src/security/credential-vault')
const { createEmailSender } = require('../src/services/email-sender')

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

test('QQ uses pay_play rather than download price for VIP playback', () => {
  const free = mapQQTrack({
    mid: 'qq-free',
    name: 'Free track',
    singer: [{ mid: 'artist-1', name: 'Artist' }],
    album: { mid: 'album-1', name: 'Album' },
    interval: 120,
    pay: {
      pay_play: 0,
      price_track: 200,
    },
  })
  const vip = mapQQTrack({
    mid: 'qq-vip',
    name: 'VIP track',
    singer: [{ mid: 'artist-1', name: 'Artist' }],
    album: { mid: 'album-1', name: 'Album' },
    interval: 120,
    pay: {
      pay_play: 1,
      price_track: 200,
    },
  })
  assert.equal(free.vip, false)
  assert.equal(free.fee, 0)
  assert.equal(vip.vip, true)
  assert.equal(vip.fee, 1)
})

test('maps Kugou free and VIP tracks without marking every track VIP', () => {
  const free = mapKugouTrack({
    hash: 'kugou-free',
    songname: 'Free song',
    privilege: 8,
    deprecated: { pay_type: 0 },
  })
  const vip = mapKugouTrack({
    hash: 'kugou-vip',
    songname: 'VIP song',
    privilege: 10,
    deprecated: { pay_type: 3 },
  })
  assert.equal(free.vip, false)
  assert.equal(free.fee, 0)
  assert.equal(vip.vip, true)
  assert.equal(vip.fee, 1)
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
  assert.equal(registry.qq.enabled, true)
})

test('requires an explicit CORS origin in production', () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    assert.equal(
      allowedCorsOrigin('*', 'https://untrusted.example'),
      null,
    )
    assert.equal(
      allowedCorsOrigin(
        'https://music.example.com',
        'https://music.example.com',
      ),
      'https://music.example.com',
    )
    assert.equal(
      allowedCorsOrigin(
        'https://music.example.com',
        'https://untrusted.example',
      ),
      null,
    )
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  }
})

test('enables enhanced QQ and configured Kugou providers', () => {
  const registry = createProviderRegistry({
    qq: { api: createFakeQQApi() },
    kugou: { baseUrl: 'http://127.0.0.1:3400' },
  })

  assert.equal(registry.qq.enabled, true)
  assert.equal(registry.kugou.enabled, true)
  assert.equal(registry.qq.capabilities.playback, true)
  assert.equal(registry.kugou.capabilities.lyrics, true)
})

test('anonymous platform credentials expire after seven days and inactive users are cleaned', () => {
  const accounts = new AccountService({
    service: {},
    databaseFile: ':memory:',
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 12).toString('base64'),
    }),
    emailSender: { configured: false },
  })
  const session = accounts.createAnonymousSession()
  const userId = session.user.id
  accounts.savePlatformAccount(userId, {
    platform: 'netease',
    platformUserId: 'netease-user',
    nickname: 'Netease User',
    avatarUrl: '',
    cookie: 'MUSIC_U=encrypted',
    expiresAt: null,
    membership: null,
  })
  assert.equal(
    accounts.getPlatformCookie(userId, 'netease'),
    'MUSIC_U=encrypted',
  )
  const credential = accounts.db
    .prepare(
      `SELECT c.expires_at
       FROM platform_credentials c
       JOIN platform_accounts a ON a.id = c.platform_account_id
       WHERE a.user_id = ? AND a.platform = 'netease'`,
    )
    .get(userId)
  const remaining = Number(credential.expires_at) - Date.now()
  assert.ok(remaining > 6 * 24 * 60 * 60 * 1000)
  assert.ok(remaining <= 7 * 24 * 60 * 60 * 1000 + 5_000)

  accounts.db
    .prepare('UPDATE platform_credentials SET expires_at = ?')
    .run(Date.now() - 1)
  assert.equal(accounts.getPlatformCookie(userId, 'netease'), null)
  assert.equal(
    accounts.db
      .prepare(
        `SELECT status FROM platform_accounts
         WHERE user_id = ? AND platform = 'netease'`,
      )
      .get(userId).status,
    'expired',
  )

  accounts.revokeSession(session.token)
  accounts.db
    .prepare('UPDATE minimo_users SET last_seen_at = ? WHERE id = ?')
    .run(Date.now() - 31 * 24 * 60 * 60 * 1000, userId)
  const cleanup = accounts.cleanupInactiveAnonymousUsers()
  assert.equal(cleanup.deletedUsers, 1)
  assert.equal(
    accounts.db
      .prepare('SELECT COUNT(*) AS count FROM minimo_users WHERE id = ?')
      .get(userId).count,
    0,
  )
})

test('anonymous Minimo sessions isolate encrypted QQ bindings', async () => {
  const provider = {
    async getQrKey() {
      return { key: 'provider-key', type: 'qq' }
    },
    async createQr() {
      return { qrImage: 'data:image/png;base64,dGVzdA==' }
    },
    async checkQr() {
      return {
        code: 200,
        cookie: 'uin=12345; qqmusic_key=private-token',
        profile: { nickname: 'QQ Test' },
      }
    },
    async getSession() {
      return {
        loggedIn: true,
        accountId: '12345',
        profile: {
          id: '12345',
          nickname: 'QQ Test',
          avatarUrl: '',
        },
        membership: {
          status: 'vip',
          tier: 'svip',
          level: 6,
          year: true,
          expiresAt: Date.now() + 86_400_000,
          verifiedAt: Date.now(),
        },
      }
    },
    async cancelQr() {
      return { cancelled: true }
    },
  }
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-accounts-'),
  )
  const accounts = new AccountService({
    service: { getProvider: () => provider },
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 7).toString('base64'),
    }),
  })
  const userOne = accounts.createAnonymousSession()
  const userTwo = accounts.createAnonymousSession()
  assert.notEqual(userOne.user.id, userTwo.user.id)

  const qr = await accounts.createQQQr(userOne.user.id)
  const result = await accounts.getQQQrStatus(
    qr.loginId,
    userOne.user.id,
  )
  assert.equal(result.status, 'success')
  assert.equal(result.account.nickname, 'QQ Test')
  assert.equal(result.account.id, '12345')
  assert.equal(result.account.membership.status, 'vip')
  assert.equal(result.account.membership.tier, 'svip')
  assert.equal('cookie' in result, false)

  assert.equal(
    accounts.getQQCookie(userOne.user.id),
    'uin=12345; qqmusic_key=private-token',
  )
  assert.equal(accounts.getQQCookie(userTwo.user.id), null)
  assert.equal(
    (await accounts.getQQStatus(userTwo.user.id)).connected,
    false,
  )
  assert.equal(
    (await accounts.getQQStatus(userOne.user.id)).account.membership.status,
    'vip',
  )

  const credential = accounts.db
    .prepare(
      'SELECT encrypted_payload FROM platform_credentials LIMIT 1',
    )
    .get()
  assert.equal(
    String(credential.encrypted_payload).includes('private-token'),
    false,
  )

  accounts.unbindQQ(userOne.user.id)
  assert.equal(
    (await accounts.getQQStatus(userOne.user.id)).connected,
    false,
  )
  assert.equal(
    accounts.db
      .prepare('SELECT COUNT(*) AS count FROM platform_credentials')
      .get().count,
    0,
  )
})

test('QQ provider ignores a global environment Cookie', async () => {
  const previous = process.env.QQ_MUSIC_COOKIE
  process.env.QQ_MUSIC_COOKIE = 'uin=12345; qqmusic_key=environment-token'
  try {
    const api = createFakeQQApi()
    const provider = createQQMusicProvider({ api })
    const session = await provider.getSession({})
    assert.equal(session.configured, false)
    assert.equal(session.credentialSource, 'none')
    assert.equal(session.cookie, null)
    assert.equal(session.validated, false)
    assert.equal(session.validation, 'cookie-missing')
    assert.equal(api.calls.status, null)
  } finally {
    if (previous === undefined) {
      delete process.env.QQ_MUSIC_COOKIE
    } else {
      process.env.QQ_MUSIC_COOKIE = previous
    }
  }
})

test('HTTP API cancels QQ QR sessions, isolates duplicate bindings and unbinds', async (t) => {
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-qq-lifecycle-'),
  )
  let qrMode = 'waiting'
  const api = createQQAccountFlowApi(() => qrMode)
  const { app, services } = createApp({
    historyFile: path.join(directory, 'history.json'),
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 10).toString('base64'),
    }),
    providers: { qq: { api } },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')

  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const createSession = async () => {
    const response = await fetch(`${baseUrl}/v1/auth/anonymous`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith('minimo_session='))
    assert.ok(cookie)
    return cookie.split(';')[0]
  }
  const createQr = async (cookie) => {
    const response = await fetch(`${baseUrl}/v1/accounts/qq/qr`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({ type: 'qq' }),
    })
    assert.equal(response.status, 201)
    return response.json()
  }
  const getQrStatus = (loginId, cookie) =>
    fetch(`${baseUrl}/v1/accounts/qq/qr/${loginId}`, {
      headers: { Cookie: cookie },
    })

  const userACookie = await createSession()
  const recordedHistory = await fetch(`${baseUrl}/v1/history`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: userACookie,
    },
    body: JSON.stringify({
      track: {
        platform: 'local',
        id: 'local-history-1',
        title: 'Private local history',
      },
    }),
  })
  assert.equal(recordedHistory.status, 409)

  const waitingQr = await createQr(userACookie)
  const waiting = await getQrStatus(waitingQr.loginId, userACookie)
  assert.equal(waiting.status, 200)
  assert.equal((await waiting.json()).status, 'waiting')

  const cancel = await fetch(
    `${baseUrl}/v1/accounts/qq/qr/${waitingQr.loginId}`,
    {
      method: 'DELETE',
      headers: { Cookie: userACookie },
    },
  )
  assert.equal(cancel.status, 200)
  assert.equal((await cancel.json()).cancelled, true)
  const cancelled = await getQrStatus(waitingQr.loginId, userACookie)
  assert.equal((await cancelled.json()).status, 'cancelled')

  qrMode = 'success'
  const connectedQr = await createQr(userACookie)
  const connected = await getQrStatus(connectedQr.loginId, userACookie)
  const connectedBody = await connected.json()
  assert.equal(connected.status, 200)
  assert.equal(connectedBody.status, 'success')
  assert.equal(connectedBody.account.id, '12345')
  assert.equal('cookie' in connectedBody, false)

  const userBCookie = await createSession()
  const userAHistory = await fetch(`${baseUrl}/v1/history`, {
    headers: { Cookie: userACookie },
  }).then((response) => response.json())
  const userBHistory = await fetch(`${baseUrl}/v1/history`, {
    headers: { Cookie: userBCookie },
  }).then((response) => response.json())
  assert.equal(userAHistory.localOnly, true)
  assert.equal(userAHistory.items.length, 0)
  assert.equal(userBHistory.items.length, 0)

  const duplicateQr = await createQr(userBCookie)
  const duplicate = await getQrStatus(duplicateQr.loginId, userBCookie)
  const duplicateBody = await duplicate.json()
  assert.equal(duplicate.status, 200)
  assert.equal(duplicateBody.status, 'success')
  assert.equal(duplicateBody.account.id, '12345')

  const ignoredHeaderCookie = await fetch(
    `${baseUrl}/v1/session/qq/status`,
    {
      headers: {
        Cookie: userBCookie,
        'X-Music-Cookie': 'uin=12345; qqmusic_key=caller-token',
      },
    },
  )
  const ignoredSession = await ignoredHeaderCookie.json()
  assert.equal(ignoredSession.configured, true)
  assert.equal(ignoredSession.loggedIn, true)
  assert.equal(ignoredSession.cookie, null)

  const unbind = await fetch(`${baseUrl}/v1/accounts/qq`, {
    method: 'DELETE',
    headers: { Cookie: userACookie },
  })
  assert.equal(unbind.status, 200)
  assert.equal((await unbind.json()).unbound, true)
  const disconnected = await fetch(
    `${baseUrl}/v1/accounts/qq/status`,
    {
      headers: { Cookie: userACookie },
    },
  )
  assert.equal((await disconnected.json()).connected, false)
  const userBStillConnected = await fetch(
    `${baseUrl}/v1/accounts/qq/status`,
    {
      headers: { Cookie: userBCookie },
    },
  ).then((response) => response.json())
  assert.equal(userBStillConnected.connected, true)
  assert.equal(
    services.accounts.db
      .prepare('SELECT COUNT(*) AS count FROM platform_credentials')
      .get().count,
    1,
  )
})

test('QQ provider maps enhanced search, detail, lyrics, playback and session', async () => {
  const api = createFakeQQApi()
  const provider = createQQMusicProvider({ api })
  const search = await provider.search({ keyword: 'QQ', limit: 10 })
  assert.equal(search.platform, 'qq')
  assert.equal(search.tracks[0].id, 'qq-1')
  assert.equal(search.tracks[0].title, 'QQ Song')
  assert.equal(search.tracks[0].artists[0].platform, 'qq')
  assert.equal(search.tracks[0].durationMs, 180000)

  const track = await provider.getTrack({ id: 'qq-1' })
  assert.equal(track.album.title, 'QQ Album')

  const lyrics = await provider.getLyrics({ id: 'qq-1' })
  assert.equal(lyrics.lrc, '[00:01.00]QQ lyric')
  assert.equal(lyrics.translation, '[00:01.00]翻译')
  assert.match(lyrics.wordLyric, /QrcInfos/)

  const playback = await provider.resolvePlayback({
    id: 'qq-1',
    cookie: 'uin=12345; qqmusic_key=token',
  })
  assert.equal(
    playback.directUrl,
    'https://audio.example.com/qq.mp3?vkey=test',
  )
  assert.equal(playback.proxyUrl, '/v1/media/qq/qq-1')
  assert.equal(playback.available, true)
  assert.equal(api.calls.playback.type, '128')
  assert.equal(
    api.calls.playback.cookie,
    'uin=12345; qqmusic_key=token',
  )

  const session = await provider.getSession({
    cookie: 'uin=12345; qqmusic_key=token',
  })
  assert.equal(session.loggedIn, true)
  assert.equal(session.accountId, '12345')
  assert.equal(session.cookie, null)
  assert.equal(session.credentialSource, 'request')
  assert.equal(session.validated, true)
  assert.equal(session.membership.status, 'vip')
  assert.equal(session.membership.tier, 'svip')

  const anonymousPlayback = await provider.resolvePlayback({ id: 'qq-1' })
  assert.equal(anonymousPlayback.available, true)
  assert.equal(
    anonymousPlayback.directUrl,
    'https://audio.example.com/qq.mp3?vkey=test',
  )
  assert.equal(api.calls.playback.cookie, '')
})

test('QQ provider exposes the enhanced QR login flow', async () => {
  const provider = createQQMusicProvider({ api: createFakeQQApi() })
  const createdKey = await provider.getQrKey()
  const createdQr = await provider.createQr({ key: createdKey.key })
  assert.match(createdQr.qrImage, /^data:image\/png;base64,/)

  const waiting = await provider.checkQr({ key: createdKey.key })
  assert.equal(waiting.code, 801)

  const success = await provider.checkQr({ key: createdKey.key })
  assert.equal(success.code, 200)
  assert.equal(success.loggedIn, true)
  assert.equal(success.accountId, '12345')
  assert.match(success.cookie, /qqmusic_key=/)

  const expired = await provider.checkQr({ key: 'missing-qr-session' })
  assert.equal(expired.code, 800)
  assert.match(expired.message, /已过期/)
  assert.equal(expired.reason, 'QR_SESSION_EXPIRED')
})

test('QQ provider maps track comments using the numeric song id', async () => {
  const calls = []
  const provider = createQQMusicProvider({
    api: createFakeQQApi(),
    songCommentLoader: async (payload) => {
      calls.push(payload)
      return {
        code: 0,
        comment: {
          commenttotal: 0,
          commentlist: [
            {
              commentid: 'comment-1',
              rootcommentcontent: 'QQ 评论内容',
              time: 1_700_000_000,
              encrypt_uin: 'user-1',
              nick: 'QQ 听众',
              avatarurl: 'https://example.com/comment-avatar.jpg',
              praisenum: 2,
            },
          ],
        },
        hot_comment: {
          commenttotal: 1,
          commentlist: [],
        },
      }
    },
  })

  const result = await provider.getTrackComments({
    id: 'qq-1',
    offset: 0,
    limit: 20,
  })
  assert.equal(calls[0].songId, '718420948')
  assert.equal(calls[0].page, 1)
  assert.equal(result.platform, 'qq')
  assert.equal(result.comments[0].content, 'QQ 评论内容')
  assert.equal(result.comments[0].user.nickname, 'QQ 听众')
  assert.equal(result.total, 1)
})

test('QQ provider asks for login only when anonymous playback is denied', async () => {
  const api = createFakeQQApi()
  api.song_url = async () => ({
    status: 200,
    body: {
      code: 200,
      data: [{ mid: 'qq-1', url: '' }],
      message: '需要登录',
    },
  })
  const provider = createQQMusicProvider({ api })
  const playback = await provider.resolvePlayback({ id: 'qq-1' })
  assert.equal(playback.available, false)
  assert.equal(
    playback.reasonCode,
    'QQ_LOGIN_OR_ENTITLEMENT_REQUIRED',
  )
  assert.match(playback.reason, /无法匿名播放/)
  assert.equal(playback.upstreamReason, '需要登录')
})

test('QQ provider exposes charts and playlist browsing', async () => {
  const provider = createQQMusicProvider({ api: createFakeQQApi() })
  const charts = await provider.listCharts({})
  assert.equal(charts.charts[0].id, '62')
  assert.equal(charts.charts[0].name, '飙升榜')

  const chart = await provider.getChart({
    id: '62',
    period: '2026-12-02',
    limit: 5,
  })
  assert.equal(chart.chart.tracks[0].id, 'qq-1')

  const categories = await provider.listPlaylistCategories({})
  assert.equal(categories.categories[0].id, '74')

  const playlists = await provider.listPlaylists({
    categoryId: '74',
    page: 1,
    limit: 3,
  })
  assert.equal(playlists.playlists[0].id, '7506006231')

  const playlist = await provider.getPlaylist({
    id: '7506006231',
  })
  assert.equal(playlist.playlist.name, 'QQ Playlist')
  assert.equal(playlist.playlist.tracks[0].id, 'qq-1')
})

test('QQ provider resolves artists and maps album details', async () => {
  let commentCall = null
  const provider = createQQMusicProvider({
    api: createFakeQQApi(),
    albumPageLoader: async () =>
      `<script>window.__INITIAL_DATA__ = ${JSON.stringify({
        detail: {
          albumMid: 'qq-album-mid',
          albumName: 'QQ Album Detail',
          title: 'QQ Album Detail',
          picurl: '//y.qq.com/cover.jpg',
          singer: [
            {
              mid: 'qq-artist-mid',
              name: 'QQ Artist',
              singerID: 777,
            },
          ],
          company: 'QQ Records',
          ctime: '2026-12-01',
          desc: 'QQ album description',
          albumType: '录音室专辑',
          language: '国语',
        },
      })};</script>`,
    albumCommentLoader: async (params) => {
      commentCall = params
      return {
        code: 0,
        topic_name: 'QQ Album Detail',
        comment: {
          commenttotal: 2,
          commentlist: [
            {
              commentid: 'comment-1',
              rootcommentcontent: 'QQ album comment',
              time: 1_796_600_000,
              nick: 'QQ Listener',
              avatarurl: '//y.qq.com/avatar.jpg',
              praisenum: 3,
            },
          ],
        },
        hot_comment: {
          commenttotal: 1,
          commentlist: [],
        },
      }
    },
  })

  const result = await provider.listArtistAlbums({
    artistName: 'QQ Artist',
    limit: 8,
  })
  assert.equal(result.artist.id, 'qq-artist-mid')
  assert.equal(result.albums[0].id, 'qq-album-mid')
  assert.equal(result.albums[0].title, 'QQ Other Album')
  assert.equal(result.albums[0].platform, 'qq')

  const album = await provider.getAlbum({ id: 'qq-album-mid' })
  assert.equal(album.album.platform, 'qq')
  assert.equal(album.album.title, 'QQ Album Detail')
  assert.equal(album.album.company, 'QQ Records')
  assert.equal(album.album.artist.id, 'qq-artist-mid')
  assert.equal(album.album.tracks[0].id, 'qq-1')

  const comments = await provider.getAlbumComments({
    id: 'qq-album-mid',
    externalId: '97987815',
    offset: 0,
    limit: 20,
  })
  assert.equal(commentCall.albumId, '97987815')
  assert.equal(comments.comments[0].content, 'QQ album comment')
  assert.equal(comments.comments[0].user.nickname, 'QQ Listener')
  assert.equal(comments.total, 2)
})

test('Kugou provider maps two-step lyrics and playback', async (t) => {
  const song = {
    FileHash: 'kg-1',
    SongName: 'Kugou Song',
    SingerName: 'Kugou Artist',
    AlbumID: 10,
    AlbumName: 'Kugou Album',
    Duration: 90,
    Image: 'https://image.example.com/{size}.jpg',
  }
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/search') {
      return { data: { total: 1, lists: [song] } }
    }
    if (url.pathname === '/privilege/lite') {
      return { status: 1, data: [song], quality_vip: [] }
    }
    if (url.pathname === '/search/lyric') {
      return { data: { candidates: [{ id: 'lyric-1', accesskey: 'key-1' }] } }
    }
    if (url.pathname === '/lyric') {
      return { data: { decodeContent: '[00:01.00]Kugou lyric' } }
    }
    if (url.pathname === '/song/url') {
      return { data: { url: 'https://audio.example.com/kugou.mp3' } }
    }
    return { code: 404 }
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const search = await provider.search({ keyword: 'Kugou', limit: 10 })
  assert.equal(search.tracks[0].id, 'kg-1')
  assert.equal(search.tracks[0].artists[0].name, 'Kugou Artist')
  assert.equal(search.tracks[0].coverUrl, 'https://image.example.com/400.jpg')

  const track = await provider.getTrack({ id: 'kg-1' })
  assert.equal(track.album.title, 'Kugou Album')

  const lyrics = await provider.getLyrics({ id: 'kg-1' })
  assert.equal(lyrics.lrc, '[00:01.00]Kugou lyric')

  const playback = await provider.resolvePlayback({ id: 'kg-1' })
  assert.equal(playback.directUrl, 'https://audio.example.com/kugou.mp3')
  assert.equal(playback.proxyUrl, '/v1/media/kugou/kg-1')

  const session = await provider.getSession({
    cookie: 'userid=777; token=test-token',
  })
  assert.equal(session.loggedIn, true)
  assert.equal(session.accountId, '777')
})

test('Kugou native client accepts the lyrics errcode=200 success marker', async () => {
  const client = createNativeKugouClient({
    requestFactory: async (config) => {
      if (config.url === '/v1/search') {
        return {
          status: 200,
          body: {
            status: 200,
            errcode: 200,
            candidates: [
              {
                id: 'lyric-1',
                accesskey: 'key-1',
              },
            ],
          },
          cookie: [],
          headers: {},
        }
      }
      return {
        status: 200,
        body: {
          status: 200,
          error_code: 0,
          decodeContent: '[00:01.00]Native lyric',
        },
        cookie: [],
        headers: {},
      }
    },
  })

  const search = await client.get('/search/lyric', {
    params: { hash: 'kg-native' },
  })
  assert.equal(search.errcode, 200)
  assert.equal(search.candidates[0].id, 'lyric-1')

  const lyric = await client.get('/lyric', {
    params: {
      id: search.candidates[0].id,
      accesskey: search.candidates[0].accesskey,
      fmt: 'lrc',
      decode: true,
    },
  })
  assert.equal(lyric.decodeContent, '[00:01.00]Native lyric')
})

test('Kugou provider drops invalid device cookies before playback', async (t) => {
  let playbackCookie = ''
  const upstream = await createFakeUpstream((url, req) => {
    if (url.pathname === '/register/dev') {
      return {
        __headers: {
          'Set-Cookie': [
            'dfid=undefined; Path=/',
            'KUGOU_API_MID=device-mid; Path=/',
          ],
        },
        status: 1,
        data: {},
      }
    }
    if (url.pathname === '/privilege/lite') {
      return {
        status: 1,
        data: [
          {
            hash: 'kg-cookie',
            name: 'Cookie Song',
            singername: 'Artist',
            album_id: '1',
            album_name: 'Album',
            album_audio_id: '2',
          },
        ],
      }
    }
    if (url.pathname === '/song/url') {
      playbackCookie = String(req.headers.cookie || '')
      return {
        status: 1,
        data: { url: 'https://audio.example.com/cookie.mp3' },
      }
    }
    return { data: {} }
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const playback = await provider.resolvePlayback({ id: 'kg-cookie' })
  assert.equal(playback.available, true)
  assert.equal(playbackCookie.includes('dfid=undefined'), false)
  assert.equal(playbackCookie.includes('KUGOU_API_MID=device-mid'), true)
})

test('Kugou playback keeps a string business error as the reason', () => {
  const playback = mapKugouPlayback(
    {
      status: 0,
      error_code: 20010,
      data: '本次请求需要验证',
    },
    { id: 'kg-error' },
  )
  assert.equal(playback.available, false)
  assert.equal(playback.reason, '本次请求需要验证')

  const loginRequired = mapKugouPlayback(
    {
      status: 0,
      errcode: 20028,
      error: '本次请求需要验证',
    },
    { id: 'kg-login-required' },
  )
  assert.equal(loginRequired.reasonCode, 'KUGOU_AUTH_REQUIRED')
  assert.match(loginRequired.reason, /不需要 VIP/)

  const accountRequired = mapKugouPlayback(
    {
      status: 2,
      fail_process: ['pkg', 'buy'],
    },
    { id: 'kg-account-required' },
  )
  assert.equal(
    accountRequired.reasonCode,
    'KUGOU_AUTH_OR_ENTITLEMENT_REQUIRED',
  )
  assert.match(accountRequired.reason, /登录账号/)
})

test('Kugou retries new playback route when legacy route returns no URL', async (t) => {
  let newPlaybackCalled = false
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/privilege/lite') {
      return {
        data: [
          {
            hash: 'kg-new-url',
            name: 'New URL Song',
            privilege: 9,
          },
        ],
        quality_vip: [
          {
            hash: 'kg-new-url',
            qualities: [
              {
                quality: '128',
                exists: true,
                obtainable: true,
                need_vip: false,
                status: 1,
              },
            ],
          },
        ],
      }
    }
    if (url.pathname === '/register/dev') {
      return { status: 1, data: {} }
    }
    if (url.pathname === '/song/url') {
      return { status: 2, fail_process: ['pkg', 'buy'] }
    }
    if (url.pathname === '/song/url/new') {
      newPlaybackCalled = true
      return {
        status: 1,
        data: { url: 'https://audio.example.com/kugou-new.mp3' },
      }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const playback = await provider.resolvePlayback({
    id: 'kg-new-url',
    cookie: 'userid=1; token=test',
  })
  assert.equal(newPlaybackCalled, true)
  assert.equal(playback.available, true)
  assert.equal(
    playback.directUrl,
    'https://audio.example.com/kugou-new.mp3',
  )
})

test('Kugou uses the explicit authenticated playback chain before encrypted playback', async (t) => {
  const calls = {
    verify: null,
    songAuth: null,
    authUrl: null,
    newer: false,
  }
  const upstream = await createFakeUpstream((url, req) => {
    if (url.pathname === '/register/dev') {
      return { status: 1, data: {} }
    }
    if (url.pathname === '/privilege/lite') {
      return { data: [], quality_vip: [] }
    }
    if (url.pathname === '/song/url') {
      return {
        status: 2,
        fail_process: ['pkg', 'buy'],
      }
    }
    if (url.pathname === '/user/verify') {
      calls.verify = {
        cookie: String(req.headers.cookie || ''),
      }
      return {
        __headers: {
          'Set-Cookie': ['auth=verified-auth; Path=/'],
        },
        status: 1,
        data: { auth: 'verified-auth' },
      }
    }
    if (url.pathname === '/song/auth') {
      calls.songAuth = {
        params: Object.fromEntries(url.searchParams),
        cookie: String(req.headers.cookie || ''),
      }
      return {
        status: 1,
        data: {
          auth: 'song-auth',
          open_time: 12345,
        },
      }
    }
    if (url.pathname === '/song/url/auth') {
      calls.authUrl = {
        params: Object.fromEntries(url.searchParams),
        cookie: String(req.headers.cookie || ''),
      }
      return {
        status: 1,
        data: {
          url: 'https://audio.example.com/kugou-auth.mp3',
        },
      }
    }
    if (url.pathname === '/song/url/new') {
      calls.newer = true
      return {
        __httpStatus: 502,
        status: 0,
      }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const playback = await provider.resolvePlayback({
    id: 'kg-auth-url',
    cookie: 'userid=1; token=login-token',
  })

  assert.equal(playback.available, true)
  assert.equal(
    playback.directUrl,
    'https://audio.example.com/kugou-auth.mp3',
  )
  assert.equal(playback.source, 'kugou-auth-url')
  assert.equal(calls.verify.cookie.includes('userid=1'), true)
  assert.equal(calls.songAuth.params.hash, 'kg-auth-url')
  assert.equal(calls.songAuth.params.auth, 'verified-auth')
  assert.ok(Number(calls.songAuth.params.timestamp) > 0)
  assert.equal(
    calls.songAuth.cookie.includes('auth=verified-auth'),
    true,
  )
  assert.equal(calls.authUrl.params.quality, '128')
  assert.equal(calls.authUrl.params.auth, 'song-auth')
  assert.equal(calls.authUrl.params.open_time, '12345')
  assert.equal(calls.newer, false)
})

test('Kugou uses quality_vip free_song and account VIP detail', async (t) => {
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/privilege/lite') {
      return {
        status: 1,
        data: [
          {
            hash: 'kg-privilege',
            name: 'Privilege Song',
            privilege: 10,
            pay_type: 0,
          },
        ],
        quality_vip: [
          {
            hash: 'kg-privilege',
            free_song: true,
            free_qualities: ['128'],
            vip_qualities: [],
            qualities: [
              {
                quality: '128',
                exists: true,
                obtainable: true,
                need_vip: false,
                require_vip_type: '',
                status: 1,
              },
              {
                quality: 'flac',
                exists: true,
                obtainable: false,
                need_vip: true,
                require_vip_type: 'concept',
                status: 0,
              },
            ],
          },
        ],
      }
    }
    if (url.pathname === '/user/vip/detail') {
      return {
        status: 1,
        data: {
          vip_type: 6,
          vip_end_time: 1797955200,
        },
      }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const track = await provider.getTrack({
    id: 'kg-privilege',
    cookie: '',
  })
  assert.equal(track.vip, false)
  assert.equal(track.extras.freeSong, true)
  assert.equal(track.privilege.isFree, true)
  assert.equal(track.privilege.qualities[1].requiresVip, true)

  const vip = await provider.getVipInfo({
    cookie: 'userid=1; token=test',
  })
  assert.equal(vip.isVip, true)
  assert.equal(vip.superVip, true)
  assert.equal(vip.vipType, 6)
})

test('Kugou VIP badge is false for any free quality and unknown permission', async (t) => {
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname !== '/privilege/lite') return {}
    const hash = String(url.searchParams.get('hash') || '')
    if (hash.includes('kg-all-vip')) {
      return {
        data: [
          {
            hash: 'kg-all-vip',
            name: 'All VIP',
            privilege: 10,
          },
        ],
        quality_vip: [
          {
            hash: 'kg-all-vip',
            qualities: [
              {
                quality: '128',
                exists: true,
                need_vip: true,
                obtainable: false,
                require_vip_type: 'concept',
                status: 0,
              },
              {
                quality: '320',
                exists: true,
                need_vip: true,
                obtainable: false,
                require_vip_type: 'concept',
                status: 0,
              },
            ],
          },
        ],
      }
    }
    return {
      data: [
        {
          hash: 'kg-unknown',
          name: 'Unknown',
          privilege: 10,
        },
      ],
      quality_vip: [],
    }
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const allVip = await provider.getTrack({ id: 'kg-all-vip' })
  assert.equal(allVip.vip, true)
  assert.equal(allVip.privilege.permissionKnown, true)
  assert.equal(allVip.privilege.vipRequired, true)
  assert.equal(allVip.privilege.songAvailability, false)

  const unknown = await provider.getTrack({ id: 'kg-unknown' })
  assert.equal(unknown.vip, false)
  assert.equal(unknown.privilege.permissionKnown, false)
})

test('Kugou provider exposes charts and playlist browsing', async (t) => {
  const song = {
    FileHash: 'kg-browse-song',
    SongName: 'Browse Song',
    SingerName: 'Browse Artist',
    AlbumName: 'Browse Album',
    Duration: 120,
  }
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/rank/list') {
      return {
        status: 1,
        data: {
          info: [
            {
              rankid: 8888,
              rank_cid: 1001,
              rankname: 'Kugou Top',
              album_img_9: 'https://img.example.com/{size}.jpg',
              update_frequency: '每天',
              haschildren: 0,
            },
          ],
        },
      }
    }
    if (url.pathname === '/rank/info') {
      return {
        status: 1,
        data: {
          rankid: 8888,
          rank_cid: 1001,
          rankname: 'Kugou Top',
          update_frequency: '每天',
        },
      }
    }
    if (url.pathname === '/rank/audio') {
      return { status: 1, data: { songlist: [song] } }
    }
    if (url.pathname === '/playlist/tags') {
      return {
        status: 1,
        data: [
          {
            tag_name: '主题',
            son: [{ tag_id: 12, tag_name: '经典' }],
          },
        ],
      }
    }
    if (url.pathname === '/top/playlist') {
      return {
        status: 1,
        data: {
          has_next: true,
          special_list: [
            {
              global_collection_id: 'collection_1',
              specialname: 'Browse Playlist',
              imgurl: 'https://img.example.com/{size}.jpg',
              play_count: 10,
              count: 1,
            },
          ],
        },
      }
    }
    if (url.pathname === '/playlist/detail') {
      return {
        data: [
          {
            global_collection_id: 'collection_1',
            name: 'Browse Playlist',
            pic: 'https://img.example.com/{size}.jpg',
            count: 1,
          },
        ],
      }
    }
    if (url.pathname === '/playlist/track/all') {
      return { data: { songs: [song] } }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const charts = await provider.listCharts({})
  assert.equal(charts.charts[0].id, '8888')
  assert.equal(charts.charts[0].coverImgUrl, 'https://img.example.com/240.jpg')

  const chart = await provider.getChart({
    id: '8888',
    rankCid: '1001',
  })
  assert.equal(chart.chart.tracks[0].title, 'Browse Song')

  const categories = await provider.listPlaylistCategories({})
  assert.equal(categories.categories[0].id, '12')

  const playlists = await provider.listPlaylists({ limit: 3 })
  assert.equal(playlists.playlists[0].id, 'collection_1')

  const playlist = await provider.getPlaylist({ id: 'collection_1' })
  assert.equal(playlist.playlist.tracks[0].id, 'kg-browse-song')
})

test('Kugou provider resolves artist albums and maps album details', async (t) => {
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/search') {
      assert.equal(url.searchParams.get('type'), 'author')
      return {
        status: 1,
        data: {
          lists: [
            {
              AuthorId: 3520,
              AuthorName: 'Kugou Artist',
              Heat: 100,
            },
          ],
        },
      }
    }
    if (url.pathname === '/artist/albums') {
      return {
        status: 1,
        total: 1,
        data: [
          {
            album_id: 960399,
            album_name: 'Kugou Album',
            sizable_cover: 'http://img.example.com/{size}.jpg',
            publish_date: '2008-10-15',
            publish_company: 'Kugou Records',
            intro: 'Kugou album introduction',
            type: '录音室专辑',
            authors: [
              { author_id: 3520, author_name: 'Kugou Artist' },
            ],
          },
        ],
      }
    }
    if (url.pathname === '/album/detail') {
      return {
        status: 1,
        data: [
          {
            album_id: '960399',
            album_name: 'Kugou Album',
            sizable_cover: 'http://img.example.com/{size}.jpg',
            publish_date: '2008-10-15',
            publish_company: 'Kugou Records',
            intro: 'Kugou album introduction',
            type: '录音室专辑',
            language: '国语',
            authors: [
              { author_id: 3520, author_name: 'Kugou Artist' },
            ],
          },
        ],
      }
    }
    if (url.pathname === '/album/songs') {
      return {
        status: 1,
        data: {
          total: 1,
          songs: [
            {
              audio_info: {
                hash: 'kg-album-track',
                duration: 180000,
              },
              base: {
                audio_name: 'Album Track',
                album_id: '960399',
                album_name: 'Kugou Album',
                album_audio_id: '12345',
              },
              album_info: {
                album_name: 'Kugou Album',
                cover: 'http://img.example.com/{size}.jpg',
              },
              authors: [
                { author_id: 3520, author_name: 'Kugou Artist' },
              ],
            },
          ],
        },
      }
    }
    if (url.pathname === '/comment/album') {
      return {
        status: 1,
        count: 1,
        list: [
          {
            id: 14557035,
            content: 'Kugou album comment',
            addtime: '2026-12-07 16:42:06',
            user_id: 123,
            user_name: 'Kugou Listener',
            user_pic: 'http://img.example.com/avatar.jpg',
            like: { likenum: 4, haslike: false },
          },
        ],
        hot_list: [],
      }
    }
    if (url.pathname === '/privilege/lite') {
      return { data: [], quality_vip: [] }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const result = await provider.listArtistAlbums({
    artistName: 'Kugou Artist',
    limit: 8,
  })
  assert.equal(result.artist.id, '3520')
  assert.equal(result.albums[0].id, '960399')
  assert.equal(result.albums[0].title, 'Kugou Album')
  assert.equal(
    result.albums[0].coverUrl,
    'http://img.example.com/400.jpg',
  )

  const album = await provider.getAlbum({ id: '960399' })
  assert.equal(album.album.platform, 'kugou')
  assert.equal(album.album.title, 'Kugou Album')
  assert.equal(album.album.artist.id, '3520')
  assert.equal(album.album.tracks[0].id, 'kg-album-track')
  assert.equal(album.album.tracks[0].title, 'Album Track')

  const comments = await provider.getAlbumComments({
    id: '960399',
    offset: 0,
    limit: 20,
  })
  assert.equal(comments.comments[0].content, 'Kugou album comment')
  assert.equal(comments.comments[0].user.nickname, 'Kugou Listener')
  assert.equal(comments.comments[0].likedCount, 4)
  assert.equal(comments.total, 1)
})

test('uses the Kugou upstream business error text instead of a generic 502', async (t) => {
  const upstream = await createFakeUpstream(() => ({
    __httpStatus: 502,
    status: 0,
    error_code: 20010,
    data: '手机格式不正确',
  }))
  t.after(() => upstream.server.close())

  const client = createUpstreamClient({
    platform: 'kugou',
    baseUrl: upstream.baseUrl,
  })
  await assert.rejects(
    client.get('/captcha/sent'),
    (error) => {
      assert.equal(error.status, 400)
      assert.equal(error.code, 'KUGOU_UPSTREAM_BUSINESS_ERROR')
      assert.equal(error.message, '手机格式不正确')
      return true
    },
  )
})

test('maps Kugou 20028 to login-required playback instead of throwing 502', async (t) => {
  const upstream = await createFakeUpstream((url) => {
    if (url.pathname === '/privilege/lite') {
      return {
        data: [
          {
            hash: 'kg-login-free',
            name: 'Login Free Song',
            privilege: 8,
          },
        ],
        quality_vip: [
          {
            hash: 'kg-login-free',
            qualities: [
              {
                quality: '128',
                obtainable: true,
                need_vip: false,
                status: 1,
              },
            ],
          },
        ],
      }
    }
    if (url.pathname === '/register/dev') {
      return { status: 1, data: {} }
    }
    if (url.pathname === '/song/url') {
      return {
        __httpStatus: 502,
        status: 0,
        errcode: 20028,
        error: '本次请求需要验证',
      }
    }
    return {}
  })
  t.after(() => upstream.server.close())

  const provider = createKugouProvider({ baseUrl: upstream.baseUrl })
  const playback = await provider.resolvePlayback({
    id: 'kg-login-free',
  })
  assert.equal(playback.available, false)
  assert.equal(playback.reasonCode, 'KUGOU_AUTH_REQUIRED')
  assert.match(playback.reason, /不需要 VIP/)
})

test('MusicService forwards search types and batches unique track ids', async () => {
  const calls = []
  const provider = {
    platform: 'test',
    enabled: true,
    capabilities: {},
    async search(params) {
      calls.push(params)
      return {
        platform: 'test',
        type: params.type,
        items: [{ platform: 'test', id: 'artist-1', name: 'Artist' }],
        total: 1,
        offset: 0,
      }
    },
    async getTracks({ ids }) {
      calls.push({ ids })
      return {
        platform: 'test',
        tracks: ids.map((id) => ({
          platform: 'test',
          id,
          title: `Track ${id}`,
        })),
        missing: [],
      }
    },
  }
  const service = new MusicService({
    registry: { test: provider },
    cache: new MetadataCache(),
  })

  const search = await service.search({
    platform: 'test',
    keyword: 'Artist',
    type: 'artist',
  })
  assert.equal(search.type, 'artist')
  assert.equal(calls[0].type, 'artist')

  const batch = await service.getTracks({
    platform: 'test',
    ids: ['1', '2', '1'],
  })
  assert.deepEqual(
    batch.tracks.map((track) => track.id),
    ['1', '2'],
  )
  assert.deepEqual(calls[1].ids, ['1', '2'])
})

test('MusicService aggregates home sections and retries the default playlist category', async () => {
  const categoryCalls = []
  const provider = {
    platform: 'test',
    enabled: true,
    capabilities: {},
    async getHotSearches() {
      return {
        platform: 'test',
        keywords: [{ keyword: 'Hot', rank: 1 }],
      }
    },
    async listPlaylistCategories() {
      return {
        platform: 'test',
        categories: [{ id: 'scene', name: 'Scene' }],
      }
    },
    async listPlaylists({ categoryId }) {
      categoryCalls.push(categoryId)
      return {
        platform: 'test',
        playlists:
          categoryId === '0'
            ? [{ platform: 'test', id: 'playlist-1', name: 'Mix' }]
            : [],
      }
    },
    async listNewAlbums() {
      return {
        platform: 'test',
        albums: [{ platform: 'test', id: 'album-1', title: 'Album' }],
      }
    },
    async listCharts() {
      return {
        platform: 'test',
        charts: [
          {
            platform: 'test',
            id: 'chart-1',
            name: 'Chart',
          },
        ],
      }
    },
    async getChart() {
      return {
        platform: 'test',
        chart: {
          platform: 'test',
          id: 'chart-1',
          name: 'Chart',
          tracks: [
            { platform: 'test', id: 'track-1', title: 'Track' },
          ],
        },
      }
    },
  }
  const service = new MusicService({
    registry: { test: provider },
    cache: new MetadataCache(),
  })

  const home = await service.getHome({
    platform: 'test',
    limit: 6,
  })
  assert.equal(home.hotSearches[0].keyword, 'Hot')
  assert.equal(home.playlists[0].id, 'playlist-1')
  assert.equal(home.newAlbums[0].id, 'album-1')
  assert.equal(home.featuredChart.tracks[0].id, 'track-1')
  assert.deepEqual(categoryCalls, ['scene', '0'])
  assert.deepEqual(home.partialFailures, [])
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
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 8).toString('base64'),
    }),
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
    true,
  )

  const authResponse = await fetch(`${baseUrl}/v1/auth/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(authResponse.status, 201)
  const sessionCookie = authResponse.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]

  const accountStatus = await fetch(
    `${baseUrl}/v1/accounts/qq/status`,
    {
      headers: { Cookie: sessionCookie },
    },
  )
  assert.equal(accountStatus.status, 200)
  assert.deepEqual(await accountStatus.json(), {
    platform: 'qq',
    connected: false,
    account: null,
  })

  const disabledSearch = await fetch(
    `${baseUrl}/v1/search?platform=qishui&q=test`,
  )
  assert.equal(disabledSearch.status, 501)

  const registerCodeResponse = await fetch(
    `${baseUrl}/v1/auth/register/code`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'history@example.com' }),
    },
  )
  assert.equal(registerCodeResponse.status, 200)
  const registerCodeBody = await registerCodeResponse.json()
  assert.match(registerCodeBody.devCode, /^\d{4}$/)

  const registered = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'history@example.com',
      password: 'history-password',
      code: registerCodeBody.devCode,
    }),
  })
  assert.equal(registered.status, 201)
  const registeredBody = await registered.json()
  assert.equal(registeredBody.user.type, 'registered')
  assert.equal(registeredBody.user.email, 'history@example.com')
  assert.equal(registeredBody.user.emailVerified, true)
  const registeredCookie = registered.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]

  const headers = {
    'Content-Type': 'application/json',
    Cookie: registeredCookie,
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
  assert.equal(historyBody.localOnly, false)
  assert.equal(historyBody.items.length, 1)
  assert.equal(historyBody.items[0].platform, 'local')

  const duplicateRegistration = await fetch(
    `${baseUrl}/v1/auth/register`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'history@example.com',
        password: 'history-password',
      }),
    },
  )
  assert.equal(duplicateRegistration.status, 409)

  await fetch(`${baseUrl}/v1/auth/session`, {
    method: 'DELETE',
    headers: { Cookie: registeredCookie },
  })
  const loginResponse = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'history@example.com',
      password: 'history-password',
    }),
  })
  assert.equal(loginResponse.status, 200)
  const loginCookie = loginResponse.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]
  const loginBody = await loginResponse.json()
  assert.equal(loginBody.user.emailVerified, true)
  const persistedHistory = await fetch(`${baseUrl}/v1/history`, {
    headers: { Cookie: loginCookie },
  }).then((response) => response.json())
  assert.equal(persistedHistory.items.length, 1)
  assert.equal(persistedHistory.items[0].title, 'Local song')

  const deletedHistory = await fetch(
    `${baseUrl}/v1/history/local/local-1`,
    {
      method: 'DELETE',
      headers: { Cookie: loginCookie },
    },
  )
  assert.equal(deletedHistory.status, 200)
  assert.deepEqual(await deletedHistory.json(), { deleted: true })

  const historyAfterDelete = await fetch(
    `${baseUrl}/v1/history`,
    {
      headers: { Cookie: loginCookie },
    },
  ).then((response) => response.json())
  assert.equal(historyAfterDelete.items.length, 0)
})

test('HTTP API dispatches enhanced QQ and configured Kugou providers', async (t) => {
  const kugouUpstream = await createFakeUpstream((url) => {
    if (url.pathname === '/search') {
      return {
        data: {
          total: 1,
          lists: [
            {
              FileHash: 'kg-http',
              SongName: 'Kugou HTTP',
              SingerName: 'Artist',
              AlbumID: 1,
              AlbumName: 'Album',
              Duration: 60,
            },
          ],
        },
      }
    }
    return {}
  })
  t.after(() => kugouUpstream.server.close())

  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-platforms-'),
  )
  const { app } = createApp({
    historyFile: path.join(directory, 'history.json'),
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 9).toString('base64'),
    }),
    providers: {
      qq: { api: createFakeQQApi() },
      kugou: { baseUrl: kugouUpstream.baseUrl },
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')

  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const providers = await fetch(`${baseUrl}/v1/providers`).then((res) =>
    res.json(),
  )
  assert.equal(
    providers.platforms.find((item) => item.platform === 'qq').enabled,
    true,
  )
  assert.equal(
    providers.platforms.find((item) => item.platform === 'kugou').enabled,
    true,
  )

  const qqResult = await fetch(
    `${baseUrl}/v1/search?platform=qq&q=test`,
  ).then((res) => res.json())
  assert.equal(qqResult.tracks[0].id, 'qq-1')

  const qqArtistResult = await fetch(
    `${baseUrl}/v1/search?platform=qq&type=artist&q=test`,
  ).then((res) => res.json())
  assert.equal(qqArtistResult.type, 'artist')
  assert.equal(qqArtistResult.artists[0].name, 'QQ Artist')

  const qqBatch = await fetch(
    `${baseUrl}/v1/tracks/qq/batch?ids=qq-1,qq-1`,
  ).then((res) => res.json())
  assert.deepEqual(
    qqBatch.tracks.map((track) => track.id),
    ['qq-1'],
  )

  const invalidType = await fetch(
    `${baseUrl}/v1/search?platform=qq&type=video&q=test`,
  )
  assert.equal(invalidType.status, 400)

  const kugouResult = await fetch(
    `${baseUrl}/v1/search?platform=kugou&q=test`,
  ).then((res) => res.json())
  assert.equal(kugouResult.tracks[0].id, 'kg-http')
})

function createFakeQQApi() {
  const song = {
    id: 718420948,
    mid: 'qq-1',
    name: 'QQ Song',
    singer: [{ mid: 'artist-1', name: 'QQ Artist' }],
    album: { mid: 'album-1', name: 'QQ Album' },
    interval: 180,
    file: { media_mid: 'media-1' },
  }
  let qrPollCount = 0

  return {
    calls: {
      playback: null,
      status: null,
    },

    async search(query) {
      this.calls.search = query
      if (Number(query.type) === 1) {
        return {
          status: 200,
          body: {
            code: 0,
            data: {
              body: {
                singer: [
                  {
                    singerID: 777,
                    singerMID: 'qq-artist-mid',
                    singerName: 'QQ Artist',
                  },
                ],
              },
            },
          },
        }
      }
      return {
        status: 200,
        body: {
          code: 0,
          songs: [song],
          data: { total: 1 },
        },
      }
    },

    async song_detail(query) {
      this.calls.detail = query
      return {
        status: 200,
        body: {
          code: 0,
          data: { track_info: song },
        },
      }
    },

    async lyric(query) {
      this.calls.lyric = query
      return {
        status: 200,
        body: {
          code: 0,
          lyric: query.qrc
            ? '<?xml version="1.0"?><QrcInfos />'
            : '[00:01.00]QQ lyric',
          trans: query.trans ? '[00:01.00]翻译' : '',
          roma: '',
        },
      }
    },

    async song_url(query) {
      this.calls.playback = query
      return {
        status: 200,
        body: {
          code: 200,
          data: [
            {
              mid: 'qq-1',
              url: 'https://audio.example.com/qq.mp3?vkey=test',
              purl: 'qq.mp3?vkey=test',
              vkey: 'test',
            },
          ],
        },
      }
    },

    async requestCgi(module, method) {
      if (
        module === 'musicToplist.ToplistInfoServer' &&
        method === 'GetAll'
      ) {
        return {
          status: 200,
          body: {
            group: [
              {
                groupName: '巅峰榜',
                toplist: [
                  {
                    topId: 62,
                    title: '飙升榜',
                    period: '2026-12-02',
                    headPicUrl: 'https://example.com/qq-chart.jpg',
                  },
                ],
              },
            ],
          },
        }
      }
      if (
        module === 'music.web_singer_info_svr' &&
        method === 'get_singer_album'
      ) {
        return {
          status: 200,
          body: {
            code: 0,
            singer_id: 777,
            singer_mid: 'qq-artist-mid',
            singer_name: 'QQ Artist',
            total: 1,
            list: [
              {
                albumid: 9901,
                album_mid: 'qq-album-mid',
                album_name: 'QQ Other Album',
                albumtype: '录音室专辑',
                pub_time: '2026-12-01',
                singers: [
                  {
                    singer_id: 777,
                    singer_mid: 'qq-artist-mid',
                    singer_name: 'QQ Artist',
                  },
                ],
                latest_song: { song_count: 1 },
              },
            ],
          },
        }
      }
      if (
        module === 'music.musichallAlbum.AlbumSongList' &&
        method === 'GetAlbumSongList'
      ) {
        return {
          status: 200,
          body: {
            code: 0,
            totalNum: 1,
            songList: [{ songInfo: song }],
          },
        }
      }
      if (
        module === 'music.musichallAlbum.AlbumInfoServer' &&
        method === 'GetAlbumDetail'
      ) {
        return {
          status: 200,
          body: {
            code: 0,
            basicInfo: {
              albumMid: 'qq-album-mid',
              albumName: 'QQ Album Detail',
              albumID: 97987815,
              publishDate: '2026-12-01',
              desc: 'QQ album description',
              albumType: '录音室专辑',
              language: '国语',
            },
            company: { name: 'QQ Records' },
            singer: {
              singerList: [
                {
                  mid: 'qq-artist-mid',
                  name: 'QQ Artist',
                  singerID: 777,
                },
              ],
            },
          },
        }
      }
      if (
        module === 'musicToplist.ToplistInfoServer' &&
        method === 'GetDetail'
      ) {
        return {
          status: 200,
          body: {
            data: {
              topId: 62,
              title: '飙升榜',
              period: '2026-12-02',
            },
            songInfoList: [song],
          },
        }
      }
      if (method === 'get_hot_category') {
        return {
          status: 200,
          body: {
            category: [
              {
                group_name: '热门推荐',
                items: [{ item_id: 74, item_name: '伤感' }],
              },
            ],
          },
        }
      }
      if (method === 'get_category_content') {
        return {
          status: 200,
          body: {
            content: {
              total_cnt: 1,
              v_item: [
                {
                  basic: {
                    tid: 7506006231,
                    title: 'QQ Playlist',
                    play_cnt: 10,
                    cover: {
                      big_url: 'https://example.com/qq-playlist.jpg',
                    },
                    creator: {
                      nick: 'Creator',
                    },
                  },
                },
              ],
            },
          },
        }
      }
      return { status: 500, body: {} }
    },

    async playlist_detail() {
      return {
        status: 200,
        body: {
          code: 200,
          data: {
            dirinfo: {
              id: 7506006231,
              title: 'QQ Playlist',
              songnum: 1,
            },
          },
        },
      }
    },

    async playlist_track_all() {
      return {
        status: 200,
        body: { code: 200, songs: [song], total: 1 },
      }
    },

    async login_status(query) {
      this.calls.status = query
      return {
        status: 200,
        body: {
          code: 200,
          isLogin: true,
          uin: '12345',
          nickname: 'QQ User',
          avatarUrl: 'https://example.com/qq-avatar.jpg',
          account: {
            userId: '12345',
            nickname: 'QQ User',
            avatarUrl: 'https://example.com/qq-avatar.jpg',
            vipStatus: 'vip',
            vipTier: 'svip',
            vipLevel: 6,
            vipYear: true,
            vipExpireTime: Date.now() + 86_400_000,
          },
          cookieStr: query.cookie,
        },
      }
    },

    async login_qr_create() {
      return {
        status: 200,
        body: {
          code: 200,
          type: 'qq',
          qrsig: 'qr-sig',
          ptqrtoken: 1,
          guid: 'qr-guid',
          qrimg: 'data:image/png;base64,dGVzdA==',
          url: 'https://example.com/qq-qr',
        },
      }
    },

    async login_qr_check() {
      qrPollCount += 1
      if (qrPollCount === 1) {
        return {
          status: 200,
          body: { code: 801, message: '等待扫码' },
        }
      }
      return {
        status: 200,
        body: {
          code: 200,
          uin: '12345',
          cookieStr: 'uin=12345; qqmusic_key=qr-token',
          expiresAt: Date.now() + 86_400_000,
        },
      }
    },
  }
}

function createQQAccountFlowApi(getQrMode) {
  let qrIndex = 0
  const profile = {
    userId: '12345',
    nickname: 'QQ Account Flow',
    avatarUrl: 'https://example.com/account-flow.jpg',
  }

  return {
    async login_qr_create() {
      qrIndex += 1
      return {
        status: 200,
        body: {
          code: 200,
          qrsig: `qr-sig-${qrIndex}`,
          ptqrtoken: qrIndex,
          guid: `qr-guid-${qrIndex}`,
          qrimg: 'data:image/png;base64,dGVzdA==',
          url: `https://example.com/qq-qr-${qrIndex}`,
        },
      }
    },

    async login_qr_check() {
      if (getQrMode() === 'waiting') {
        return {
          status: 200,
          body: { code: 801, message: '等待扫码' },
        }
      }
      return {
        status: 200,
        body: {
          code: 200,
          uin: '12345',
          cookieStr: 'uin=12345; qqmusic_key=flow-token',
        },
      }
    },

    async login_status() {
      return {
        status: 200,
        body: {
          code: 200,
          isLogin: true,
          uin: '12345',
          account: profile,
          cookieStr: 'uin=12345; qqmusic_key=flow-token',
        },
      }
    },
  }
}

async function createFakeUpstream(handler) {
  const http = require('http')
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const result = handler(url, req)
    const headers = {
      'Content-Type': 'application/json',
      ...(result?.__headers || {}),
    }
    const status = Number(result?.__httpStatus) || 200
    const body =
      result && typeof result === 'object' && '__httpStatus' in result
        ? Object.fromEntries(
            Object.entries(result).filter(
              ([key]) => !key.startsWith('__'),
            ),
          )
        : result
    res.writeHead(status, headers)
    res.end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  }
}

test('email sender supports SMTP verification and password reset messages', async () => {
  const messages = []
  const sender = createEmailSender({
    from: 'Minimo <no-reply@example.com>',
    transporter: {
      async sendMail(message) {
        messages.push(message)
      },
    },
  })

  assert.equal(sender.configured, true)
  assert.equal(sender.mode, 'smtp')

  await sender.sendVerification({
    to: 'user@example.com',
    verificationUrl: 'https://music.example.com/#/account?verify=test',
    expiresAt: Date.now() + 60_000,
  })
  await sender.sendPasswordReset({
    to: 'user@example.com',
    resetUrl: 'https://music.example.com/#/account?reset=test',
    expiresAt: Date.now() + 60_000,
  })
  await sender.sendLoginCode({
    to: 'user@example.com',
    code: '4821',
    expiresAt: Date.now() + 60_000,
  })
  await sender.sendRegistrationCode({
    to: 'user@example.com',
    code: '1739',
    expiresAt: Date.now() + 60_000,
  })

  assert.equal(messages.length, 4)
  assert.match(messages[0].subject, /验证/)
  assert.match(messages[0].text, /verify=test/)
  assert.match(messages[1].subject, /重置/)
  assert.match(messages[1].html, /reset=test/)
  assert.match(messages[2].subject, /验证码/)
  assert.match(messages[2].text, /4821/)
  assert.match(messages[3].subject, /注册验证码/)
  assert.match(messages[3].text, /1739/)
})

test('HTTP API supports registration codes, password reset and anonymous account migration', async (t) => {
  const sent = {
    registration: [],
    reset: [],
  }
  const emailSender = {
    configured: true,
    async sendRegistrationCode(payload) {
      sent.registration.push(payload)
    },
    async sendPasswordReset(payload) {
      sent.reset.push(payload)
    },
  }
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-account-'),
  )
  const { app, services } = createApp({
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 14).toString('base64'),
    }),
    emailSender,
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  const codeResponse = await fetch(
    `${baseUrl}/v1/auth/register/code`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'account@example.com' }),
    },
  )
  assert.equal(codeResponse.status, 200)
  assert.equal(sent.registration.length, 1)

  const registered = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'account@example.com',
      password: 'initial-password',
      code: sent.registration[0].code,
    }),
  })
  assert.equal(registered.status, 201)
  const registeredBody = await registered.json()
  assert.equal(registeredBody.user.emailVerified, true)
  const registeredCookie = registered.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]

  const renamed = await fetch(`${baseUrl}/v1/auth/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: registeredCookie,
    },
    body: JSON.stringify({ displayName: '新的昵称' }),
  })
  assert.equal(renamed.status, 200)
  assert.equal((await renamed.json()).user.displayName, '新的昵称')

  const forgot = await fetch(
    `${baseUrl}/v1/auth/password/forgot`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'account@example.com' }),
    },
  )
  assert.equal(forgot.status, 200)
  assert.equal((await forgot.json()).accepted, true)
  assert.equal(sent.reset.length, 1)
  const resetMatch = /[?&]reset=([^&#]+)/.exec(sent.reset[0].resetUrl)
  assert.ok(resetMatch)
  const resetToken = decodeURIComponent(resetMatch[1])

  const reset = await fetch(`${baseUrl}/v1/auth/password/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: resetToken,
      password: 'new-password',
    }),
  })
  assert.equal(reset.status, 200)
  const resetBody = await reset.json()
  assert.equal(resetBody.user.emailVerified, true)
  const resetCookie = reset.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]

  const oldSession = await fetch(`${baseUrl}/v1/auth/session`, {
    headers: { Cookie: registeredCookie },
  })
  assert.equal(oldSession.status, 401)

  const oldPasswordLogin = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'account@example.com',
      password: 'initial-password',
    }),
  })
  assert.equal(oldPasswordLogin.status, 401)

  const anonymous = await fetch(`${baseUrl}/v1/auth/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  const anonymousBody = await anonymous.json()
  const anonymousCookie = anonymous.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]
  services.accounts.savePlatformAccount(anonymousBody.user.id, {
    platform: 'qq',
    platformUserId: 'qq-anonymous',
    nickname: 'QQ Anonymous',
    avatarUrl: '',
    cookie: 'uin=12345; qqmusic_key=migrate-token',
    expiresAt: null,
    membership: null,
  })

  const migratedLogin = await fetch(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: anonymousCookie,
    },
    body: JSON.stringify({
      email: 'account@example.com',
      password: 'new-password',
    }),
  })
  assert.equal(migratedLogin.status, 200)
  assert.equal(
    services.accounts.getPlatformCookie(resetBody.user.id, 'qq'),
    'uin=12345; qqmusic_key=migrate-token',
  )

  const newSession = await fetch(`${baseUrl}/v1/auth/session`, {
    headers: { Cookie: resetCookie },
  })
  assert.equal(newSession.status, 200)
})

test('HTTP API logs in and registers with a 4-digit email code', async (t) => {
  const sentCodes = []
  const emailSender = {
    configured: true,
    async sendLoginCode(payload) {
      sentCodes.push(payload)
    },
  }
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-otp-'),
  )
  const { app, services } = createApp({
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 15).toString('base64'),
    }),
    emailSender,
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  const anonymous = await fetch(`${baseUrl}/v1/auth/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  const anonymousBody = await anonymous.json()
  const anonymousCookie = anonymous.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]
  services.accounts.savePlatformAccount(anonymousBody.user.id, {
    platform: 'qq',
    platformUserId: 'otp-qq-user',
    nickname: 'OTP QQ',
    avatarUrl: '',
    cookie: 'uin=12345; qqmusic_key=otp-token',
    expiresAt: null,
    membership: null,
  })

  const codeResponse = await fetch(`${baseUrl}/v1/auth/email/code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: anonymousCookie,
    },
    body: JSON.stringify({ email: 'otp@example.com' }),
  })
  assert.equal(codeResponse.status, 200)
  const codeBody = await codeResponse.json()
  assert.equal(codeBody.sent, true)
  assert.equal(sentCodes.length, 1)
  assert.match(sentCodes[0].code, /^\d{4}$/)

  const wrongCode = await fetch(`${baseUrl}/v1/auth/email/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: anonymousCookie,
    },
    body: JSON.stringify({
      email: 'otp@example.com',
      code: sentCodes[0].code === '0000' ? '1111' : '0000',
    }),
  })
  assert.equal(wrongCode.status, 400)

  const login = await fetch(`${baseUrl}/v1/auth/email/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: anonymousCookie,
    },
    body: JSON.stringify({
      email: 'otp@example.com',
      code: sentCodes[0].code,
    }),
  })
  assert.equal(login.status, 200)
  const loginBody = await login.json()
  assert.equal(loginBody.user.type, 'registered')
  assert.equal(loginBody.user.emailVerified, true)
  assert.equal(loginBody.isNewAccount, true)
  assert.equal(
    services.accounts.getPlatformCookie(loginBody.user.id, 'qq'),
    'uin=12345; qqmusic_key=otp-token',
  )

  services.accounts.db
    .prepare(
      `DELETE FROM email_tokens
       WHERE email = ? AND purpose = 'email_code'`,
    )
    .run('otp@example.com')
  const nextCode = await fetch(`${baseUrl}/v1/auth/email/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'otp@example.com' }),
  })
  assert.equal(nextCode.status, 200)
  assert.equal(sentCodes.length, 2)

  const existingLogin = await fetch(`${baseUrl}/v1/auth/email/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'otp@example.com',
      code: sentCodes[1].code,
    }),
  })
  assert.equal(existingLogin.status, 200)
  const existingBody = await existingLogin.json()
  assert.equal(existingBody.isNewAccount, false)
  assert.equal(existingBody.user.id, loginBody.user.id)
})

test('HTTP API stores Minimo playlists with platform-aware tracks', async (t) => {
  const sentCodes = []
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'minimo-playlists-'),
  )
  const { app } = createApp({
    databaseFile: path.join(directory, 'minimo.sqlite'),
    credentialVault: new CredentialVault({
      masterKey: Buffer.alloc(32, 16).toString('base64'),
    }),
    emailSender: {
      configured: true,
      async sendRegistrationCode(payload) {
        sentCodes.push(payload)
      },
    },
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  await fetch(`${baseUrl}/v1/auth/register/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'playlist@example.com' }),
  })
  const registered = await fetch(`${baseUrl}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'playlist@example.com',
      password: 'playlist-password',
      code: sentCodes[0].code,
    }),
  })
  const cookie = registered.headers
    .getSetCookie()
    .find((value) => value.startsWith('minimo_session='))
    .split(';')[0]
  const headers = { 'Content-Type': 'application/json', Cookie: cookie }

  const anonymousPlaylists = await fetch(`${baseUrl}/v1/playlists`)
  assert.equal(anonymousPlaylists.status, 401)

  const createdResponse = await fetch(`${baseUrl}/v1/playlists`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: '夜行歌单', description: '夜晚' }),
  })
  assert.equal(createdResponse.status, 201)
  const created = (await createdResponse.json()).playlist
  assert.equal(created.name, '夜行歌单')

  const addedResponse = await fetch(
    `${baseUrl}/v1/playlists/${created.id}/tracks`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        track: {
          platform: 'qq',
          id: 'qq-track',
          title: '夜航',
          artists: [{ id: 'qq-artist', name: '歌手' }],
          album: { id: 'qq-album', title: '夜专辑', coverUrl: '' },
          durationMs: 180000,
        },
      }),
    },
  )
  assert.equal(addedResponse.status, 200)
  const added = await addedResponse.json()
  assert.equal(added.tracks[0].platform, 'qq')
  assert.equal(added.playlist.itemCount, 1)

  const renamed = await fetch(`${baseUrl}/v1/playlists/${created.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ name: '新的歌单名' }),
  })
  assert.equal((await renamed.json()).playlist.name, '新的歌单名')

  const removed = await fetch(
    `${baseUrl}/v1/playlists/${created.id}/tracks`,
    {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ platform: 'qq', trackId: 'qq-track' }),
    },
  )
  assert.equal((await removed.json()).removed, true)

  const deleted = await fetch(`${baseUrl}/v1/playlists/${created.id}`, {
    method: 'DELETE',
    headers,
  })
  assert.equal((await deleted.json()).deleted, true)
  const list = await fetch(`${baseUrl}/v1/playlists`, { headers }).then((res) =>
    res.json(),
  )
  assert.equal(list.playlists.length, 0)
})
