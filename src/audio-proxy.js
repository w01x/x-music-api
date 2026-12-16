// 将已解析的音频地址以支持 Range 的流式方式转发给客户端。
const axios = require('axios')
const { pipeline } = require('stream')
const http = require('http')
const https = require('https')
const { AppError } = require('./errors')

const httpAgent = new http.Agent({ keepAlive: true })
const httpsAgent = new https.Agent({ keepAlive: true })
const PLATFORM_REFERERS = {
  netease: 'https://music.163.com/',
  qq: 'https://y.qq.com/',
  kugou: 'https://www.kugou.com/',
}

async function streamTrackAudio(req, res, service, cookie = '') {
  const { platform, id } = req.params
  const playback = await service.resolvePlayback({
    platform,
    id,
    quality: req.query.quality,
    cookie,
  })

  if (!playback.directUrl) {
    throw new AppError(
      'PLAYBACK_UNAVAILABLE',
      '当前歌曲没有可用播放地址',
      404,
    )
  }

  const target = new URL(playback.directUrl)
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new AppError('INVALID_PLAYBACK_URL', '播放地址协议不受支持', 502)
  }

  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    Referer: PLATFORM_REFERERS[platform] || 'about:blank',
  }
  if (req.headers.range) {
    headers.Range = req.headers.range
  }

  let upstream
  try {
    upstream = await axios({
      method: 'GET',
      url: playback.directUrl,
      headers,
      responseType: 'stream',
      timeout: 30_000,
      decompress: false,
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400,
      httpAgent,
      httpsAgent,
    })
  } catch (error) {
    const status = Number(error?.response?.status)
    if ([401, 403, 410].includes(status)) {
      throw new AppError(
        'PLAYBACK_URL_EXPIRED',
        '播放链接已失效或当前账号无权访问',
        502,
      )
    }
    throw new AppError(
      'AUDIO_UPSTREAM_FAILED',
      '音频上游请求失败',
      502,
    )
  }

  if (upstream.headers['content-type']) {
    res.set('Content-Type', upstream.headers['content-type'])
  }
  if (upstream.headers['content-length']) {
    res.set('Content-Length', upstream.headers['content-length'])
  }
  if (upstream.headers['content-range']) {
    res.set('Content-Range', upstream.headers['content-range'])
  }
  res.set('Accept-Ranges', upstream.headers['accept-ranges'] || 'bytes')
  res.set('Cache-Control', 'no-store')
  res.set('X-Accel-Buffering', 'no')
  res.status(upstream.status)

  const destroyUpstream = () => {
    if (!res.writableEnded) {
      upstream.data.destroy()
    }
  }
  res.once('close', destroyUpstream)

  pipeline(upstream.data, res, (error) => {
    res.off('close', destroyUpstream)
    if (error && !res.headersSent) {
      res.status(502).json({
        error: {
          code: 'AUDIO_PROXY_FAILED',
          message: error.message,
          platform,
        },
      })
    }
  })
}

module.exports = {
  streamTrackAudio,
}
