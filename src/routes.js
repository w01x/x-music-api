// 定义 Minimo 对外提供的 HTTP API 路由。
const express = require('express')
const { AppError, toAppError } = require('./errors')
const { streamTrackAudio } = require('./audio-proxy')
const {
  clearSessionCookie,
  readSessionToken,
  setSessionCookie,
} = require('./accounts/session-cookie')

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

function readTrackIds(value) {
  const values = Array.isArray(value)
    ? value
    : String(value || '').split(',')
  const ids = [
    ...new Set(
      values
        .flatMap((item) => String(item || '').split(','))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
  if (ids.length === 0) {
    throw new AppError('MISSING_PARAMETER', 'ids 不能为空', 400)
  }
  if (ids.length > 100) {
    throw new AppError(
      'TOO_MANY_TRACK_IDS',
      '一次最多查询 100 首歌曲',
      400,
    )
  }
  return ids
}

function readCookie(req) {
  const value =
    req.get('x-music-cookie') ||
    req.body?.cookie ||
    req.query.cookie ||
    ''
  return String(value).trim() === 'server-managed' ? '' : value
}

function readClientId(req) {
  return (
    req.get('x-client-id') ||
    req.body?.clientId ||
    req.query.clientId ||
    'default'
  )
}

function readHistoryOwner(req) {
  return req.minimoUser?.id || readClientId(req)
}

async function resolvePlatformCookie(req, platform, accounts) {
  if (accounts && req.minimoUser) {
    const stored = accounts.getPlatformCookie(
      req.minimoUser.id,
      platform,
    )
    if (stored) return stored
  }
  return readCookie(req)
}

async function persistPlatformSession({
  req,
  platform,
  result,
  accounts,
  service,
}) {
  if (!req.minimoUser || !result?.cookie) return result
  const session = await service.getSession({
    platform,
    cookie: result.cookie,
  })
  const accountId = String(
    session.accountId ||
      result.accountId ||
      result.profile?.id ||
      '',
  )
  if (!session.loggedIn || !accountId) {
    return { ...result, cookie: null, managed: false }
  }
  await accounts.savePlatformAccount(req.minimoUser.id, {
    platform,
    platformUserId: accountId,
    nickname: String(
      session.profile?.nickname ||
        result.profile?.nickname ||
        '',
    ),
    avatarUrl: String(
      session.profile?.avatarUrl ||
        result.profile?.avatarUrl ||
        '',
    ),
    cookie: result.cookie,
    expiresAt: result.expiresAt || session.expiresAt || null,
    membership: session.membership || null,
  })
  return {
    ...result,
    profile: session.profile || result.profile || null,
    accountId,
    cookie: null,
    managed: true,
  }
}

function createRateLimiter() {
  const buckets = new Map()
  let lastSweepAt = 0

  function sweep(now) {
    if (now - lastSweepAt < 60_000) return
    lastSweepAt = now
    for (const [key, bucket] of buckets) {
      const cutoff = now - bucket.windowMs
      if (!bucket.times.some((time) => time > cutoff)) {
        buckets.delete(key)
      }
    }
  }

  return function enforce(key, limit, windowMs = 60_000) {
    const now = Date.now()
    sweep(now)
    const bucket = buckets.get(key)
    const values = (bucket?.times || []).filter(
      (time) => now - time < windowMs,
    )
    if (values.length >= limit) {
      throw new AppError('RATE_LIMITED', '请求过于频繁，请稍后再试', 429)
    }
    values.push(now)
    buckets.set(key, { times: values, windowMs })
  }
}

function createApiRouter({ service, history, accounts }) {
  const router = express.Router()
  const rateLimit = createRateLimiter()

  router.post(
    '/auth/anonymous',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:anonymous:${req.ip}`, 30)
      const existing = accounts?.resolveSession(readSessionToken(req))
      if (existing) {
        return res.json(existing)
      }
      const session = accounts.createAnonymousSession()
      setSessionCookie(req, res, session.token)
      res.status(201).json(session)
    }),
  )

  router.post(
    '/auth/register/code',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:register-code:${req.ip}`, 10, 10 * 60_000)
      res.json(await accounts.requestRegistrationCode(req.body?.email))
    }),
  )

  router.post(
    '/auth/register',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:register:${req.ip}`, 5, 10 * 60_000)
      const previousToken = readSessionToken(req)
      const current = accounts?.resolveSession(previousToken)
      const session = await accounts.registerEmail({
        email: req.body?.email,
        password: req.body?.password,
        code: req.body?.code,
        userId: current?.user?.id,
      })
      if (previousToken) accounts.revokeSession(previousToken)
      setSessionCookie(req, res, session.token)
      res.status(201).json(session)
    }),
  )

  router.post(
    '/auth/verify-email',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:verify-email:${req.ip}`, 10, 10 * 60_000)
      const session = await accounts.verifyEmail(req.body?.token)
      setSessionCookie(req, res, session.token)
      res.json(session)
    }),
  )

  router.post(
    '/auth/resend-verification',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:resend-verification:${req.ip}`, 5, 10 * 60_000)
      const session = accounts.resolveSession(readSessionToken(req))
      if (!session) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 会话',
          401,
        )
      }
      res.json(
        await accounts.resendEmailVerification(session.user.id),
      )
    }),
  )

  router.post(
    '/auth/email/code',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:email-code:${req.ip}`, 10, 10 * 60_000)
      res.json(await accounts.requestEmailLoginCode(req.body?.email))
    }),
  )

  router.post(
    '/auth/email/login',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:email-login:${req.ip}`, 20, 10 * 60_000)
      const previousToken = readSessionToken(req)
      const current = accounts.resolveSession(previousToken)
      const session = await accounts.loginWithEmailCode({
        email: req.body?.email,
        code: req.body?.code,
        userId:
          current?.user?.type === 'anonymous'
            ? current.user.id
            : undefined,
      })
      if (previousToken) accounts.revokeSession(previousToken)
      setSessionCookie(req, res, session.token)
      res.json(session)
    }),
  )

  router.post(
    '/auth/login',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:login:${req.ip}`, 10, 10 * 60_000)
      const previousToken = readSessionToken(req)
      const current = accounts.resolveSession(previousToken)
      const session = await accounts.loginEmail({
        email: req.body?.email,
        password: req.body?.password,
        userId:
          current?.user?.type === 'anonymous'
            ? current.user.id
            : undefined,
      })
      if (previousToken) accounts.revokeSession(previousToken)
      setSessionCookie(req, res, session.token)
      res.json(session)
    }),
  )

  router.post(
    '/auth/password/forgot',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:password-forgot:${req.ip}`, 5, 10 * 60_000)
      res.json(await accounts.requestPasswordReset(req.body?.email))
    }),
  )

  router.post(
    '/auth/password/reset',
    asyncRoute(async (req, res) => {
      rateLimit(`auth:password-reset:${req.ip}`, 10, 10 * 60_000)
      const session = await accounts.resetPassword(
        req.body?.token,
        req.body?.password,
      )
      setSessionCookie(req, res, session.token)
      res.json(session)
    }),
  )

  router.get(
    '/auth/session',
    asyncRoute(async (req, res) => {
      const session = accounts?.resolveSession(readSessionToken(req))
      if (!session) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      res.json(session)
    }),
  )

  router.patch(
    '/auth/profile',
    asyncRoute(async (req, res) => {
      const session = accounts.resolveSession(readSessionToken(req))
      if (!session) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 会话',
          401,
        )
      }
      rateLimit(`auth:profile:${session.user.id}`, 20)
      const user = accounts.updateDisplayName(
        session.user.id,
        req.body?.displayName,
      )
      res.json({ user })
    }),
  )

  router.delete(
    '/auth/session',
    asyncRoute(async (req, res) => {
      accounts?.revokeSession(readSessionToken(req))
      clearSessionCookie(req, res)
      res.json({ loggedOut: true })
    }),
  )

  router.use((req, _res, next) => {
    const session = accounts?.resolveSession(readSessionToken(req))
    req.minimoUser = session?.user || null
    req.minimoSession = session
    next()
  })

  router.post(
    '/accounts/qq/qr',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      rateLimit(`qq:qr:create:${req.minimoUser.id}`, 5)
      const result = await accounts.createQQQr(
        req.minimoUser.id,
        req.body?.type || 'qq',
      )
      res.status(201).json(result)
    }),
  )

  router.get(
    '/accounts/qq/qr/:loginId',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      rateLimit(`qq:qr:check:${req.minimoUser.id}`, 45)
      const result = await accounts.getQQQrStatus(
        req.params.loginId,
        req.minimoUser.id,
      )
      res.json(result)
    }),
  )

  router.delete(
    '/accounts/qq/qr/:loginId',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      const result = await accounts.cancelQQQr(
        req.params.loginId,
        req.minimoUser.id,
      )
      res.json(result)
    }),
  )

  router.get(
    '/accounts/qq/status',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      res.json(await accounts.getQQStatus(req.minimoUser.id))
    }),
  )

  router.delete(
    '/accounts/qq',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 匿名会话',
          401,
        )
      }
      res.json(accounts.unbindQQ(req.minimoUser.id))
    }),
  )

  router.get(
    '/providers',
    asyncRoute(async (_req, res) => {
      res.json({ platforms: service.listProviders() })
    }),
  )

  router.get(
    '/home/:platform',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getHome({
          platform: req.params.platform,
          limit: req.query.limit,
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/search/hot',
    asyncRoute(async (req, res) => {
      const platform = requireString(
        req.query.platform || 'netease',
        'platform',
      )
      res.json(
        await service.getHotSearches({
          platform,
          limit: req.query.limit || 20,
          cookie: await resolvePlatformCookie(
            req,
            platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/browse/charts',
    asyncRoute(async (req, res) => {
      const platform = requireString(req.query.platform, 'platform')
      res.json(
        await service.listCharts({
          platform,
          cookie: await resolvePlatformCookie(req, platform, accounts),
        }),
      )
    }),
  )

  router.get(
    '/browse/charts/:platform/:id',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getChart({
          platform: req.params.platform,
          id: requireString(req.params.id, 'id'),
          rankCid: String(req.query.rankCid || ''),
          period: String(req.query.period || ''),
          limit: req.query.limit,
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/browse/playlists',
    asyncRoute(async (req, res) => {
      const platform = requireString(req.query.platform, 'platform')
      res.json(
        await service.listPlaylists({
          platform,
          categoryId: req.query.categoryId || '0',
          page: req.query.page || 1,
          limit: req.query.limit || 36,
          cookie: await resolvePlatformCookie(req, platform, accounts),
        }),
      )
    }),
  )

  router.get(
    '/browse/playlist-categories',
    asyncRoute(async (req, res) => {
      const platform = requireString(req.query.platform, 'platform')
      res.json(
        await service.listPlaylistCategories({
          platform,
          cookie: await resolvePlatformCookie(req, platform, accounts),
        }),
      )
    }),
  )

  router.get(
    '/browse/playlists/:platform/:id',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getPlaylist({
          platform: req.params.platform,
          id: requireString(req.params.id, 'id'),
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/albums/:platform/:id',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getAlbum({
          platform: req.params.platform,
          id: requireString(req.params.id, 'id'),
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/albums/:platform/:id/comments',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getAlbumComments({
          platform: req.params.platform,
          id: requireString(req.params.id, 'id'),
          externalId: String(
            req.query.commentId || req.query.externalId || '',
          ),
          offset: req.query.offset || 0,
          limit: req.query.limit || 20,
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/artists/:platform/albums',
    asyncRoute(async (req, res) => {
      const platform = requireString(req.params.platform, 'platform')
      res.json(
        await service.listArtistAlbums({
          platform,
          artistId: String(req.query.artistId || ''),
          artistName: String(req.query.name || ''),
          limit: req.query.limit || 8,
          cookie: await resolvePlatformCookie(req, platform, accounts),
        }),
      )
    }),
  )

  router.get(
    '/artists/:platform/:id',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getArtist({
          platform: req.params.platform,
          id: requireString(req.params.id, 'id'),
          artistName: String(req.query.name || ''),
          limit: req.query.limit || 12,
          cookie: await resolvePlatformCookie(
            req,
            req.params.platform,
            accounts,
          ),
        }),
      )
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
        type: req.query.type || 'song',
        limit: req.query.limit,
        offset: req.query.offset,
        cookie: await resolvePlatformCookie(req, platform, accounts),
      })
      res.json(result)
    }),
  )

  const getTracksBatch = asyncRoute(async (req, res) => {
    const platform = requireString(req.params.platform, 'platform')
    res.json(
      await service.getTracks({
        platform,
        ids: readTrackIds(req.body?.ids ?? req.query.ids),
        cookie: await resolvePlatformCookie(
          req,
          platform,
          accounts,
        ),
      }),
    )
  })

  router.get('/tracks/:platform/batch', getTracksBatch)
  router.post('/tracks/:platform/batch', getTracksBatch)

  router.get(
    '/tracks/:platform/:id/comments',
    asyncRoute(async (req, res) => {
      const platform = requireString(req.params.platform, 'platform')
      res.json(
        await service.getTrackComments({
          platform,
          id: requireString(req.params.id, 'id'),
          offset: req.query.offset || 0,
          limit: req.query.limit || 20,
          cookie: await resolvePlatformCookie(
            req,
            platform,
            accounts,
          ),
        }),
      )
    }),
  )

  router.get(
    '/tracks/:platform/:id',
    asyncRoute(async (req, res) => {
      const track = await service.getTrack({
        platform: req.params.platform,
        id: requireString(req.params.id, 'id'),
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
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
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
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
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(playback)
    }),
  )

  router.get(
    '/media/:platform/:id',
    asyncRoute(async (req, res) => {
      const cookie = await resolvePlatformCookie(
        req,
        req.params.platform,
        accounts,
      )
      return streamTrackAudio(req, res, service, cookie)
    }),
  )

  router.get(
    '/session/:platform/status',
    asyncRoute(async (req, res) => {
      const session = await service.getSession({
        platform: req.params.platform,
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(session)
    }),
  )

  router.get(
    '/session/:platform/vip',
    asyncRoute(async (req, res) => {
      const session = await service.getVipInfo({
        platform: req.params.platform,
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(session)
    }),
  )

  router.post(
    '/session/:platform/qr/key',
    asyncRoute(async (req, res) => {
      if (req.params.platform === 'qq') {
        throw new AppError(
          'USE_ACCOUNT_QR_API',
          'QQ 登录已迁移到 /v1/accounts/qq/qr',
          410,
        )
      }
      const result = await service.getQrKey({
        platform: req.params.platform,
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
        type: req.body?.type,
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/qr/create',
    asyncRoute(async (req, res) => {
      if (req.params.platform === 'qq') {
        throw new AppError(
          'USE_ACCOUNT_QR_API',
          'QQ 登录已迁移到 /v1/accounts/qq/qr',
          410,
        )
      }
      const result = await service.createQr({
        platform: req.params.platform,
        key: requireString(req.body.key, 'key'),
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(result)
    }),
  )

  router.get(
    '/session/:platform/qr/check',
    asyncRoute(async (req, res) => {
      if (req.params.platform === 'qq') {
        throw new AppError(
          'USE_ACCOUNT_QR_API',
          'QQ 登录已迁移到 /v1/accounts/qq/qr',
          410,
        )
      }
      const raw = await service.checkQr({
        platform: req.params.platform,
        key: requireString(req.query.key, 'key'),
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      const result = await persistPlatformSession({
        req,
        platform: req.params.platform,
        result: raw,
        accounts,
        service,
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
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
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
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/phone/login',
    asyncRoute(async (req, res) => {
      const raw = await service.loginPhone({
        platform: req.params.platform,
        phone: requireString(req.body.phone, 'phone'),
        captcha: requireString(req.body.captcha, 'captcha'),
        countryCode: req.body.countryCode,
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      const result = await persistPlatformSession({
        req,
        platform: req.params.platform,
        result: raw,
        accounts,
        service,
      })
      res.json(result)
    }),
  )

  router.post(
    '/session/:platform/bind',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 会话',
          401,
        )
      }
      const platform = requireString(req.params.platform, 'platform')
      const cookie = requireString(req.body?.cookie, 'cookie')
      const session = await service.getSession({ platform, cookie })
      const accountId = String(
        session.accountId || session.profile?.id || '',
      )
      if (!session.loggedIn || !accountId) {
        throw new AppError(
          'PLATFORM_SESSION_INVALID',
          '平台登录凭证无效',
          401,
        )
      }
      await accounts.savePlatformAccount(req.minimoUser.id, {
        platform,
        platformUserId: accountId,
        nickname: String(session.profile?.nickname || ''),
        avatarUrl: String(session.profile?.avatarUrl || ''),
        cookie,
        expiresAt: session.expiresAt || null,
        membership: session.membership || null,
      })
      res.json({
        ...session,
        cookie: null,
        managed: true,
      })
    }),
  )

  router.delete(
    '/accounts/:platform',
    asyncRoute(async (req, res) => {
      if (!req.minimoUser) {
        throw new AppError(
          'MINIMO_SESSION_REQUIRED',
          '需要 Minimo 会话',
          401,
        )
      }
      const platform = requireString(req.params.platform, 'platform')
      res.json(
        accounts.unbindPlatform(req.minimoUser.id, platform),
      )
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
        cookie: await resolvePlatformCookie(
          req,
          req.query.platform || 'netease',
          accounts,
        ),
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
        cookie: await resolvePlatformCookie(
          req,
          req.params.platform,
          accounts,
        ),
      })
      res.json(result)
    }),
  )

  router.get(
    '/history',
    asyncRoute(async (req, res) => {
      if (req.minimoUser?.type !== 'registered') {
        return res.json({
          localOnly: true,
          items: [],
        })
      }
      const items = accounts.listUserHistory(
        req.minimoUser.id,
        req.query.limit,
      )
      res.json({
        localOnly: false,
        items,
      })
    }),
  )

  router.post(
    '/history',
    asyncRoute(async (req, res) => {
      if (req.minimoUser?.type !== 'registered') {
        throw new AppError(
          'LOCAL_HISTORY_ONLY',
          '匿名用户的最近播放保存在本地',
          409,
        )
      }
      const item = accounts.recordUserHistory(
        req.minimoUser.id,
        req.body.track,
      )
      res.status(201).json({ item })
    }),
  )

  router.post(
    '/history/merge',
    asyncRoute(async (req, res) => {
      if (req.minimoUser?.type !== 'registered') {
        throw new AppError(
          'REGISTERED_ACCOUNT_REQUIRED',
          '需要登录 Minimo 邮箱账户',
          401,
        )
      }
      const items = accounts.mergeUserHistory(
        req.minimoUser.id,
        req.body?.tracks,
      )
      res.json({ items })
    }),
  )

  router.delete(
    '/history',
    asyncRoute(async (req, res) => {
      if (req.minimoUser?.type !== 'registered') {
        throw new AppError(
          'REGISTERED_ACCOUNT_REQUIRED',
          '需要登录 Minimo 邮箱账户',
          401,
        )
      }
      res.json(accounts.clearUserHistory(req.minimoUser.id))
    }),
  )

  router.delete(
    '/history/:platform/:trackId',
    asyncRoute(async (req, res) => {
      if (req.minimoUser?.type !== 'registered') {
        throw new AppError(
          'REGISTERED_ACCOUNT_REQUIRED',
          '需要登录 Minimo 邮箱账户',
          401,
        )
      }
      res.json(
        accounts.deleteUserHistoryItem(
          req.minimoUser.id,
          req.params.platform,
          req.params.trackId,
        ),
      )
    }),
  )

  router.get(
    '/playlists',
    asyncRoute(async (req, res) => {
      const playlists = accounts.listUserPlaylists(
        req.minimoUser?.id,
      )
      res.json({ playlists })
    }),
  )

  router.post(
    '/playlists',
    asyncRoute(async (req, res) => {
      const userId = req.minimoUser?.id
      rateLimit(`playlists:write:${userId || req.ip}`, 60)
      const playlist = accounts.createUserPlaylist(userId, {
        name: req.body?.name,
        description: req.body?.description,
      })
      res.status(201).json({ playlist })
    }),
  )

  router.get(
    '/playlists/:id',
    asyncRoute(async (req, res) => {
      res.json(
        accounts.getUserPlaylist(
          req.minimoUser?.id,
          req.params.id,
        ),
      )
    }),
  )

  router.patch(
    '/playlists/:id',
    asyncRoute(async (req, res) => {
      const userId = req.minimoUser?.id
      rateLimit(`playlists:write:${userId || req.ip}`, 60)
      const playlist = accounts.updateUserPlaylist(
        userId,
        req.params.id,
        {
          name: req.body?.name,
          description: req.body?.description,
        },
      )
      res.json({ playlist })
    }),
  )

  router.delete(
    '/playlists/:id',
    asyncRoute(async (req, res) => {
      const userId = req.minimoUser?.id
      rateLimit(`playlists:write:${userId || req.ip}`, 60)
      res.json(
        accounts.deleteUserPlaylist(userId, req.params.id),
      )
    }),
  )

  router.post(
    '/playlists/:id/tracks',
    asyncRoute(async (req, res) => {
      const userId = req.minimoUser?.id
      rateLimit(`playlists:write:${userId || req.ip}`, 60)
      res.json(
        accounts.addTrackToUserPlaylist(
          userId,
          req.params.id,
          req.body?.track,
        ),
      )
    }),
  )

  router.delete(
    '/playlists/:id/tracks',
    asyncRoute(async (req, res) => {
      const userId = req.minimoUser?.id
      rateLimit(`playlists:write:${userId || req.ip}`, 60)
      res.json(
        accounts.removeTrackFromUserPlaylist(
          userId,
          req.params.id,
          req.body?.platform || req.query.platform,
          req.body?.trackId || req.query.trackId,
        ),
      )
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
