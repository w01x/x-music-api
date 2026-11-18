const request = require('./legacy/util/request')
const { AppError } = require('../../errors')

const modules = {
  search: require('./legacy/module/search'),
  songDetail: require('./legacy/module/song_detail'),
  lyric: require('./legacy/module/lyric'),
  lyricNew: require('./legacy/module/lyric_new'),
  songUrl: require('./legacy/module/song_url_v1'),
  loginQrKey: require('./legacy/module/login_qr_key'),
  loginQrCreate: require('./legacy/module/login_qr_create'),
  loginQrCheck: require('./legacy/module/login_qr_check'),
  loginStatus: require('./legacy/module/login_status'),
  loginCellphone: require('./legacy/module/login_cellphone'),
  captchaSent: require('./legacy/module/captcha_sent'),
  captchaVerify: require('./legacy/module/captcha_verify'),
  like: require('./legacy/module/like'),
  likeList: require('./legacy/module/likelist'),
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
    },

    async search({ keyword, limit = 30, offset = 0, cookie }) {
      const body = await callBody(
        'search',
        {
          keywords: keyword,
          type: 1,
          limit: Math.max(1, Math.min(Number(limit) || 30, 50)),
          offset: Math.max(0, Number(offset) || 0),
        },
        cookie,
      )
      const result = body.result || {}
      return {
        platform: 'netease',
        tracks: (result.songs || []).map(mapTrack),
        total: Number(result.songCount) || 0,
        offset: Math.max(0, Number(offset) || 0),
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
        proxyUrl: `/api/v1/media/netease/${encodeURIComponent(String(id))}`,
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
