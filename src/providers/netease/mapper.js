// 将网易云接口响应转换为 Minimo 统一数据。
function mapArtist(artist) {
  return {
    platform: 'netease',
    id: String(artist?.id || ''),
    name: String(artist?.name || ''),
  }
}

function mapArtistSummary(artist) {
  return {
    ...mapArtist(artist),
    avatarUrl: String(artist?.picUrl || artist?.img1v1Url || ''),
    description: String(artist?.briefDesc || ''),
    aliases: Array.isArray(artist?.alias)
      ? artist.alias.map(String)
      : [],
    albumCount: Number(artist?.albumSize ?? artist?.albumNum) || 0,
    songCount: Number(artist?.musicSize ?? artist?.songNum) || 0,
    mvCount: Number(artist?.mvSize ?? artist?.mvNum) || 0,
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

function mapAlbumSummary(album) {
  if (!album) return null
  const artists = Array.isArray(album.artists)
    ? album.artists.map(mapArtist)
    : album.artist
      ? [mapArtist(album.artist)]
      : []
  const publishTime = Number(album.publishTime) || null
  return {
    platform: 'netease',
    id: String(album.id || ''),
    title: String(album.name || album.title || ''),
    coverUrl: String(
      album.picUrl || album.blurPicUrl || album.coverUrl || '',
    ),
    artists,
    artist: artists[0] || null,
    publishTime,
    publishDate: publishTime
      ? new Date(publishTime).toISOString().slice(0, 10)
      : '',
    description: String(album.description || album.briefDesc || ''),
    company: String(album.company || ''),
    trackCount: Number(album.size ?? album.songCount) || 0,
    type: String(album.type || album.subType || '专辑'),
  }
}

function mapPlaylistSummary(playlist) {
  if (!playlist) return null
  return {
    platform: 'netease',
    id: String(playlist.id || ''),
    name: String(
      playlist.name || playlist.title || '网易云歌单',
    ),
    coverImgUrl: String(
      playlist.coverImgUrl ||
        playlist.picUrl ||
        playlist.coverUrl ||
        '',
    ),
    description: String(playlist.description || playlist.copywriter || ''),
    playCount: Number(playlist.playCount) || 0,
    trackCount: Number(playlist.trackCount) || 0,
    creator:
      playlist.creator || playlist.userId
        ? {
            id: String(
              playlist.creator?.userId || playlist.userId || '',
            ),
            nickname: String(
              playlist.creator?.nickname || '网易云用户',
            ),
            avatarUrl: String(
              playlist.creator?.avatarUrl || '',
            ),
          }
        : null,
    tags: Array.isArray(playlist.tags) ? playlist.tags.map(String) : [],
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
  mapArtistSummary,
  mapAlbum,
  mapAlbumSummary,
  mapPlaylistSummary,
  mapTrack,
  mapLoginSession,
}
