// 将网易云接口响应转换为 Minimo 统一数据。
function mapArtist(artist) {
  return {
    platform: 'netease',
    id: String(artist?.id || ''),
    name: String(artist?.name || ''),
  }
}

function mapAlbum(album) {
  if (!album) {
    return null
  }
  return {
    platform: 'netease',
    id: String(album.id || ''),
    title: String(album.name || ''),
    coverUrl: String(album.picUrl || ''),
  }
}

function mapTrack(song) {
  const artists = song.artists || song.ar || []
  const album = song.album || song.al
  return {
    platform: 'netease',
    id: String(song.id || ''),
    title: String(song.name || ''),
    artists: artists.map(mapArtist),
    album: mapAlbum(album),
    coverUrl: String(album?.picUrl || ''),
    durationMs: Number(song.duration ?? song.dt) || 0,
  }
}

function mapLoginSession(body) {
  const data = body.data || body
  const account = data.account || null
  const profile = data.profile || null
  const cookie = String(body.cookie || '')
  return {
    platform: 'netease',
    anonymous: !cookie,
    loggedIn: Boolean(account || profile),
    accountId: String(account?.id || profile?.userId || ''),
    profile: profile
      ? {
          id: String(profile.userId || ''),
          nickname: String(profile.nickname || ''),
          avatarUrl: String(profile.avatarUrl || ''),
        }
      : null,
    cookie: cookie || null,
  }
}

module.exports = {
  mapArtist,
  mapAlbum,
  mapTrack,
  mapLoginSession,
}
