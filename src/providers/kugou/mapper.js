const PLATFORM = 'kugou'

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
  const id =
    value.FileHash ||
    value.hash ||
    value.filehash ||
    value.audio_info?.hash
  const title =
    value.SongName ||
    value.songname ||
    value.audio_name ||
    value.filename ||
    value.name
  return Boolean(id && title)
}

function extractSearch(payload) {
  const data = payload?.data
  const candidates = [
    data?.lists,
    data?.list,
    data?.songs,
    data?.info,
  ]
  const tracks =
    candidates.find((items) => Array.isArray(items)) || findTrackArray(payload)
  return {
    tracks,
    total:
      Number(data?.total ?? data?.Total ?? data?.total_count) ||
      findNumberByKey(payload, ['total', 'Total', 'total_count']),
  }
}

function extractTrack(payload) {
  const data = Array.isArray(payload?.data) ? payload.data[0] : payload?.data
  const quality =
    Array.isArray(payload?.quality_vip) ? payload.quality_vip[0] : null
  if (data && typeof data === 'object') {
    return quality ? { ...data, quality_vip: quality } : data
  }
  return findTrackObject(payload)
}

function findTrackArray(payload) {
  let result = []
  walk(payload, (value) => {
    if (Array.isArray(value) && value.some((item) => isTrackLike(item))) {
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

function mapArtist(raw) {
  const base = raw?.base || raw
  return {
    platform: PLATFORM,
    id: asString(
      base?.id ||
        base?.singerid ||
        base?.AuthorId ||
        raw?.author_id,
    ),
    name: asString(
      base?.name ||
        base?.singername ||
        base?.SingerName ||
        base?.author_name ||
        raw?.name,
    ),
  }
}

function splitArtists(raw) {
  if (Array.isArray(raw?.authors)) return raw.authors.map(mapArtist)
  if (Array.isArray(raw?.singerinfo)) return raw.singerinfo.map(mapArtist)
  if (Array.isArray(raw?.Singers)) return raw.Singers.map(mapArtist)
  if (Array.isArray(raw?.singers)) return raw.singers.map(mapArtist)
  const name = asString(
    raw?.SingerName ||
      raw?.singername ||
      raw?.author_name ||
      raw?.singer_name,
  )
  if (!name) return []
  return [
    {
      platform: PLATFORM,
      id: asString(raw?.SingerId || raw?.singerid || raw?.AuthorId),
      name,
    },
  ]
}

function coverUrl(raw) {
  return asString(
    raw?.album_info?.sizable_cover ||
      raw?.album_info?.cover ||
      raw?.trans_param?.union_cover ||
      raw?.info?.image ||
      raw?.Image ||
      raw?.image ||
      raw?.AlbumImage ||
      raw?.album_image ||
      raw?.base?.album_image ||
      raw?.cover,
  ).replace('{size}', '400')
}

function mapTitle(raw) {
  const name = asString(
    raw?.SongName ||
      raw?.songname ||
      raw?.audio_name ||
      raw?.base?.audio_name ||
      raw?.filename ||
      raw?.base?.filename ||
      raw?.name,
  )
  const singer = asString(
    raw?.SingerName ||
      raw?.singername ||
      raw?.author_name ||
      raw?.singer_name ||
      raw?.singerinfo?.[0]?.name ||
      raw?.authors?.[0]?.author_name,
  )
  const prefix = singer ? `${singer} - ` : ''
  return prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name
}

function mapTrack(raw) {
  const albumInfo = raw?.album_info || {}
  const audioInfo = raw?.audio_info || {}
  const relateAlbumId = raw?.relate_goods?.find(
    (item) => item?.album_id && String(item.album_id) !== '0',
  )?.album_id
  const albumId = asString(
    (String(raw?.album_id || '') !== '0' ? raw?.album_id : '') ||
      raw?.recommend_album_id ||
      relateAlbumId ||
      raw?.AlbumID ||
      raw?.albumid ||
      raw?.base?.album_id ||
      albumInfo.album_id,
  )
  const cover = coverUrl(raw)
  const duration = asNumber(
    raw?.durationMs,
    Number(raw?.Duration) * 1000,
    Number(raw?.duration) * 1000,
    raw?.timelength,
    raw?.Timelength,
    raw?.timelen,
    raw?.audio_info?.duration_128,
    raw?.audio_info?.duration_320,
    raw?.info?.duration,
    audioInfo.timelength,
    audioInfo.timelength_128,
  )
  const id = asString(
    raw?.FileHash ||
      raw?.hash ||
      raw?.filehash ||
      audioInfo.hash ||
      audioInfo.hash_128 ||
      audioInfo.hash_320 ||
      raw?.deprecated?.hash ||
      raw?.base?.audio_id ||
      raw?.audio_id,
  )
  const explicitPrivilege = Number(
    raw?.Privilege ?? raw?.privilege ?? 0,
  )
  const explicitPayType = Number(
    raw?.PayType ?? raw?.pay_type ?? 0,
  )
  const explicitPrice = Number(raw?.Price ?? raw?.price ?? 0)
  const rankPrivilege = Number(
    raw?.privilege_download?.privilege_128 ?? 0,
  )
  const rankPayType = Number(raw?.deprecated?.pay_type ?? 0)
  const isSearchShape =
    raw?.PayType !== undefined || raw?.Price !== undefined
  const isRankShape =
    raw?.privilege_download !== undefined ||
    raw?.deprecated !== undefined
  const vip = isSearchShape
    ? explicitPrivilege >= 10 ||
      explicitPayType > 0 ||
      explicitPrice > 0
    : isRankShape
      ? rankPrivilege >= 10 || rankPayType > 0
      : explicitPrivilege >= 10 || explicitPayType > 0
  return {
    platform: PLATFORM,
    id,
    title: mapTitle(raw),
    artists: splitArtists(raw),
    album: {
      platform: PLATFORM,
      id: albumId,
      title: asString(
        raw?.AlbumName ||
          raw?.album_name ||
          raw?.albumname ||
          raw?.albuminfo?.name ||
          raw?.base?.album_name ||
          albumInfo.album_name,
      ),
      coverUrl: cover,
    },
    coverUrl: cover,
    durationMs: duration,
    fee: vip ? 1 : 0,
    vip,
    extras: {
      albumAudioId: asString(
        raw?.album_audio_id ||
          raw?.AlbumAudioID ||
          raw?.MixSongID ||
          raw?.mixsongid ||
          raw?.audio_id ||
          raw?.base?.album_audio_id ||
          raw?.Audioid,
      ),
    },
  }
}

function findObjectByKeys(payload, keys) {
  let result = null
  walk(payload, (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false
    }
    if (keys.some((key) => value[key] !== undefined && value[key] !== null)) {
      result = value
      return true
    }
    return false
  })
  return result
}

function findStringByKeys(payload, keys) {
  const object = findObjectByKeys(payload, keys)
  if (!object) return ''
  for (const key of keys) {
    if (typeof object[key] === 'string' && object[key]) {
      return object[key]
    }
  }
  return ''
}

function mapPlayback(payload, { id, quality = 'standard' } = {}) {
  const nested =
    findObjectByKeys(payload, ['url', 'play_url', 'playUrl', 'backup_url']) ||
    {}
  const candidates = [
    payload?.url,
    payload?.play_url,
    payload?.playUrl,
    payload?.backup_url,
    payload?.data?.url,
    payload?.data?.play_url,
    payload?.data?.playUrl,
    payload?.data?.backup_url,
    nested.url,
    nested.play_url,
    nested.playUrl,
    nested.backup_url,
  ]
  const directUrl = candidates
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .map(asString)
    .find((value) => /^https?:\/\//i.test(value)) || ''
  const item = payload?.data && typeof payload.data === 'object'
    ? payload.data
    : nested
  const expiresAt = asNumber(
    item.expireAt,
    Number(item.expire) * 1000,
    Number(item.expiration) * 1000,
  )
  const errorCode = Number(payload?.errcode || payload?.error_code)
  const requiresLogin = errorCode === 20028
  const failProcess = Array.isArray(payload?.fail_process)
    ? payload.fail_process.map((item) => String(item))
    : []
  const accountOrEntitlementRequired =
    !directUrl &&
    Number(payload?.status) === 2 &&
    failProcess.some((item) => ['pkg', 'buy'].includes(item))

  return {
    platform: PLATFORM,
    trackId: asString(id),
    directUrl,
    proxyUrl: `/v1/media/kugou/${encodeURIComponent(asString(id))}`,
    quality: asString(item.quality || item.level || quality),
    expiresAt: expiresAt || null,
    available: Boolean(directUrl),
    fee: item.fee ?? item.pay_type ?? null,
    freeTrial: Boolean(item.freeTrial || item.free_trial),
    reasonCode: directUrl
      ? ''
      : requiresLogin
        ? 'KUGOU_AUTH_REQUIRED'
        : accountOrEntitlementRequired
          ? 'KUGOU_AUTH_OR_ENTITLEMENT_REQUIRED'
        : errorCode
          ? `KUGOU_UPSTREAM_${errorCode}`
          : 'KUGOU_PLAYBACK_UNAVAILABLE',
    reason: directUrl
      ? ''
      : requiresLogin
        ? '当前免费歌曲需要登录酷狗账号，但不需要 VIP'
      : accountOrEntitlementRequired
        ? '酷狗未返回播放地址，需要登录账号或当前账号没有该歌曲播放权限'
      : asString(
          payload?.error ||
            payload?.msg ||
            payload?.message ||
            payload?.error_msg ||
            (typeof payload?.data === 'string' ? payload.data : '') ||
            payload?.data?.error ||
            payload?.data?.message ||
            payload?.data?.error_msg,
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
  const accountId = asString(values.userid || values.userId || values.uid)
  const token = asString(values.token || values.Token)

  return {
    platform: PLATFORM,
    anonymous: !cookie,
    loggedIn: Boolean(accountId && token),
    accountId,
    profile: null,
    cookie: null,
    loginModes: ['qr', 'cookie'],
  }
}

module.exports = {
  extractSearch,
  extractTrack,
  findNumberByKey,
  findObjectByKeys,
  findStringByKeys,
  findTrackArray,
  findTrackObject,
  mapPlayback,
  mapSession,
  mapTrack,
}
