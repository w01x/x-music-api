// 统一搜索类型，允许前端传字符串，也兼容旧版的数字类型。
const { AppError } = require('./errors')

const SEARCH_TYPE_ALIASES = {
  song: 'song',
  songs: 'song',
  single: 'song',
  0: 'song',
  1: 'song',
  artist: 'artist',
  artists: 'artist',
  singer: 'artist',
  author: 'artist',
  album: 'album',
  albums: 'album',
  2: 'album',
  playlist: 'playlist',
  playlists: 'playlist',
  special: 'playlist',
  3: 'playlist',
}

function normalizeSearchType(value = 'song') {
  const key = String(value || 'song').trim().toLowerCase()
  const type = SEARCH_TYPE_ALIASES[key]
  if (!type) {
    throw new AppError(
      'INVALID_SEARCH_TYPE',
      '搜索类型仅支持 song、artist、album、playlist',
      400,
    )
  }
  return type
}

module.exports = {
  normalizeSearchType,
}
