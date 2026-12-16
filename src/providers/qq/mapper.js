const PLATFORM = 'qq'

function normalizeImageUrl(value) {
  const text = asString(value).trim()
  if (!text) return ''
  if (text.startsWith('//')) return `https:${text}`
  return text.replace(/^http:/i, 'https:')
}

function asString(value) {
  if (value === undefined || value === null) return ''
  return String(value)
}

function asNumber(...values) {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number) && number > 0) return number
  }
  return 0
}

function asTimestamp(...values) {
  const number = asNumber(...values)
  if (!number) return null
  return number < 1_000_000_000_000 ? number * 1000 : number
}

function mapMembership(source = {}) {
  const rawStatus = asString(
    source.vipStatus || source.status || '',
  ).toLowerCase()
  const rawTier = asString(
    source.vipTier || source.tier || '',
  ).toLowerCase()
  const status =
    rawStatus === 'vip'
      ? 'vip'
      : rawStatus === 'nonvip' || rawStatus === 'non-vip'
        ? 'non-vip'
        : rawTier === 'vip' || rawTier === 'svip'
          ? 'vip'
          : 'unknown'
  return {
    status,
    tier:
      rawTier === 'svip'
        ? 'svip'
        : rawTier === 'vip'
          ? 'vip'
          : null,
    level: asNumber(source.vipLevel, source.level) || null,
    year: Boolean(source.vipYear ?? source.year),
    expiresAt: asTimestamp(
      source.vipExpireTime,
      source.expiresAt,
      source.expireTime,
    ),
    verifiedAt: Date.now(),
  }
}

function walk(value, visitor, depth = 0) {
  if (!value || depth > 10) return false
  if (visitor(value)) return true
  if (Array.isArray(value)) {
    return value.some((item) => walk(item, visitor, depth + 1))
  }
  if (typeof value === 'object') {
    return Object.values(value).some((item) => walk(item, visitor, depth + 1))
  }
  return false
}

function isTrackLike(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const id = value.songmid || value.mid || value.songMid || value.id
  const title =
    value.songname || value.name || value.title || value.track_info?.name
  return Boolean(id && title)
}

function extractSearch(payload) {
  const data = payload?.data
  const tracks = Array.isArray(payload?.songs)
    ? payload.songs
    : Array.isArray(data?.songs)
      ? data.songs
      : Array.isArray(data?.list)
        ? data.list
        : findTrackArray(payload)
  return {
    tracks,
    total:
      Number(
        payload?.total ??
          data?.total ??
          data?.totalnum ??
          data?.meta?.sum ??
          payload?.meta?.total,
      ) || findNumberByKey(payload, ['total', 'totalnum', 'total_count']),
  }
}

function extractTrack(payload) {
  const track = payload?.data?.track_info
  if (track && typeof track === 'object') return track
  return findTrackObject(payload)
}

function findTrackArray(payload) {
  let result = []
  walk(payload, (value) => {
    if (
      Array.isArray(value) &&
      value.some((item) => isTrackLike(item))
    ) {
      result = value
      return true
    }
    return false
  })
  return result
}

function findTrackObject(payload) {
  let result = null
  walk(payload, (value) => {
    if (isTrackLike(value)) {
      result = value
      return true
    }
    return false
  })
  return result
}

function findNumberByKey(payload, keys) {
  let result = 0
  walk(payload, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false
    }
    for (const key of keys) {
      const number = Number(value[key])
      if (Number.isFinite(number) && number >= 0) {
        result = number
        return true
      }
    }
    return false
  })
  return result
}

