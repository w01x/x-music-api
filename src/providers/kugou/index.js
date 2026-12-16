const { AppError } = require('../../errors')
const { normalizeSearchType } = require('../../search-types')
const { createUpstreamClient } = require('../shared/upstream-client')
const {
  createNativeKugouClient,
} = require('./native-client')
const {
  extractCommentImageUrls,
} = require('../shared/comment-media')
const {
  findObjectByKeys,
  findStringByKeys,
  extractSearch,
  extractTrack,
  mapPlayback,
  mapSession,
  mapTrack,
} = require('./mapper')

const KUGOU_QUALITY_MAP = {
  standard: '128',
  higher: '320',
  exhigh: '320',
  lossless: 'flac',
  hires: 'high',
  jyeffect: 'high',
  sky: 'high',
  jymaster: 'flac',
}

function parseCookieString(cookie) {
  const values = {}
  for (const part of String(cookie || '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (isValidCookieValue(value)) values[key] = value
  }
  return values
}

function isValidCookieValue(value) {
  const text = String(value || '').trim()
  return Boolean(
    text &&
      text.toLowerCase() !== 'undefined' &&
      text.toLowerCase() !== 'null',
  )
}

function serializeCookies(values) {
  return Object.entries(values)
    .filter(([, value]) => isValidCookieValue(value))
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
}

function mergeCookie(cookie, deviceCookies) {
  return serializeCookies({
    ...deviceCookies,
    ...parseCookieString(cookie),
  })
}

function normalizeKugouQuality(quality) {
  const value = String(quality || '128').toLowerCase()
  return KUGOU_QUALITY_MAP[value] || value
}

function normalizeKugouImage(value) {
  return String(value || '')
    .replace('{size}', '400')
    .replace(/^http:/, 'https:')
}

function mapKugouArtistSummary(raw = {}) {
  const base = raw.base || raw
  return {
    platform: 'kugou',
    id: String(
      raw.author_id ||
        base.author_id ||
        base.AuthorId ||
        '',
    ),
    name: String(
      raw.author_name ||
        base.author_name ||
        base.AuthorName ||
        '',
    ),
    avatarUrl: normalizeKugouImage(
      raw.sizable_avatar ||
        raw.Avatar ||
        raw.avatar ||
        base.avatar,
    ),
    description: String(
      raw.long_intro?.[0]?.content || raw.intro || '',
    ),
    albumCount:
      Number(raw.album_count || raw.AlbumCount) || 0,
    songCount:
      Number(
        raw.audio_count ||
          raw.AudioCount ||
          raw.song_count,
      ) || 0,
    mvCount: Number(raw.mv_count || raw.VideoCount) || 0,
    followerCount:
      Number(raw.fansnums || raw.FansNum) || 0,
    birthday: String(raw.birthday || ''),
  }
}

function mapKugouAlbumSummary(raw = {}) {
  const artists = (
    Array.isArray(raw.singers)
      ? raw.singers
      : Array.isArray(raw.authors)
        ? raw.authors
        : []
  ).map((artist) => ({
    platform: 'kugou',
    id: String(
      artist.id ||
        artist.author_id ||
        artist.singerid ||
        '',
    ),
    name: String(
      artist.name ||
        artist.author_name ||
        artist.singername ||
        '',
    ),
  }))
  if (!artists.length && raw.singer) {
    artists.push({
      platform: 'kugou',
      id: String(raw.singerid || ''),
      name: String(raw.singer || ''),
    })
  }
  const publishDate = String(
    raw.publish_date || raw.publish_time || '',
  ).slice(0, 10)
  return {
    platform: 'kugou',
    id: String(raw.album_id || raw.albumid || ''),
    title: String(raw.album_name || raw.albumname || ''),
    coverUrl: normalizeKugouImage(
      raw.sizable_cover || raw.img || raw.imgurl,
    ),
    artists,
    artist: artists[0] || null,
    publishDate,
    publishTime: publishDate ? Date.parse(publishDate) : null,
    description: String(
      raw.intro || raw.short_intro || '',
    ),
    company: String(raw.company || ''),
    trackCount: Number(raw.songcount || raw.count) || 0,
    type: String(raw.type || '专辑'),
  }
}

function mapKugouPlaylistSummary(raw = {}) {
  return {
    platform: 'kugou',
    id: String(
      raw.specialid ||
        raw.gid ||
        raw.global_collection_id ||
        '',
    ),
    name: String(
      raw.specialname ||
        raw.name ||
        '酷狗歌单',
    ),
    coverImgUrl: normalizeKugouImage(
      raw.img || raw.imgurl || raw.flexible_cover,
    ),
    description: String(
      raw.intro || raw.subhead || '',
    ),
    playCount:
      Number(
        raw.play_count ||
          raw.total_play_count ||
          raw.listennum,
      ) || 0,
    trackCount: Number(raw.song_count || raw.songnum) || 0,
    creator: {
      nickname: String(raw.nickname || '酷狗用户'),
      avatarUrl: '',
    },
    tags: Array.isArray(raw.tags)
      ? raw.tags.map((tag) =>
          String(tag.tag_name || tag),
        )
      : [],
  }
}

function findValueByKeys(value, keys, depth = 0) {
  if (!value || depth > 8) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findValueByKeys(item, keys, depth + 1)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  if (typeof value !== 'object') return undefined
  for (const key of keys) {
    if (value[key] !== undefined && value[key] !== null) {
      return value[key]
    }
  }
  for (const item of Object.values(value)) {
    const hit = findValueByKeys(item, keys, depth + 1)
    if (hit !== undefined) return hit
  }
  return undefined
}

function unsupportedLogin() {
  throw new AppError(
    'LOGIN_MODE_NOT_SUPPORTED',
    '酷狗当前适配器仅支持 Cookie 登录，二维码和手机号登录取决于上游服务能力',
    501,
  )
}

function createKugouProvider(options = {}) {
  const useHttpTransport =
    options.transport === 'http' ||
    Boolean(options.baseUrl) ||
    process.env.KUGOU_PROVIDER_MODE === 'http'
  const client = useHttpTransport
    ? createUpstreamClient({
        platform: 'kugou',
        baseUrl:
          options.baseUrl ||
          process.env.KUGOU_MUSIC_API_BASE ||
          '',
        timeoutMs:
          options.timeoutMs ||
          process.env.KUGOU_MUSIC_API_TIMEOUT_MS ||
          15_000,
        referer: 'https://www.kugou.com/',
      })
    : createNativeKugouClient(options.native)
  const paths = {
    search: process.env.KUGOU_MUSIC_SEARCH_PATH || '/search',
    detail: process.env.KUGOU_MUSIC_DETAIL_PATH || '/privilege/lite',
    lyricSearch:
      process.env.KUGOU_MUSIC_LYRIC_SEARCH_PATH || '/search/lyric',
    lyric: process.env.KUGOU_MUSIC_LYRIC_PATH || '/lyric',
    playback:
      process.env.KUGOU_MUSIC_PLAYBACK_PATH || '/song/url',
    playbackNew: '/song/url/new',
    playbackAuth: '/song/url/auth',
    songAuth: '/song/auth',
    verifyUser: '/user/verify',
    qrKey: process.env.KUGOU_MUSIC_QR_KEY_PATH || '/login/qr/key',
    qrCheck:
      process.env.KUGOU_MUSIC_QR_CHECK_PATH || '/login/qr/check',
    phoneCode:
      process.env.KUGOU_MUSIC_PHONE_CODE_PATH || '/captcha/sent',
    phoneLogin:
      process.env.KUGOU_MUSIC_PHONE_LOGIN_PATH || '/login/cellphone',
    chartList: '/rank/list',
    chartInfo: '/rank/info',
    chartTracks: '/rank/audio',
    playlistTags: '/playlist/tags',
    playlistList: '/top/playlist',
    playlistDetail: '/playlist/detail',
    playlistTracks: '/playlist/track/all',
    albumDetail: '/album/detail',
    albumSongs: '/album/songs',
    artistAlbums: '/artist/albums',
    albumComments: '/comment/album',
    ...options.paths,
  }
  const deviceCookies = {}
  const qrSessions = new Map()
  let deviceInitialized = false

  function captureDeviceCookies(headers) {
    const values = headers?.['set-cookie']
    if (!Array.isArray(values)) return

    for (const raw of values) {
      const first = String(raw || '').split(';')[0]
      const index = first.indexOf('=')
      if (index <= 0) continue
      const key = first.slice(0, index).trim()
      const value = first.slice(index + 1).trim()
      if (
        isValidCookieValue(value) &&
        (key === 'dfid' || key.startsWith('KUGOU_API_'))
      ) {
        deviceCookies[key] = value
      }
    }
  }

  function responseCookies(headers) {
    const values = headers?.['set-cookie']
    if (!Array.isArray(values)) return {}
    const result = {}
    for (const raw of values) {
      const first = String(raw || '').split(';')[0]
      const index = first.indexOf('=')
      if (index <= 0) continue
      const key = first.slice(0, index).trim()
      const value = first.slice(index + 1).trim()
      if (isValidCookieValue(value)) result[key] = value
    }
    return result
  }

  async function ensureDeviceCookies(cookie) {
    if (deviceInitialized && deviceCookies.KUGOU_API_MID) {
      return mergeCookie(cookie, deviceCookies)
    }

    try {
      const response = await client.request('/register/dev', {
        params: { timestamp: Date.now() },
        cookie: mergeCookie(cookie, deviceCookies),
      })
      captureDeviceCookies(response.headers)
      const dfid = response.data?.data?.dfid
      if (isValidCookieValue(dfid)) deviceCookies.dfid = String(dfid)
      deviceInitialized = Boolean(deviceCookies.KUGOU_API_MID)
    } catch {
      // Keep the caller cookie when the optional device-registration route fails.
    }

    return mergeCookie(cookie, deviceCookies)
  }

  async function ensureAuthenticatedCookies(cookie) {
    const requestCookie = serializeCookies(parseCookieString(cookie))
    const values = parseCookieString(requestCookie)
    const loggedIn = Boolean(values.userid && values.token)
    if (!loggedIn) {
      return {
        cookie: requestCookie,
        loggedIn: false,
        auth: '',
      }
    }
    if (isValidCookieValue(values.auth)) {
      return {
        cookie: requestCookie,
        loggedIn: true,
        auth: String(values.auth),
      }
    }

    try {
      const response = await client.request(paths.verifyUser, {
        params: {
          module_id: 51,
          timestamp: Date.now(),
        },
        cookie: requestCookie,
      })
      captureDeviceCookies(response.headers)
      const verifiedCookie = serializeCookies({
        ...parseCookieString(requestCookie),
        ...responseCookies(response.headers),
      })
      const auth = String(
        response.data?.data?.auth ||
          parseCookieString(verifiedCookie).auth ||
          '',
      )
      const authCookies = parseCookieString(verifiedCookie)
      if (auth) authCookies.auth = auth
      return {
        cookie: serializeCookies(authCookies),
        loggedIn: true,
        auth,
      }
    } catch {
      return {
        cookie: requestCookie,
        loggedIn: true,
        auth: '',
      }
    }
  }

  async function enrichTracksWithPrivilege(tracks, cookie) {
    const hashes = [
      ...new Set(
        tracks
          .map((track) => String(track.id || '').trim())
          .filter(Boolean),
      ),
    ]
    if (!hashes.length) return tracks

    const privilegeMap = new Map()
    const chunks = []
    for (let index = 0; index < hashes.length; index += 20) {
      chunks.push(hashes.slice(index, index + 20))
    }
    const results = await Promise.allSettled(
      chunks.map((chunk) =>
        client.get('/privilege/lite', {
          params: {
            hash: chunk.join(','),
            qualities:
              '128,320,flac,high,viper_tape,viper_clear,viper_atmos',
            timestamp: Date.now(),
          },
          cookie,
        }),
      ),
    )
    for (const result of results) {
      if (result.status !== 'fulfilled') continue
      const items = Array.isArray(result.value?.quality_vip)
        ? result.value.quality_vip
        : []
      for (const item of items) {
        const hash = String(item?.hash || '').toLowerCase()
        if (hash) privilegeMap.set(hash, item)
      }
    }

    return tracks.map((track) => {
      const privilege = privilegeMap.get(
        String(track.id || '').toLowerCase(),
      )
      const qualities = Array.isArray(privilege?.qualities)
        ? privilege.qualities
        : []
      if (!privilege || !qualities.length) {
        return {
          ...track,
          vip: false,
          privilege: {
            permissionKnown: false,
            isFree: false,
            songAvailability: false,
            vipRequired: false,
            requiredEntitlement: null,
            qualities: [],
          },
        }
      }
      const validQualities = qualities.filter(
        (item) => Boolean(item.exists),
      )
      const freeQualities = validQualities.filter(
        (item) => Boolean(item.obtainable),
      )
      const songAvailability = freeQualities.length > 0
      const vipRequired =
        validQualities.length > 0 &&
        freeQualities.length === 0 &&
        validQualities.every(
          (item) => Boolean(item.need_vip),
        )
      const requiredEntitlement = vipRequired
        ? validQualities.some(
            (item) => item.require_vip_type === 'suvip',
          )
          ? 'super-vip'
          : 'vip'
        : null
      const normalizedQualities = qualities.map((item) => ({
        quality: String(item.quality || ''),
        exists: Boolean(item.exists),
        privilege: Number(item.privilege) || 0,
        payType: Number(item.pay_type) || 0,
        status: Number(item.status) || 0,
        needVip: Boolean(item.need_vip),
        obtainable: Boolean(item.obtainable),
        freeListen: Boolean(item.free_listen),
        requireVipType: String(item.require_vip_type || ''),
        available: Boolean(item.obtainable),
        requiresVip: Boolean(!item.obtainable && item.need_vip),
        requiredEntitlement: String(
          item.obtainable ? '' : item.require_vip_type || '',
        ),
      }))
      return {
        ...track,
        vip: vipRequired,
        fee: vipRequired ? 1 : 0,
        privilege: {
          permissionKnown: true,
          isFree: songAvailability,
          songAvailability,
          vipRequired,
          requiredEntitlement,
          qualities: normalizedQualities,
        },
        extras: {
          ...(track.extras || {}),
          freeSong: Boolean(privilege.free_song),
          freeQualities: privilege.free_qualities || [],
          vipQualities: privilege.vip_qualities || [],
          superVipQualities: privilege.super_vip_qualities || [],
        },
      }
    })
  }

  return {
    platform: 'kugou',
    enabled: client.enabled,
    capabilities: {
      search: true,
      trackDetail: true,
      lyrics: true,
      playback: true,
      login: true,
      favorite: false,
      nativeRecent: false,
      loginModes: ['qr', 'phone', 'cookie'],
      browseCharts: true,
      browsePlaylists: true,
      albumDetail: true,
      listArtistAlbums: true,
      albumComments: true,
      hotSearch: true,
      searchTypes: ['song', 'artist', 'album', 'playlist'],
      artistDetail: true,
    },

    async search({
      keyword,
      type = 'song',
      limit = 30,
      offset = 0,
      cookie,
    }) {
      const searchType = normalizeSearchType(type)
      const upstreamTypes = {
        song: 'song',
        artist: 'author',
        album: 'album',
        playlist: 'special',
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 30, 50))
      const currentOffset = Math.max(0, Number(offset) || 0)
      const page = Math.floor(currentOffset / pageSize) + 1
      const payload = await client.get(paths.search, {
        params: {
          keywords: keyword,
          page,
          pagesize: pageSize,
          type: upstreamTypes[searchType],
        },
        cookie,
      })
      const rawItems = Array.isArray(payload?.data?.lists)
        ? payload.data.lists
        : []
      if (searchType === 'artist') {
        const artists = rawItems.map(mapKugouArtistSummary)
        return {
          platform: 'kugou',
          type: 'artist',
          artists,
          items: artists,
          total: Number(payload?.data?.total) || artists.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'album') {
        const albums = rawItems.map(mapKugouAlbumSummary)
        return {
          platform: 'kugou',
          type: 'album',
          albums,
          items: albums,
          total: Number(payload?.data?.total) || albums.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'playlist') {
        const playlists = rawItems.map(
          mapKugouPlaylistSummary,
        )
        return {
          platform: 'kugou',
          type: 'playlist',
          playlists,
          items: playlists,
          total:
            Number(payload?.data?.total) || playlists.length,
          offset: currentOffset,
        }
      }
      const search = extractSearch(payload)
      const tracks = await enrichTracksWithPrivilege(
        search.tracks.map(mapTrack),
        cookie,
      )
      return {
        platform: 'kugou',
        type: 'song',
        tracks,
        items: tracks,
        total: search.total,
        offset: currentOffset,
      }
    },

    async getHotSearches({ limit = 20, cookie }) {
      const payload = await client.get('/search/hot', {
        params: { timestamp: Date.now() },
        cookie,
      })
      const groups = Array.isArray(payload?.data?.list)
        ? payload.data.list
        : []
      const group =
        groups.find((item) => item.name === '热搜榜') ||
        groups[0] ||
        {}
      const keywords = (
        Array.isArray(group.keywords) ? group.keywords : []
      )
        .slice(0, Math.max(1, Math.min(Number(limit) || 20, 30)))
        .map((item, index) => ({
          keyword: String(item.keyword || item.reason || ''),
          rank: index + 1,
          score: null,
          group: String(group.name || '热搜榜'),
          source: 'kugou',
        }))
        .filter((item) => item.keyword)
      return {
        platform: 'kugou',
        keywords,
        total: keywords.length,
        source: 'platform',
      }
    },

    async getTrack({ id, cookie }) {
      const payload = await client.get(paths.detail, {
        params: { hash: id },
        cookie,
      })
      const raw = extractTrack(payload)
      if (!raw) {
        throw new AppError('TRACK_NOT_FOUND', '酷狗歌曲不存在', 404)
      }
      const [track] = await enrichTracksWithPrivilege(
        [mapTrack(raw)],
        cookie,
      )
      return track
    },

    async getArtist({
      id,
      artistName = '',
      limit = 12,
      cookie,
    }) {
      let authorId = String(id || '').trim()
      if (!authorId && artistName) {
        const search = await this.search({
          keyword: artistName,
          type: 'artist',
          limit: 5,
          cookie,
        })
        authorId = search.artists?.[0]?.id || ''
      }
      if (!authorId) {
        throw new AppError(
          'KUGOU_ARTIST_NOT_FOUND',
          '没有找到对应的酷狗歌手',
          404,
        )
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 12, 50))
      const [detailResult, songsResult, albumsResult] =
        await Promise.allSettled([
          client.get('/artist/detail', {
            params: { id: authorId },
            cookie,
          }),
          client.get('/artist/audios', {
            params: {
              id: authorId,
              page: 1,
              pagesize: pageSize,
              sort: 'hot',
              timestamp: Date.now(),
            },
            cookie,
          }),
          this.listArtistAlbums({
            artistId: authorId,
            limit: pageSize,
            cookie,
          }),
        ])
      const detail =
        detailResult.status === 'fulfilled'
          ? detailResult.value?.data || {}
          : {}
      const rawSongs =
        songsResult.status === 'fulfilled'
          ? songsResult.value?.data?.songs || []
          : []
      const hotSongs = await enrichTracksWithPrivilege(
        rawSongs.map(mapTrack),
        cookie,
      )
      if (
        !detail.author_id &&
        !detail.author_name &&
        hotSongs.length === 0
      ) {
        throw new AppError(
          'KUGOU_ARTIST_NOT_FOUND',
          '酷狗歌手不存在',
          404,
        )
      }
      return {
        platform: 'kugou',
        artist: mapKugouArtistSummary({
          ...detail,
          author_id: detail.author_id || authorId,
        }),
        hotSongs,
        albums:
          albumsResult.status === 'fulfilled'
            ? albumsResult.value.albums || []
            : [],
      }
    },

    async getLyrics({ id, cookie }) {
      const searchPayload = await client.get(paths.lyricSearch, {
        params: { hash: id },
        cookie,
      })
      const lyricInfo =
        findObjectByKeys(searchPayload, ['accesskey', 'AccessKey']) || {}
      const lyricId = lyricInfo.id || lyricInfo.lyric_id
      const accesskey =
        lyricInfo.accesskey || lyricInfo.AccessKey || lyricInfo.accessKey

      if (!lyricId || !accesskey) {
        throw new AppError(
          'LYRICS_NOT_FOUND',
          '酷狗没有找到可用歌词',
          404,
        )
      }

      const payload = await client.get(paths.lyric, {
        params: {
          id: lyricId,
          accesskey,
          fmt: 'lrc',
          decode: true,
        },
        cookie,
      })
      const lrc = findStringByKeys(payload, [
        'decodeContent',
        'content',
        'lyric',
        'lrc',
      ])
      return {
        platform: 'kugou',
        trackId: String(id),
        lrc,
        translation: '',
        wordLyric: findStringByKeys(payload, [
          'wordLyric',
          'word_lyric',
          'krc',
        ]),
      }
    },

    async resolvePlayback({ id, quality = 'standard', cookie }) {
      let track = null
      try {
        track = await this.getTrack({ id, cookie })
      } catch {
        // Some implementations accept hash alone; detail is only an enhancer.
      }
      const requestedQuality = normalizeKugouQuality(quality)
      const upstreamQuality = requestedQuality
      let playbackCookie = await ensureDeviceCookies(cookie)
      const baseParams = {
        hash: String(id).toLowerCase(),
        album_id: track?.album?.id || 0,
        album_audio_id: track?.extras?.albumAudioId || 0,
        quality: upstreamQuality,
        timestamp: Date.now(),
      }
      const attempts = []

      async function tryPlayback(
        path,
        params,
        source,
        requestCookie = playbackCookie,
      ) {
        try {
          const payload = await client.get(path, {
            params,
            cookie: requestCookie,
          })
          const result = {
            ...mapPlayback(payload, {
              id,
              quality: upstreamQuality,
            }),
            source,
          }
          attempts.push(result)
          return result
        } catch (error) {
          const reasonCode =
            error?.code || 'KUGOU_PLAYBACK_UNAVAILABLE'
          attempts.push({
            platform: 'kugou',
            trackId: String(id),
            directUrl: '',
            proxyUrl: `/v1/media/kugou/${encodeURIComponent(
              String(id),
            )}`,
            quality: upstreamQuality,
            expiresAt: null,
            available: false,
            fee: 0,
            freeTrial: false,
            reasonCode,
            reason:
              reasonCode === 'KUGOU_AUTH_REQUIRED'
                ? '当前免费歌曲需要登录酷狗账号，但不需要 VIP'
                : error?.message || '酷狗没有返回播放地址',
            source,
          })
          return null
        }
      }

      const legacy = await tryPlayback(
        paths.playback,
        baseParams,
        'kugou-song-url',
        playbackCookie,
      )
      if (legacy?.available) return legacy

      const authState = await ensureAuthenticatedCookies(cookie)
      if (authState.loggedIn) {
        playbackCookie = authState.cookie
        if (authState.auth) {
          try {
            const authPayload = await client.get(paths.songAuth, {
              params: {
                hash: baseParams.hash,
                album_audio_id: baseParams.album_audio_id || undefined,
                auth: authState.auth,
                timestamp: Date.now(),
              },
              cookie: authState.cookie,
            })
            const authInfo =
              findObjectByKeys(authPayload, [
                'auth',
                'open_time',
              ]) || {}
            if (authInfo.auth) {
              const directAuth = await tryPlayback(
                paths.playbackAuth,
                {
                  ...baseParams,
                  auth: authInfo.auth,
                  open_time: authInfo.open_time || 0,
                },
                'kugou-auth-url',
                authState.cookie,
              )
              if (directAuth?.available) return directAuth
            }
          } catch {
            // Continue to the final compatibility route.
          }
        }

        // This route can return encrypted audio and is therefore the last fallback.
        const newer = await tryPlayback(
          paths.playbackNew,
          baseParams,
          'kugou-song-url-new',
          await ensureDeviceCookies(authState.cookie),
        )
        if (newer?.available) return newer
      }

      const preferred =
        attempts.find(
          (item) =>
            item.reasonCode ===
            'KUGOU_AUTH_OR_ENTITLEMENT_REQUIRED',
        ) ||
        attempts.find(
          (item) => item.reasonCode === 'KUGOU_AUTH_REQUIRED',
        ) ||
        attempts[0]

      return (
        preferred || {
          platform: 'kugou',
          trackId: String(id),
          directUrl: '',
          proxyUrl: `/v1/media/kugou/${encodeURIComponent(
            String(id),
          )}`,
          quality: upstreamQuality,
          expiresAt: null,
          available: false,
          fee: 0,
          freeTrial: false,
          reasonCode: 'KUGOU_PLAYBACK_UNAVAILABLE',
          reason: '酷狗没有返回可播放地址',
        }
      )
    },

    async listCharts({ cookie }) {
      const payload = await client.get(paths.chartList, {
        params: { timestamp: Date.now() },
        cookie,
      })
      const items = Array.isArray(payload?.data?.info)
        ? payload.data.info
        : []
      return {
        platform: 'kugou',
        charts: items
          .filter((item) => !Number(item?.haschildren))
          .map((item) => ({
            platform: 'kugou',
            id: String(item.rankid || ''),
            rankCid: String(item.rank_cid || ''),
            name: String(item.rankname || '酷狗榜单'),
            coverImgUrl: String(
              item.album_img_9 ||
                item.img_9 ||
                item.imgurl ||
                '',
            ).replace('{size}', '240'),
            updateFrequency: String(
              item.update_frequency || '定期更新',
            ),
            playCount: Number(item.play_times) || 0,
            description: String(item.intro || ''),
            group: '酷狗榜单',
          }))
          .filter((item) => item.id),
      }
    },

    async getChart({ id, rankCid = '', cookie, limit = 100 }) {
      const [infoPayload, tracksPayload] = await Promise.all([
        client.get(paths.chartInfo, {
          params: {
            rankid: id,
            rank_cid: rankCid || 0,
            timestamp: Date.now(),
          },
          cookie,
        }),
        client.get(paths.chartTracks, {
          params: {
            rankid: id,
            rank_cid: rankCid || 0,
            page: 1,
            pagesize: Math.max(
              1,
              Math.min(Number(limit) || 100, 100),
            ),
            timestamp: Date.now(),
          },
          cookie,
        }),
      ])
      const info = infoPayload?.data || {}
      const tracks = Array.isArray(tracksPayload?.data?.songlist)
        ? tracksPayload.data.songlist.map(mapTrack)
        : []
      const enrichedTracks = await enrichTracksWithPrivilege(
        tracks,
        cookie,
      )
      return {
        platform: 'kugou',
        chart: {
          platform: 'kugou',
          id: String(id),
          rankCid: String(rankCid || info.rank_cid || ''),
          name: String(info.rankname || '酷狗榜单'),
          coverImgUrl: String(
            info.album_img_9 ||
              info.img_9 ||
              info.imgurl ||
              '',
          ).replace('{size}', '320'),
          updateFrequency: String(
            info.update_frequency || '定期更新',
          ),
          description: String(info.intro || ''),
          tracks: enrichedTracks,
        },
      }
    },

    async listPlaylistCategories({ cookie }) {
      const payload = await client.get(paths.playlistTags, {
        params: { timestamp: Date.now() },
        cookie,
      })
      const groups = Array.isArray(payload?.data) ? payload.data : []
      const categories = []
      for (const group of groups) {
        for (const item of Array.isArray(group?.son) ? group.son : []) {
          categories.push({
            id: String(item.tag_id || ''),
            name: String(item.tag_name || ''),
            group: String(group.tag_name || ''),
          })
        }
      }
      return { platform: 'kugou', categories }
    },

    async listPlaylists({
      categoryId = '0',
      page = 1,
      limit = 36,
      cookie,
    }) {
      const pageSize = Math.max(1, Math.min(Number(limit) || 36, 50))
      const currentPage = Math.max(1, Number(page) || 1)
      const payload = await client.get(paths.playlistList, {
        params: {
          category_id: Number(categoryId) || 0,
          page: currentPage,
          pagesize: pageSize,
          timestamp: Date.now(),
        },
        cookie,
      })
      const data = payload?.data || {}
      const items = Array.isArray(data.special_list)
        ? data.special_list
        : []
      return {
        platform: 'kugou',
        playlists: items.map((item) => ({
          platform: 'kugou',
          id: String(
            item.global_collection_id ||
              item.specialid ||
              '',
          ),
          name: String(item.specialname || '酷狗歌单'),
          coverImgUrl: String(
            item.imgurl ||
              item.flexible_cover ||
              item.pic ||
              '',
          ).replace('{size}', '400'),
          description: String(item.intro || ''),
          playCount: Number(item.play_count) || 0,
          trackCount:
            Number(item.song_count || item.count) || 0,
          creator: {
            nickname: String(item.nickname || '酷狗用户'),
            avatarUrl: '',
          },
          tags: Array.isArray(item.tags)
            ? item.tags.map((tag) => String(tag.tag_name || ''))
            : [],
        })),
        total:
          currentPage * pageSize + (data.has_next ? 1 : 0),
      }
    },

    async getPlaylist({ id, cookie }) {
      const [detailPayload, tracksPayload] = await Promise.all([
        client.get(paths.playlistDetail, {
          params: { ids: id, timestamp: Date.now() },
          cookie,
        }),
        client.get(paths.playlistTracks, {
          params: {
            id,
            page: 1,
            pagesize: 100,
            timestamp: Date.now(),
          },
          cookie,
        }),
      ])
      const detail = Array.isArray(detailPayload?.data)
        ? detailPayload.data[0]
        : detailPayload?.data?.list_info
      if (!detail) {
        throw new AppError('PLAYLIST_NOT_FOUND', '酷狗歌单不存在', 404)
      }
      const tracks = Array.isArray(tracksPayload?.data?.songs)
        ? tracksPayload.data.songs.map(mapTrack)
        : []
      const enrichedTracks = await enrichTracksWithPrivilege(
        tracks,
        cookie,
      )
      return {
        platform: 'kugou',
        playlist: {
          platform: 'kugou',
          id: String(detail.global_collection_id || id),
          name: String(detail.name || '酷狗歌单'),
          coverImgUrl: String(
            detail.pic || detail.imgurl || '',
          ).replace('{size}', '400'),
          description: String(detail.intro || ''),
          playCount: Number(detail.play_count) || 0,
          subscribedCount: Number(detail.collect_total) || 0,
          shareCount: 0,
          trackCount: Number(detail.count) || enrichedTracks.length,
          creator: {
            nickname: String(
              detail.list_create_username || '酷狗用户',
            ),
            avatarUrl: String(detail.create_user_pic || ''),
          },
          tags: String(detail.tags || '')
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
          createTime:
            Number(detail.create_time) * 1000 || null,
          tracks: enrichedTracks,
        },
      }
    },

    async getAlbum({ id, cookie }) {
      const pageSize = 50
      const [detailPayload, firstSongsPayload] = await Promise.all([
        client.get(paths.albumDetail, {
          params: { id, timestamp: Date.now() },
          cookie,
        }),
        client.get(paths.albumSongs, {
          params: {
            id,
            page: 1,
            pagesize: pageSize,
            timestamp: Date.now(),
          },
          cookie,
        }),
      ])
      const detail = Array.isArray(detailPayload?.data)
        ? detailPayload.data[0]
        : detailPayload?.data
      if (!detail) {
        throw new AppError('ALBUM_NOT_FOUND', '酷狗专辑不存在', 404)
      }
      const total = Number(firstSongsPayload?.data?.total) || 0
      const pageCount = Math.max(1, Math.ceil(total / pageSize))
      const remainingPages = await Promise.all(
        Array.from(
          { length: Math.max(0, Math.min(pageCount, 10) - 1) },
          (_, index) =>
            client.get(paths.albumSongs, {
              params: {
                id,
                page: index + 2,
                pagesize: pageSize,
                timestamp: Date.now(),
              },
              cookie,
            }),
        ),
      )
      const rawTracks = [
        ...(Array.isArray(firstSongsPayload?.data?.songs)
          ? firstSongsPayload.data.songs
          : []),
        ...remainingPages.flatMap((payload) =>
          Array.isArray(payload?.data?.songs) ? payload.data.songs : [],
        ),
      ]
      const tracks = rawTracks.map(mapTrack)
      const enrichedTracks = await enrichTracksWithPrivilege(
        tracks,
        cookie,
      )
      const artists = (
        Array.isArray(detail.authors) ? detail.authors : []
      ).map((artist) => ({
        platform: 'kugou',
        id: String(artist.author_id || ''),
        name: String(artist.author_name || ''),
      }))
      const publishDate = String(detail.publish_date || '')
      const publishTimestamp = publishDate ? Date.parse(publishDate) : NaN
      const coverUrl = String(detail.sizable_cover || '')
        .replace('{size}', '640')
      const album = {
        platform: 'kugou',
        id: String(detail.album_id || id),
        title: String(detail.album_name || ''),
        name: String(detail.album_name || ''),
        picUrl: coverUrl,
        coverUrl,
        artists,
        artist: artists[0] || {
          platform: 'kugou',
          id: '',
          name: String(detail.author_name || ''),
        },
        publishDate,
        publishTime: Number.isFinite(publishTimestamp)
          ? publishTimestamp
          : null,
        company: String(detail.publish_company || ''),
        description: String(detail.intro || ''),
        subType: String(detail.type || ''),
        type: String(detail.type || '专辑'),
        language: String(detail.language || ''),
        size: total || enrichedTracks.length,
        tracks: enrichedTracks,
      }
      return { platform: 'kugou', album }
    },

    async getAlbumComments({
      id,
      offset = 0,
      limit = 20,
      cookie,
    }) {
      const pageSize = Math.max(1, Math.min(Number(limit) || 20, 50))
      const page = Math.floor(Math.max(0, Number(offset) || 0) / pageSize) + 1
      const payload = await client.get(paths.albumComments, {
        params: {
          id,
          page,
          pagesize: pageSize,
          timestamp: Date.now(),
        },
        cookie,
      })
      if (Number(payload?.status) !== 1) {
        throw new AppError(
          'KUGOU_ALBUM_COMMENTS_FAILED',
          payload?.msg || payload?.message || '酷狗专辑评论读取失败',
          502,
        )
      }
      const mapComment = (item = {}) => {
        const dateText = String(item.addtime || '')
        const parsedTime = dateText
          ? Date.parse(`${dateText.replace(' ', 'T')}+08:00`)
          : 0
        return {
          platform: 'kugou',
          commentId: String(item.id || ''),
          content: String(item.content || ''),
          time: Number.isFinite(parsedTime) ? parsedTime : 0,
          user: {
            id: String(item.user_id || ''),
            userId: String(item.user_id || ''),
            nickname: String(item.user_name || '酷狗用户'),
            avatarUrl: String(item.user_pic || '').replace(
              /^http:/,
              'https:',
            ),
          },
          likedCount: Number(item.like?.likenum) || 0,
          liked: Boolean(item.like?.haslike),
          richContent: String(item.richcontent || ''),
          imageUrls: extractCommentImageUrls(item),
        }
      }
      const comments = (
        Array.isArray(payload.list) ? payload.list : []
      ).map(mapComment)
      const hotComments = (
        Array.isArray(payload.hot_list) ? payload.hot_list : []
      ).map(mapComment)
      return {
        platform: 'kugou',
        albumId: String(id),
        numericId: String(id),
        title: '',
        comments,
        hotComments,
        total:
          Number(payload.count || payload.combine_count) ||
          comments.length + hotComments.length,
        offset: Math.max(0, Number(offset) || 0),
        limit: pageSize,
      }
    },

    async listArtistAlbums({
      artistId = '',
      artistName = '',
      limit = 8,
      cookie,
    }) {
      let authorId = String(artistId || '').trim()
      let authorName = String(artistName || '').trim()

      if (!authorId && authorName) {
        const payload = await client.get(paths.search, {
          params: {
            keywords: authorName,
            type: 'author',
            page: 1,
            pagesize: 10,
            timestamp: Date.now(),
          },
          cookie,
        })
        const authors = Array.isArray(payload?.data?.lists)
          ? payload.data.lists
          : []
        const normalized = authorName
          .toLowerCase()
          .replace(/\s+/g, '')
        const selected =
          authors.find(
            (item) =>
              String(item.AuthorName || '')
                .toLowerCase()
                .replace(/\s+/g, '') === normalized,
          ) ||
          authors
            .slice()
            .sort((left, right) => Number(right.Heat) - Number(left.Heat))[0]
        if (selected) {
          authorId = String(selected.AuthorId || '')
          authorName = String(selected.AuthorName || authorName)
        }
      }

      if (!authorId) {
        throw new AppError(
          'KUGOU_ARTIST_NOT_FOUND',
          '没有找到对应的酷狗歌手',
          404,
        )
      }

      const payload = await client.get(paths.artistAlbums, {
        params: {
          id: authorId,
          page: 1,
          pagesize: Math.max(1, Math.min(Number(limit) || 8, 30)),
          sort: 'hot',
          timestamp: Date.now(),
        },
        cookie,
      })
      const albums = (
        Array.isArray(payload?.data) ? payload.data : []
      ).map((item) => {
        const coverUrl = String(item.sizable_cover || '')
          .replace('{size}', '400')
        const artists = (
          Array.isArray(item.authors) ? item.authors : []
        ).map((artist) => ({
          platform: 'kugou',
          id: String(artist.author_id || ''),
          name: String(artist.author_name || ''),
        }))
        const publishDate = String(item.publish_date || '')
        const publishTimestamp = publishDate ? Date.parse(publishDate) : NaN
        return {
          platform: 'kugou',
          id: String(item.album_id || ''),
          title: String(item.album_name || ''),
          name: String(item.album_name || ''),
          picUrl: coverUrl,
          coverUrl,
          artists,
          artist: artists[0] || null,
          publishDate,
          publishTime: Number.isFinite(publishTimestamp)
            ? publishTimestamp
            : null,
          description: String(item.intro || ''),
          company: String(item.publish_company || ''),
          type: String(item.type || '专辑'),
          subType: String(item.type || ''),
          trackCount: Number(item.latest_song?.song_count) || 0,
        }
      })
      return {
        platform: 'kugou',
        artist: {
          platform: 'kugou',
          id: authorId,
          name: authorName,
        },
        albums,
      }
    },

    async getSession({ cookie }) {
      const session = mapSession(cookie)
      if (!cookie) {
        return {
          ...session,
          configured: false,
          credentialSource: 'none',
          validated: false,
          validation: 'cookie-missing',
          cookie: null,
        }
      }

      try {
        const payload = await client.get('/user/info', {
          cookie,
          params: { timestamp: Date.now() },
        })
        const data = payload?.data || {}
        return {
          ...session,
          loggedIn: true,
          accountId: String(
            data.userid || data.user_id || session.accountId || '',
          ),
          profile: {
            id: String(
              data.userid || data.user_id || session.accountId || '',
            ),
            nickname: String(
              data.nickname || data.nick_name || data.nick || '酷狗音乐用户',
            ),
            avatarUrl: String(
              data.pic || data.avatar || data.img || '',
            ),
          },
          configured: true,
          credentialSource: 'request',
          validated: true,
          validation: 'valid',
          cookie: null,
        }
      } catch {
        return {
          ...session,
          loggedIn: false,
          configured: true,
          credentialSource: 'request',
          validated: true,
          validation: 'invalid',
          cookie: null,
        }
      }
    },

    async getVipInfo({ cookie }) {
      const cookieValues = parseCookieString(cookie)
      let vipType = Number(cookieValues.vip_type || 0)
      let vipToken = cookieValues.vip_token || ''
      let expiresAt = null

      if (cookie) {
        try {
          const payload = await client.get('/user/vip/detail', {
            params: { timestamp: Date.now() },
            cookie,
          })
          vipType =
            Number(
              findValueByKeys(payload, [
                'vip_type',
                'vipType',
                'user_type',
                'userType',
              ]),
            ) || vipType
          vipToken =
            String(
              findValueByKeys(payload, [
                'vip_token',
                'vipToken',
                'token',
              ]) || vipToken,
            )
          expiresAt =
            Number(
              findValueByKeys(payload, [
                'vip_end_time',
                'vipEndTime',
                'end_time',
                'endTime',
                'expiresAt',
              ]),
            ) ||
            null
          if (expiresAt && expiresAt < 1_000_000_000_000) {
            expiresAt *= 1000
          }
        } catch {
          // Use the VIP fields already present in the login cookie.
        }
      }

      return {
        platform: 'kugou',
        configured: Boolean(cookie),
        isVip: vipType > 0 || Boolean(vipToken),
        vipType: vipType || null,
        superVip: vipType === 6,
        expiresAt,
        source: 'platform',
      }
    },

    async getQrKey({ cookie }) {
      const requestCookie = await ensureDeviceCookies(cookie)
      const response = await client.request(paths.qrKey, {
        params: {
          type: 'web',
          timestamp: Date.now(),
        },
        cookie: requestCookie,
      })
      captureDeviceCookies(response.headers)
      const qrKey = response.data?.data?.qrcode
      const qrImage = response.data?.data?.qrcode_img
      if (!qrKey || !qrImage) {
        throw new AppError(
          'KUGOU_QR_CREATE_FAILED',
          '酷狗没有返回完整二维码数据',
          502,
        )
      }
      qrSessions.set(String(qrKey), {
        qrImage: String(qrImage),
        expiresAt: Date.now() + 2 * 60 * 1000,
      })
      return {
        platform: 'kugou',
        key: String(qrKey),
        expiresIn: 120,
      }
    },

    async createQr({ key }) {
      const session = qrSessions.get(String(key))
      if (!session || session.expiresAt <= Date.now()) {
        qrSessions.delete(String(key))
        throw new AppError(
          'KUGOU_QR_SESSION_EXPIRED',
          '酷狗二维码会话不存在或已过期',
          410,
        )
      }
      return {
        platform: 'kugou',
        key: String(key),
        qrUrl: '',
        qrImage: session.qrImage,
      }
    },

    async checkQr({ key, cookie }) {
      const session = qrSessions.get(String(key))
      if (!session || session.expiresAt <= Date.now()) {
        qrSessions.delete(String(key))
        return {
          platform: 'kugou',
          code: 800,
          message: '酷狗二维码已过期',
        }
      }

      const requestCookie = await ensureDeviceCookies(cookie)
      const response = await client.request(paths.qrCheck, {
        params: {
          key,
          timestamp: Date.now(),
        },
        cookie: requestCookie,
      })
      captureDeviceCookies(response.headers)
      const upstreamStatus = Number(response.data?.data?.status)
      const codeMap = {
        0: 800,
        1: 801,
        2: 802,
        4: 200,
      }
      const code = codeMap[upstreamStatus] || 801
      if (code === 800 || code === 200) {
        qrSessions.delete(String(key))
      }
      if (code !== 200) {
        return {
          platform: 'kugou',
          code,
          message:
            code === 800
              ? '酷狗二维码已过期'
              : code === 802
                ? '已扫码，请在手机上确认'
                : '等待扫码',
        }
      }

      const loginCookie = serializeCookies({
        ...parseCookieString(cookie),
        ...deviceCookies,
        ...responseCookies(response.headers),
        vip_type: response.data?.data?.vip_type,
        vip_token: response.data?.data?.vip_token,
      })
      const loginSession = mapSession(loginCookie)
      return {
        ...loginSession,
        loggedIn: true,
        anonymous: false,
        accountId: String(
          response.data?.data?.userid || loginSession.accountId || '',
        ),
        profile: {
          id: String(
            response.data?.data?.userid || loginSession.accountId || '',
          ),
          nickname: '酷狗音乐用户',
          avatarUrl: '',
        },
        cookie: loginCookie,
        code: 200,
        expiresAt: null,
      }
    },

    async verifyPhoneCode() {
      unsupportedLogin()
    },

    async sendPhoneCode({ phone, cookie }) {
      const requestCookie = await ensureDeviceCookies(cookie)
      const response = await client.request(paths.phoneCode, {
        params: {
          mobile: phone,
          timestamp: Date.now(),
        },
        cookie: requestCookie,
      })
      captureDeviceCookies(response.headers)
      return {
        platform: 'kugou',
        sent:
          Number(response.data?.status) === 1 ||
          Number(response.data?.error_code) === 0,
        message: String(response.data?.error || response.data?.msg || ''),
      }
    },

    async loginPhone({ phone, captcha, cookie }) {
      const requestCookie = await ensureDeviceCookies(cookie)
      const response = await client.request(paths.phoneLogin, {
        params: {
          mobile: phone,
          code: captcha,
          timestamp: Date.now(),
        },
        cookie: requestCookie,
      })
      captureDeviceCookies(response.headers)
      const data = response.data?.data || {}
      const loginCookie = serializeCookies({
        ...parseCookieString(cookie),
        ...deviceCookies,
        ...responseCookies(response.headers),
      })
      if (Number(response.data?.status) !== 1 || !data.token) {
        throw new AppError(
          'KUGOU_LOGIN_FAILED',
          response.data?.error ||
            response.data?.msg ||
            '酷狗手机号登录失败',
          502,
        )
      }
      return {
        ...mapSession(loginCookie),
        platform: 'kugou',
        loggedIn: true,
        anonymous: false,
        accountId: String(data.userid || ''),
        profile: {
          id: String(data.userid || ''),
          nickname: '酷狗音乐用户',
          avatarUrl: '',
        },
        cookie: loginCookie,
      }
    },

    async listFavorites() {
      throw new AppError(
        'FAVORITE_NOT_SUPPORTED',
        '酷狗收藏接口尚未接入',
        501,
      )
    },

    async setFavorite() {
      throw new AppError(
        'FAVORITE_NOT_SUPPORTED',
        '酷狗收藏接口尚未接入',
        501,
      )
    },
  }
}

module.exports = {
  createKugouProvider,
  normalizeKugouQuality,
}
