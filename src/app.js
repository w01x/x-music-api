// 创建并配置 Express 应用，完成中间件与服务实例的组装。
const express = require('express')
const fileUpload = require('express-fileupload')
const os = require('os')
const { MetadataCache } = require('./metadata-cache')
const { HistoryService } = require('./history-service')
const { MusicService } = require('./music-service')
const { createProviderRegistry } = require('./providers/registry')
const { createApiRouter } = require('./routes')
const { createLegacyRouter } = require('./legacy-router')
const { AccountService } = require('./accounts/account-service')
const { createEmailSender } = require('./services/email-sender')

function allowedCorsOrigin(configuredOrigin, requestOrigin) {
  const origins = String(configuredOrigin || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  if (origins.length === 0) return null
  if (origins.includes('*')) {
    return process.env.NODE_ENV === 'production'
      ? null
      : requestOrigin || '*'
  }
  return requestOrigin && origins.includes(requestOrigin)
    ? requestOrigin
    : null
}

function parseTrustProxy(value) {
  const configured = String(value || 'loopback').trim()
  if (configured === 'true') return true
  if (configured === 'false') return false
  if (/^\d+$/.test(configured)) return Number(configured)
  return configured || 'loopback'
}

function createApp(options = {}) {
  const app = express()
  const registry = createProviderRegistry(options.providers)
  const service = new MusicService({
    registry,
    cache: new MetadataCache(),
  })
  const history = new HistoryService({
    filePath: options.historyFile || process.env.HISTORY_FILE,
  })
  const accounts = new AccountService({
    service,
    databaseFile: options.databaseFile,
    credentialVault: options.credentialVault,
    emailSender: options.emailSender || createEmailSender(),
  })

  app.disable('x-powered-by')
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))

  app.use((req, res, next) => {
    const configuredOrigin = process.env.CORS_ALLOW_ORIGIN || '*'
    const requestOrigin = req.get('origin')
    const allowedOrigin = allowedCorsOrigin(configuredOrigin, requestOrigin)
    if (allowedOrigin) {
      res.set('Access-Control-Allow-Origin', allowedOrigin)
    }
    res.set('Access-Control-Allow-Credentials', 'true')
    res.set(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Length, Content-Range',
    )
    res.set('Vary', 'Origin')
    res.set(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Music-Cookie, X-Client-Id',
    )
    res.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
    if (req.method === 'OPTIONS') {
      return res.status(204).end()
    }
    next()
  })

  app.use(
    fileUpload({
      limits: { fileSize: 20 * 1024 * 1024 },
      useTempFiles: true,
      tempFileDir: os.tmpdir(),
      abortOnLimit: true,
      parseNested: true,
    }),
  )
  app.use(express.json({ limit: '1mb' }))
  app.use(express.urlencoded({ extended: false, limit: '1mb' }))

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'minimo-api' })
  })
  const legacy = createLegacyRouter({ service })
  if (legacy.skipped.length > 0) {
    console.warn(
      `Netease legacy modules skipped: ${legacy.skipped
        .map((item) => item.file)
        .join(', ')}`,
    )
  }
  app.use('/v1/legacy', legacy.router)
  app.use('/v1', createApiRouter({ service, history, accounts }))

  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `接口不存在: ${req.method} ${req.originalUrl}`,
      },
    })
  })

  return {
    app,
    services: {
      registry,
      service,
      history,
      accounts,
    },
  }
}

module.exports = {
  allowedCorsOrigin,
  createApp,
}
