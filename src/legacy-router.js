const fs = require('fs')
const path = require('path')
const express = require('express')
const neteaseRequest = require('./providers/netease/client/request')

const MODULE_DIR = path.join(__dirname, 'legacy', 'netease', 'module')
const SPECIAL_ROUTES = {
  'daily_signin.js': '/daily_signin',
  'fm_trash.js': '/fm_trash',
  'personal_fm.js': '/personal_fm',
}

function routeFromFile(file) {
  return (
    SPECIAL_ROUTES[file] ||
    `/${file.replace(/\.js$/i, '').replace(/_/g, '/')}`
  )
}

function loadLegacyModules() {
  const routes = new Map()
  const skipped = []

  for (const file of fs.readdirSync(MODULE_DIR)) {
    if (!file.endsWith('.js')) continue
    try {
      routes.set(routeFromFile(file), require(path.join(MODULE_DIR, file)))
    } catch (error) {
      skipped.push({ file, message: error.message })
    }
  }

  return { routes, skipped }
}

function readCookie(req) {
  return (
    req.get('x-music-cookie') ||
    req.body?.cookie ||
    req.query?.cookie ||
    ''
  )
}

function createLegacyRouter({ service } = {}) {
  const router = express.Router()
  const { routes, skipped } = loadLegacyModules()

  router.get('/_capabilities', (_req, res) => {
    res.json({
      routes: [...routes.keys()].sort(),
      skipped,
    })
  })

  router.use(async (req, res, next) => {
    if (
      service &&
      ['/song/url', '/song/url/v1'].includes(req.path) &&
      req.query.id
    ) {
      try {
        const playback = await service.resolvePlayback({
          platform: 'netease',
          id: String(req.query.id),
          quality: req.query.level || req.query.br || 'standard',
          cookie: readCookie(req),
        })
        const mediaUrl = playback.proxyUrl
          ? playback.proxyUrl.startsWith('/api/')
            ? playback.proxyUrl
            : `/api${playback.proxyUrl}`
          : playback.directUrl || ''
        return res.json({
          code: 200,
          data: [
            {
              id: Number(req.query.id),
              url: mediaUrl,
              br: 0,
              size: 0,
              fee: playback.fee,
              level: playback.quality,
              freeTrialInfo: playback.freeTrial ? {} : null,
            },
          ],
        })
      } catch (error) {
        return next(error)
      }
    }

    const module = routes.get(req.path)
    if (!module) return next()

    const query = {
      ...req.query,
      ...(req.body && typeof req.body === 'object' ? req.body : {}),
      cookie: readCookie(req),
      files: req.files,
    }

    try {
      const response = await module(query, (uri, data, options = {}) =>
        neteaseRequest(uri, data, {
          ...options,
          ip: req.ip,
        }),
      )

      if (response.cookie?.length) {
        res.append('Set-Cookie', response.cookie)
      }

      const status =
        Number(response.status) >= 100 && Number(response.status) < 600
          ? Number(response.status)
          : 200
      res.status(status).json(response.body ?? response)
    } catch (error) {
      const status =
        Number(error?.status) >= 100 && Number(error?.status) < 600
          ? Number(error.status)
          : 502
      res.status(status).json(
        error?.body || {
          code: status,
          msg: error?.message || '网易云兼容接口请求失败',
        },
      )
    }
  })

  return {
    router,
    routeCount: routes.size,
    skipped,
  }
}

module.exports = {
  createLegacyRouter,
}
