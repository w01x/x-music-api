// 将已解析的音频地址以支持 Range 的流式方式转发给客户端。
const axios = require('axios')
const { pipeline } = require('stream')
const http = require('http')
const https = require('https')
const { AppError } = require('./errors')

const httpAgent = new http.Agent({ keepAlive: true })
const httpsAgent = new https.Agent({ keepAlive: true })

async function streamTrackAudio(req, res, service) {
  const { platform, id } = req.params
  const cookie = req.get('x-music-cookie') || req.query.cookie || ''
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
    Referer: 'https://music.163.com/',
  }
  if (req.headers.range) {
    headers.Range = req.headers.range
  }

  const upstream = await axios({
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
