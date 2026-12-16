const request = require('./client/request')
const { AppError } = require('../../errors')
const { normalizeSearchType } = require('../../search-types')
const {
  mapArtistSummary,
  mapAlbumSummary,
  mapPlaylistSummary,
  mapTrack,
  mapLoginSession,
} = require('./mapper')

const modules = {
  search: require('./api/search'),
  searchHot: require('./api/search/hot'),
  songDetail: require('./api/song/detail'),
  lyric: require('./api/lyric/lrc'),
  lyricNew: require('./api/lyric/yrc'),
  songUrl: require('./api/song/playback'),
  artistDetail: require('./api/artist/detail'),
  artistAlbums: require('./api/artist/albums'),
  artistSongs: require('./api/artist/songs'),
  playlists: require('./api/browse/playlists'),
  newAlbums: require('./api/browse/new-albums'),
  toplistDetail: require('./api/browse/toplists'),
  playlistDetail: require('./api/browse/playlist-detail'),
  loginQrKey: require('./api/auth/qr-key'),
  loginQrCreate: require('./api/auth/qr-create'),
  loginQrCheck: require('./api/auth/qr-check'),
  loginStatus: require('./api/auth/login-status'),
  loginCellphone: require('./api/auth/phone-login'),
  captchaSent: require('./api/auth/send-phone-code'),
  captchaVerify: require('./api/auth/verify-phone-code'),
  like: require('./api/favorite/update'),
  likeList: require('./api/favorite/list'),
}

async function callModule(name, query, cookie) {
  try {
    return await modules[name]({ ...query, cookie }, request)
  } catch (error) {
    const body = error?.body || error || {}
    throw new AppError(
      `NETEASE_${body.code || 'UPSTREAM_ERROR'}`,
      body.msg || body.message || '网易云请求失败',
      Number(error?.status) >= 400 ? Number(error.status) : 502,
    )
  }
}

async function callBody(name, query, cookie) {
  const response = await callModule(name, query, cookie)
  return response.body || {}
}