function coverFromAlbum(album, raw) {
  const direct =
    raw?.coverUrl ||
    raw?.albumCover ||
    raw?.pic ||
    raw?.picUrl ||
    album?.coverUrl ||
    album?.picUrl
  if (direct) return asString(direct)

  const albumMid =
    album?.mid ||
    raw?.albummid ||
    raw?.albumMid ||
    raw?.album?.mid
  return albumMid
    ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`
    : ''
}

function mapArtist(artist) {
  return {
    platform: PLATFORM,
    id: asString(
      artist?.mid ||
        artist?.id ||
        artist?.singermid ||
        artist?.singer_mid,
    ),
    name: asString(
      artist?.name ||
        artist?.title ||
        artist?.singerName ||
        artist?.singer_name,
    ),
  }
}

function stripMarkup(value) {
  return asString(value).replace(/<[^>]+>/g, '').trim()
}

function mapArtistSummary(artist = {}) {
  return {
    platform: PLATFORM,
    id: asString(
      artist.singerMID ||
        artist.singerMid ||
        artist.singermid ||
        artist.mid ||
        artist.singer_mid,
    ),
    name: stripMarkup(
      artist.singerName ||
        artist.name ||
        artist.title ||
        artist.singer_name,
    ),
    avatarUrl: normalizeImageUrl(
      artist.singerPic ||
        artist.pic ||
        artist.avatar ||
        artist.photo?.new_photo,
    ),
    description: stripMarkup(
      artist.desc ||
        artist.description ||
        artist.subtitle ||
        artist.subhead,
    ),
    albumCount: asNumber(artist.albumNum, artist.album_count),
    songCount: asNumber(artist.songNum, artist.song_count),
    mvCount: asNumber(artist.mvNum, artist.mv_count),
  }
}

function mapPlaylistSummary(playlist = {}) {
  const basic = playlist.basic || playlist
  const cover = basic.cover || {}
  return {
    platform: PLATFORM,
    id: asString(
      basic.dissid ||
        basic.tid ||
        basic.id ||
        basic.content_id,
    ),
    name: stripMarkup(
      basic.dissname ||
        basic.title ||
        basic.name,
    ),
    coverImgUrl: normalizeImageUrl(
      basic.logo ||
        cover.big_url ||
        cover.medium_url ||
        cover.default_url ||
        basic.coverUrl,
    ),
    description: stripMarkup(
      basic.subhead ||
        basic.description ||
        basic.desc,
    ),
    playCount: asNumber(
      basic.listennum,
      basic.listennum_long,
      basic.play_cnt,
    ),
    trackCount: asNumber(basic.songnum, basic.song_count),
    creator: {
      nickname: stripMarkup(
        basic.nickname ||
          basic.creator?.nick ||
          basic.host_nick,
      ),
      avatarUrl: normalizeImageUrl(
        basic.creator?.avatar || basic.headurl,
      ),
    },
    tags: Array.isArray(basic.tag_list)
      ? basic.tag_list.map((tag) =>
          stripMarkup(tag.name || tag),
        )
      : [],
  }
}

function mapTrack(raw) {
  const artistsRaw = raw?.singer || raw?.singers || raw?.artist || []
  const artists = Array.isArray(artistsRaw) ? artistsRaw : [artistsRaw]
  const album = raw?.album || {}
  const albumMid =
    album.mid ||
    album.albumMid ||
    raw?.albummid ||
    raw?.albumMid ||
    ''
  const duration = asNumber(
    raw?.durationMs,
    Number(raw?.interval) * 1000,
    Number(raw?.duration) * 1000,
    raw?.timelength,
  )
  const mediaId =
    raw?.file?.media_mid ||
    raw?.file?.mediaMid ||
    raw?.file?.strMediaId ||
    raw?.media_mid ||
    raw?.mediaMid ||
    raw?.strMediaMid ||
    raw?.strMediaId
  const pay = raw?.pay || {}
  const fee = Number(pay.pay_play ?? raw?.fee ?? 0)

  return {
    platform: PLATFORM,
    id: asString(
      raw?.mid ||
        raw?.songmid ||
        raw?.songMid ||
        raw?.track_info?.mid,
    ),
    title: asString(
      raw?.name ||
        raw?.songname ||
        raw?.title ||
        raw?.track_info?.name,
    ),
    artists: artists.filter(Boolean).map(mapArtist),
    album: {
      platform: PLATFORM,
      id: asString(albumMid || album.id),
      title: asString(
        album.name ||
          album.title ||
          raw?.albumname ||
          raw?.album_name,
      ),
      coverUrl: coverFromAlbum(album, raw),
    },
    coverUrl: coverFromAlbum(album, raw),
    durationMs: duration,
    fee: Number.isFinite(fee) ? fee : 0,
    // price_track is the download/purchase price and does not determine
    // whether the track can be played online. pay_play is the playback fee.
    vip: fee === 1,
    extras: {
      songId: asString(
        raw?.id || raw?.songid || raw?.songId || raw?.track_info?.id,
      ),
      mediaId: asString(mediaId),
    },
  }
}

function decodeLyric(value) {
  const text = asString(value)
  if (!text) return ''
  if (/[\[\]<>]/.test(text) || /\s/.test(text)) return text
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(text)) return text

  try {
    const decoded = Buffer.from(text, 'base64').toString('utf8')
    if (/[\[\]<>]/.test(decoded)) return decoded
  } catch {
    // Keep the original value when it is not base64.
  }
  return text
}

function findStringByKeys(payload, keys) {
  const data = payload?.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const key of keys) {
      if (typeof data[key] === 'string' && data[key]) {
        return data[key]
      }
    }
  }

  let result = ''
  walk(payload, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false
    }
    for (const key of keys) {
      if (typeof value[key] === 'string' && value[key]) {
        result = value[key]
        return true
      }
    }
    return false
  })
  return result
}

function findPlaybackObject(payload) {
  let result = null
  walk(payload, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false
    }
    if (value.purl || value.url || value.playUrl) {
      result = value
      return true
    }
    return false
  })
  return result
}

function joinPlaybackUrl(value, object) {
  const raw = asString(value)
  if (/^https?:\/\//i.test(raw)) return raw
  if (!raw) return ''
  const sip = Array.isArray(object?.sip) ? object.sip[0] : object?.sip
  return sip ? `${asString(sip).replace(/\/+$/, '')}/${raw.replace(/^\/+/, '')}` : ''
}

function findDirectPlaybackUrl(payload) {
  if (typeof payload === 'string' && /^https?:\/\//i.test(payload)) {
    return payload
  }
  if (typeof payload?.data === 'string' && /^https?:\/\//i.test(payload.data)) {
    return payload.data
  }
  if (Array.isArray(payload?.data)) {
    const direct = payload.data.find(
      (value) => typeof value === 'string' && /^https?:\/\//i.test(value),
    )
    if (direct) return direct
  }
  return ''
}

function mapPlayback(payload, { id, quality = 'standard' } = {}) {
  const enhancedItem = Array.isArray(payload?.data)
    ? payload.data.find((item) => item?.mid === String(id)) ||
      payload.data[0] ||
      {}
    : null
  const item = findPlaybackObject(payload) || {}
  const directUrl =
    findDirectPlaybackUrl(payload) ||
    asString(enhancedItem?.url) ||
    joinPlaybackUrl(
      item.url || item.playUrl || item.purl || payload?.url,
      item,
    )
  const expiresAt = asNumber(
    item.expireAt,
    Number(item.expire) * 1000,
    Number(item.expiration) * 1000,
  )

  return {
    platform: PLATFORM,
    trackId: asString(id),
    directUrl,
    proxyUrl: `/v1/media/qq/${encodeURIComponent(asString(id))}`,
    quality: asString(item.quality || item.level || quality),
    expiresAt: expiresAt || null,
    available: Boolean(directUrl),
    fee: enhancedItem?.fee ?? item.fee ?? null,
    freeTrial: Boolean(item.freeTrial || item.try_begin),
    reason: directUrl
      ? ''
      : asString(
          payload?.errMsg ||
            payload?.error ||
            payload?.msg ||
            payload?.message,
        ),
  }
}

function parseCookies(cookie) {
  const entries = {}
  for (const part of asString(cookie).split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    entries[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }
  return entries
}

function mapSession(cookie) {
  const values = parseCookies(cookie)
  const accountId = asString(
    values.uin || values.wxuin || values.qqmusic_uin || values.qq_uin,
  ).replace(/^o/, '')
  const token = asString(
    values.qqmusic_key || values.qm_keyst || values.qqmusic_key_h5,
  )

  return {
    platform: PLATFORM,
    anonymous: !cookie,
    loggedIn: Boolean(accountId && token),
    accountId,
    profile: null,
    cookie: null,
    loginModes: ['cookie'],
  }
}

module.exports = {
  extractSearch,
  extractTrack,
  mapArtistSummary,
  mapPlayback,
  mapMembership,
  mapPlaylistSummary,
  mapSession,
  mapTrack,
  decodeLyric,
  findNumberByKey,
  findPlaybackObject,
  findStringByKeys,
  findTrackArray,
  findTrackObject,
}
