// 创建并配置 Express 应用，完成中间件与服务实例的组装。
const express = require('express')
const { MetadataCache } = require('./metadata-cache')
const { HistoryService } = require('./history-service')
const { MusicService } = require('./music-service')
const { createProviderRegistry } = require('./providers/registry')
const { createApiRouter } = require('./routes')

function createApp(options = {}) {
  const app = express()
  const registry = createProviderRegistry()
  const service = new MusicService({
    registry,
    cache: new MetadataCache(),
  })
  const history = new HistoryService({
    filePath: options.historyFile || process.env.HISTORY_FILE,
  })

  app.disable('x-powered-by')
  app.set('trust proxy', true)

  app.use((req, res, next) => {
    const allowedOrigin = process.env.CORS_ALLOW_ORIGIN || '*'
    res.set('Access-Control-Allow-Origin', allowedOrigin)
    res.set(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Music-Cookie, X-Client-Id',
    )
    res.set('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
    if (req.method === 'OPTIONS') {
      return res.status(204).end()
    }
    next()
  })

  app.use(express.json({ limit: '1mb' }))
  app.use(express.urlencoded({ extended: false, limit: '1mb' }))

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'minimo-api' })
  })
  app.use('/v1', createApiRouter({ service, history }))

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
    },
  }
}

module.exports = {
  createApp,
}
