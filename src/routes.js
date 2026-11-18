// 定义 Minimo 对外提供的 HTTP API 路由。
const express = require('express')
const { AppError, toAppError } = require('./errors')
const { streamTrackAudio } = require('./audio-proxy')

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next)
  }
}

function requireString(value, name) {
  const text = String(value || '').trim()
  if (!text) {
    throw new AppError('MISSING_PARAMETER', `${name} 不能为空`, 400)
  }
  return text
}

function readCookie(req) {
  return req.get('x-music-cookie') || req.body?.cookie || req.query.cookie || ''
}

function readClientId(req) {
  return (
    req.get('x-client-id') ||
    req.body?.clientId ||
    req.query.clientId ||
    'default'
  )
}

function createApiRouter({ service, history }) {
  const router = express.Router()

  router.get(
    '/providers',
    asyncRoute(async (_req, res) => {
      res.json({ platforms: service.listProviders() })
    }),
  )

  router.get(
    '/search',
    asyncRoute(async (req, res) => {
      const platform = requireString(
        req.query.platform || 'netease',
        'platform',
      )
      const result = await service.search({
        platform,
        keyword: requireString(req.query.q || req.query.keywords, 'q'),
        limit: req.query.limit,
        offset: req.query.offset,
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.get(
    '/tracks/:platform/:id',
    asyncRoute(async (req, res) => {
      const track = await service.getTrack({
        platform: req.params.platform,
        id: requireString(req.params.id, 'id'),
        cookie: readCookie(req),
      })
      res.json({ platform: track.platform, track })
    }),
  )

  router.get(
    '/tracks/:platform/:id/lyrics',
    asyncRoute(async (req, res) => {
      const lyrics = await service.getLyrics({
        platform: req.params.platform,
        id: requireString(req.params.id, 'id'),
        cookie: readCookie(req),
      })
      res.json(lyrics)
    }),
  )

  router.get(
    '/tracks/:platform/:id/playback',
    asyncRoute(async (req, res) => {
      const playback = await service.resolvePlayback({
        platform: req.params.platform,
        id: requireString(req.params.id, 'id'),
        quality: req.query.quality,
        cookie: readCookie(req),
      })
      res.json(playback)
    }),
  )

  router.get(
    '/media/:platform/:id',
    asyncRoute((req, res) => streamTrackAudio(req, res, service)),
  )

  router.get(
    '/session/:platform/status',
    asyncRoute(async (req, res) => {
      const session = await service.getSession({
        platform: req.params.platform,
        cookie: readCookie(req),
      })
      res.json(session)
    }),
  )

  router.post(
    '/session/:platform/qr/key',
    asyncRoute(async (req, res) => {
      const result = await service.getQrKey({
        platform: req.params.platform,
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/qr/create',
    asyncRoute(async (req, res) => {
      const result = await service.createQr({
        platform: req.params.platform,
        key: requireString(req.body.key, 'key'),
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.get(
    '/session/:platform/qr/check',
    asyncRoute(async (req, res) => {
      const result = await service.checkQr({
        platform: req.params.platform,
        key: requireString(req.query.key, 'key'),
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/phone/code',
    asyncRoute(async (req, res) => {
      const result = await service.sendPhoneCode({
        platform: req.params.platform,
        phone: requireString(req.body.phone, 'phone'),
        countryCode: req.body.countryCode,
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/phone/verify',
    asyncRoute(async (req, res) => {
      const result = await service.verifyPhoneCode({
        platform: req.params.platform,
        phone: requireString(req.body.phone, 'phone'),
        captcha: requireString(req.body.captcha, 'captcha'),
        countryCode: req.body.countryCode,
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/phone/login',
    asyncRoute(async (req, res) => {
      const result = await service.loginPhone({
        platform: req.params.platform,
        phone: requireString(req.body.phone, 'phone'),
        captcha: requireString(req.body.captcha, 'captcha'),
        countryCode: req.body.countryCode,
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.get(
    '/favorites',
    asyncRoute(async (req, res) => {
      const result = await service.listFavorites({
        platform: requireString(
          req.query.platform || 'netease',
          'platform',
        ),
        uid: requireString(req.query.uid, 'uid'),
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.post(
    '/favorites/:platform/:id',
    asyncRoute(async (req, res) => {
      const result = await service.setFavorite({
        platform: req.params.platform,
        uid: requireString(req.body.uid, 'uid'),
        id: requireString(req.params.id, 'id'),
        liked: Boolean(req.body.liked),
        cookie: readCookie(req),
      })
      res.json(result)
    }),
  )

  router.get(
    '/history',
    asyncRoute(async (req, res) => {
      const clientId = readClientId(req)
      const items = await history.list(clientId, req.query.limit)
      res.json({ clientId, items })
    }),
  )

  router.post(
    '/history',
    asyncRoute(async (req, res) => {
      const item = await history.record(readClientId(req), req.body.track)
      res.status(201).json({ item })
    }),
  )

  router.delete(
    '/history',
    asyncRoute(async (req, res) => {
      const clientId = readClientId(req)
      await history.clear(clientId)
      res.json({ clientId, cleared: true })
    }),
  )

  router.use((error, _req, res, _next) => {
    const appError = toAppError(error)
    res.status(appError.status).json({
      error: {
        code: appError.code,
        message: appError.message,
        details: appError.details,
      },
    })
  })

  return router
}

module.exports = {
  createApiRouter,
}
