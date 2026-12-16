const crypto = require('node:crypto')
const { AppError } = require('../../errors')
const { readErrorMessage } = require('../shared/upstream-client')

if (!process.env.platform) {
  process.env.platform = 'lite'
}

const {
  calculateMid,
  createRequest,
  generateWebGLHash,
  randomString,
} = require('./native/util')

const MODULES = {
  '/search': require('./native/module/search'),
  '/search/hot': require('./native/module/search_hot'),
  '/privilege/lite': require('./native/module/privilege_lite'),
  '/search/lyric': require('./native/module/search_lyric'),
  '/lyric': require('./native/module/lyric'),
  '/song/url': require('./native/module/song_url'),
  '/song/url/new': require('./native/module/song_url_new'),
  '/song/url/auth': require('./native/module/song_url_auth'),
  '/song/auth': require('./native/module/song_auth'),
  '/register/dev': require('./native/module/register_dev'),
  '/user/verify': require('./native/module/user_verify'),
  '/login/qr/key': require('./native/module/login_qr_key'),
  '/login/qr/check': require('./native/module/login_qr_check'),
  '/login/cellphone': require('./native/module/login_cellphone'),
  '/captcha/sent': require('./native/module/captcha_sent'),
  '/rank/list': require('./native/module/rank_list'),
  '/rank/info': require('./native/module/rank_info'),
  '/rank/audio': require('./native/module/rank_audio'),
  '/playlist/tags': require('./native/module/playlist_tags'),
  '/top/playlist': require('./native/module/top_playlist'),
  '/playlist/detail': require('./native/module/playlist_detail'),
  '/playlist/track/all': require('./native/module/playlist_track_all'),
  '/artist/albums': require('./native/module/artist_albums'),
  '/artist/detail': require('./native/module/artist_detail'),
  '/artist/audios': require('./native/module/artist_audios_new'),
  '/album/detail': require('./native/module/album_detail'),
  '/album/songs': require('./native/module/album_songs'),
  '/comment/album': require('./native/module/comment_album'),
  '/user/info': require('./native/module/user_info'),
  '/user/vip/detail': require('./native/module/user_vip_detail'),
}

const AUTH_SENSITIVE_PATHS = new Set([
  '/user/verify',
  '/song/auth',
  '/song/url/auth',
])

const guid =
  process.env.KUGOU_API_GUID || crypto.randomUUID()
const deviceCookies = {
  KUGOU_API_PLATFORM: process.env.platform || 'lite',
  KUGOU_API_MID: calculateMid(guid),
  KUGOU_API_GUID: guid,
  KUGOU_API_DEV:
    process.env.KUGOU_API_DEV ||
    randomString(10).toUpperCase(),
  KUGOU_API_MAC:
    process.env.KUGOU_API_MAC ||
    '02:00:00:00:00:00',
  KUGOU_API_WEBGL:
    process.env.KUGOU_API_WEBGL ||
    generateWebGLHash(),
}

function isValidCookieValue(value) {
  const text = String(value ?? '').trim()
  return Boolean(
    text &&
      text.toLowerCase() !== 'undefined' &&
      text.toLowerCase() !== 'null',
  )
}

function parseCookie(cookie) {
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

function buildCookie(path, cookie) {
  const userCookies = parseCookie(cookie)
  return AUTH_SENSITIVE_PATHS.has(path)
    ? userCookies
    : { ...deviceCookies, ...userCookies }
}

function asAppError(error, platform = 'kugou') {
  if (error instanceof AppError) return error
  const status = Number(error?.status || error?.response?.status)
  const body = error?.body || error?.response?.data || error || {}
  const code = Number(
    body?.error_code ??
      body?.errcode ??
      body?.code,
  )
  const message =
    readErrorMessage(body) ||
    error?.message ||
    '酷狗上游请求失败'
  if (code === 20028) {
    return new AppError(
      `${platform.toUpperCase()}_AUTH_REQUIRED`,
      message,
      401,
    )
  }
  if (code === 20010) {
    return new AppError(
      `${platform.toUpperCase()}_UPSTREAM_BUSINESS_ERROR`,
      message,
      400,
    )
  }
  return new AppError(
    status >= 400 && status < 500
      ? `${platform.toUpperCase()}_UPSTREAM_HTTP_${status}`
      : `${platform.toUpperCase()}_UPSTREAM_UNAVAILABLE`,
    message,
    status >= 400 && status < 500 ? 502 : 503,
  )
}

function createNativeKugouClient({
  requestFactory = createRequest,
} = {}) {
  return {
    enabled: true,
    mode: 'native',

    async request(path, { params = {}, cookie = '' } = {}) {
      const normalizedPath = `/${String(path || '').replace(/^\/+/, '')}`
      const module = MODULES[normalizedPath]
      if (!module) {
        throw new AppError(
          'KUGOU_NATIVE_ROUTE_NOT_FOUND',
          `酷狗内部路由尚未接入: ${normalizedPath}`,
          501,
        )
      }

      try {
        const response = await module(
          {
            ...params,
            cookie: buildCookie(normalizedPath, cookie),
          },
          (config) => requestFactory(config),
        )
        const body = response?.body ?? response
        const status = Number(response?.status) || 200
        // Kugou APIs do not share one business-code field. Some endpoints
        // return error_code=0 on success, while the lyrics service returns
        // errcode=200 on success. Only treat explicit error_code values and
        // non-success legacy errcode values as failures.
        const explicitErrorCode = Number(body?.error_code)
        const legacyErrorCode = Number(body?.errcode)
        const legacyErrcodeFailed =
          Number.isFinite(legacyErrorCode) &&
          legacyErrorCode !== 0 &&
          legacyErrorCode !== 200
        if (
          status >= 400 ||
          Number(body?.status) === 0 ||
          (Number.isFinite(explicitErrorCode) &&
            explicitErrorCode !== 0) ||
          legacyErrcodeFailed
        ) {
          throw asAppError({ ...response, status, body })
        }

        return {
          data: body,
          status,
          headers: {
            ...(response?.headers || {}),
            ...(Array.isArray(response?.cookie) &&
            response.cookie.length > 0
              ? { 'set-cookie': response.cookie }
              : {}),
          },
        }
      } catch (error) {
        throw asAppError(error)
      }
    },

    async get(path, options) {
      const response = await this.request(path, options)
      return response.data
    },
  }
}

module.exports = {
  createNativeKugouClient,
}