function createNeteaseProvider() {
  return {
    platform: 'netease',
    enabled: true,
    capabilities: {
      search: true,
      trackDetail: true,
      lyrics: true,
      playback: true,
      login: true,
      favorite: true,
      nativeRecent: false,
      hotSearch: true,
      searchTypes: ['song', 'artist', 'album', 'playlist'],
      artistDetail: true,
      batchTracks: true,
      browseCharts: true,
      browsePlaylists: true,
      newAlbums: true,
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
        song: 1,
        artist: 100,
        album: 10,
        playlist: 1000,
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 30, 50))
      const currentOffset = Math.max(0, Number(offset) || 0)
      const body = await callBody(
        'search',
        {
          keywords: keyword,
          type: upstreamTypes[searchType],
          limit: pageSize,
          offset: currentOffset,
        },
        cookie,
      )
      const result = body.result || {}
      if (searchType === 'artist') {
        const artists = (result.artists || []).map(mapArtistSummary)
        return {
          platform: 'netease',
          type: 'artist',
          artists,
          items: artists,
          total: Number(result.artistCount) || artists.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'album') {
        const albums = (result.albums || [])
          .map(mapAlbumSummary)
          .filter(Boolean)
        return {
          platform: 'netease',
          type: 'album',
          albums,
          items: albums,
          total: Number(result.albumCount) || albums.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'playlist') {
        const playlists = (result.playlists || [])
          .map(mapPlaylistSummary)
          .filter(Boolean)
        return {
          platform: 'netease',
          type: 'playlist',
          playlists,
          items: playlists,
          total: Number(result.playlistCount) || playlists.length,
          offset: currentOffset,
        }
      }
      const tracks = (result.songs || []).map(mapTrack)
      return {
        platform: 'netease',
        type: 'song',
        tracks,
        items: tracks,
        total: Number(result.songCount) || tracks.length,
        offset: currentOffset,
      }
    },

    async getHotSearches({ limit = 20, cookie }) {
      const body = await callBody('searchHot', {}, cookie)
      const keywords = (body.result?.hots || [])
        .slice(0, Math.max(1, Math.min(Number(limit) || 20, 30)))
        .map((item, index) => ({
          keyword: String(item.first || ''),
          rank: index + 1,
          score: Number(item.second) || null,
          source: 'netease',
        }))
        .filter((item) => item.keyword)
      return {
        platform: 'netease',
        keywords,
        total: keywords.length,
        source: 'platform',
      }
    },

    async getTracks({ ids, cookie }) {
      if (!ids.length) {
        return { platform: 'netease', tracks: [], missing: [] }
      }
      const body = await callBody(
        'songDetail',
        { ids: ids.join(',') },
        cookie,
      )
      const byId = new Map(
        (body.songs || []).map((song) => [
          String(song.id),
          mapTrack(song),
        ]),
      )
      return {
        platform: 'netease',
        tracks: ids.map((id) => byId.get(String(id))).filter(Boolean),
        missing: ids
          .filter((id) => !byId.has(String(id)))
          .map((id) => ({
            id: String(id),
            code: 'TRACK_NOT_FOUND',
            message: '歌曲不存在',
          })),
      }
    },

    async getTrack({ id, cookie }) {
      const body = await callBody('songDetail', { ids: String(id) }, cookie)
      const song = body.songs?.[0]
      if (!song) {
        throw new AppError('TRACK_NOT_FOUND', '歌曲不存在', 404)
      }
      return mapTrack(song)
    },

    async getArtist({
      id,
      artistName = '',
      limit = 12,
      cookie,
    }) {
      if (!id && artistName) {
        const search = await this.search({
          keyword: artistName,
          type: 'artist',
          limit: 5,
          cookie,
        })
        id = search.artists?.[0]?.id || ''
      }
      if (!id) {
        throw new AppError(
          'NETEASE_ARTIST_NOT_FOUND',
          '没有找到对应的网易云歌手',
          404,
        )
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 12, 50))
      const [detailResult, songsResult, albumsResult] =
        await Promise.allSettled([
          callBody('artistDetail', { id }, cookie),
          callBody(
            'artistSongs',
            {
              id,
              limit: pageSize,
            },
            cookie,
          ),
          callBody(
            'artistAlbums',
            {
              id,
              limit: pageSize,
            },
            cookie,
          ),
        ])
      const detail =
        detailResult.status === 'fulfilled'
          ? detailResult.value.artist || {}
          : {}
      const hotSongs =
        detailResult.status === 'fulfilled' &&
        Array.isArray(detailResult.value.hotSongs)
          ? detailResult.value.hotSongs
          : songsResult.status === 'fulfilled'
            ? songsResult.value.songs || []
            : []
      const albums =
        albumsResult.status === 'fulfilled'
          ? (albumsResult.value.hotAlbums || [])
              .map(mapAlbumSummary)
              .filter(Boolean)
          : []
      if (!detail.id && !detail.name && hotSongs.length === 0) {
        throw new AppError(
          'NETEASE_ARTIST_NOT_FOUND',
          '网易云歌手不存在',
          404,
        )
      }
      return {
        platform: 'netease',
        artist: mapArtistSummary({
          ...detail,
          id: detail.id || id,
        }),
        hotSongs: hotSongs.slice(0, pageSize).map(mapTrack),
        albums,
      }
    },

    async listArtistAlbums({
      artistId,
      limit = 12,
      cookie,
    }) {
      if (!artistId) {
        throw new AppError(
          'ARTIST_ID_REQUIRED',
          '缺少网易云歌手 ID',
          400,
        )
      }
      const body = await callBody(
        'artistAlbums',
        {
          id: artistId,
          limit: Math.max(1, Math.min(Number(limit) || 12, 30)),
        },
        cookie,
      )
      return {
        platform: 'netease',
        artist: mapArtistSummary(body.artist || { id: artistId }),
        albums: (body.hotAlbums || [])
          .map(mapAlbumSummary)
          .filter(Boolean),
      }
    },

    async listPlaylists({ limit = 12, cookie }) {
      const body = await callBody(
        'playlists',
        { limit: Math.max(1, Math.min(Number(limit) || 12, 30)) },
        cookie,
      )
      return {
        platform: 'netease',
        playlists: (body.result || [])
          .map(mapPlaylistSummary)
          .filter(Boolean),
      }
    },

    async listNewAlbums({ limit = 12, cookie }) {
      const body = await callBody(
        'newAlbums',
        { limit: Math.max(1, Math.min(Number(limit) || 12, 30)) },
        cookie,
      )
      return {
        platform: 'netease',
        albums: (body.albums || [])
          .map(mapAlbumSummary)
          .filter(Boolean),
      }
    },

    async listCharts({ cookie }) {
      const body = await callBody('toplistDetail', {}, cookie)
      return {
        platform: 'netease',
        charts: (body.list || [])
          .map((item) => ({
            platform: 'netease',
            id: String(item.id || ''),
            name: String(item.name || '网易云榜单'),
            coverImgUrl: String(item.coverImgUrl || ''),
            updateFrequency: String(
              item.updateFrequency || '定期更新',
            ),
            description: String(item.description || ''),
            playCount: Number(item.playCount) || 0,
            trackCount: Number(item.trackCount) || 0,
            group: '网易云榜单',
            previewTracks: (item.tracks || []).map((track, index) => ({
              rank: index + 1,
              title: String(track.first || ''),
              artist: String(track.second || ''),
            })),
          }))
          .filter((item) => item.id),
      }
    },

    async getChart({ id, cookie, limit = 100 }) {
      const body = await callBody(
        'playlistDetail',
        { id },
        cookie,
      )
      const playlist = body.playlist || {}
      if (!playlist.id) {
        throw new AppError(
          'NETEASE_CHART_NOT_FOUND',
          '网易云榜单不存在',
          404,
        )
      }
      return {
        platform: 'netease',
        chart: {
          ...mapPlaylistSummary(playlist),
          updateFrequency: String(
            playlist.updateFrequency || '定期更新',
          ),
          tracks: (playlist.tracks || [])
            .slice(0, Math.max(1, Math.min(Number(limit) || 100, 100)))
            .map(mapTrack),
        },
      }
    },

    async getLyrics({ id, cookie }) {
      const [lrcResult, wordResult] = await Promise.allSettled([
        callBody('lyric', { id }, cookie),
        callBody('lyricNew', { id }, cookie),
      ])

      const lrcBody =
        lrcResult.status === 'fulfilled' ? lrcResult.value : {}
      const wordBody =
        wordResult.status === 'fulfilled' ? wordResult.value : {}

      return {
        platform: 'netease',
        trackId: String(id),
        lrc: String(lrcBody.lrc?.lyric || ''),
        translation: String(lrcBody.tlyric?.lyric || ''),
        wordLyric: String(
          wordBody.klyric?.lyric || wordBody.yrc?.lyric || '',
        ),
      }
    },

    async resolvePlayback({ id, quality = 'standard', cookie }) {
      const body = await callBody(
        'songUrl',
        {
          id,
          level: quality,
        },
        cookie,
      )
      const item = body.data?.[0]
      return {
        platform: 'netease',
        trackId: String(id),
        directUrl: String(item?.url || ''),
        proxyUrl: `/v1/media/netease/${encodeURIComponent(String(id))}`,
        quality: String(item?.level || quality),
        expiresAt: null,
        available: Boolean(item?.url),
        fee: item?.fee ?? null,
        freeTrial: Boolean(item?.freeTrialInfo),
      }
    },

    async getSession({ cookie }) {
      const body = await callBody('loginStatus', {}, cookie)
      return mapLoginSession(body)
    },

    async getQrKey({ cookie }) {
      const body = await callBody('loginQrKey', {}, cookie)
      return {
        platform: 'netease',
        key: String(body.data?.unikey || ''),
      }
    },

    async createQr({ key, cookie }) {
      const body = await callBody(
        'loginQrCreate',
        { key, qrimg: true, platform: 'web' },
        cookie,
      )
      return {
        platform: 'netease',
        key: String(key),
        qrUrl: String(body.data?.qrurl || ''),
        qrImage: String(body.data?.qrimg || ''),
      }
    },

    async checkQr({ key, cookie }) {
      const body = await callBody('loginQrCheck', { key }, cookie)
      return {
        ...mapLoginSession(body),
        code: Number(body.code || 0),
      }
    },

    async sendPhoneCode({ phone, countryCode = '86', cookie }) {
      const body = await callBody(
        'captchaSent',
        { phone, ctcode: countryCode },
        cookie,
      )
      return {
        platform: 'netease',
        sent: Number(body.code) === 200,
      }
    },

    async verifyPhoneCode({
      phone,
      captcha,
      countryCode = '86',
      cookie,
    }) {
      const body = await callBody(
        'captchaVerify',
        { phone, captcha, ctcode: countryCode },
        cookie,
      )
      return {
        platform: 'netease',
        verified: Number(body.code) === 200,
      }
    },

    async loginPhone({
      phone,
      captcha,
      countryCode = '86',
      cookie,
    }) {
      const body = await callBody(
        'loginCellphone',
        { phone, captcha, countrycode: countryCode },
        cookie,
      )
      return mapLoginSession(body)
    },

    async listFavorites({ uid, cookie }) {
      if (!uid) {
        throw new AppError('UID_REQUIRED', '获取网易云收藏需要 uid', 400)
      }
      const body = await callBody('likeList', { uid }, cookie)
      return {
        platform: 'netease',
        trackIds: (body.ids || []).map(String),
      }
    },

    async setFavorite({ uid, id, liked, cookie }) {
      const body = await callBody(
        'like',
        { id, like: liked ? 'true' : 'false', uid },
        cookie,
      )
      if (Number(body.code) !== 200) {
        throw new AppError(
          'FAVORITE_FAILED',
          body.message || body.msg || '收藏操作失败',
          502,
        )
      }
      return {
        platform: 'netease',
        trackId: String(id),
        liked: Boolean(liked),
      }
    },
  }
}

module.exports = {
  createNeteaseProvider,
  mapTrack,
}
