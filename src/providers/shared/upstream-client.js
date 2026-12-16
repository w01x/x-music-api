const axios = require('axios')
const { AppError } = require('../../errors')

function normalizeBaseUrl(value) {
  const text = String(value || '').trim()
  if (!text) return ''

  let parsed
  try {
    parsed = new URL(text)
  } catch {
    throw new AppError(
      'INVALID_UPSTREAM_URL',
      '上游音乐 API 地址格式不正确',
      500,
    )
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new AppError(
      'INVALID_UPSTREAM_URL',
      '上游音乐 API 只支持 HTTP 或 HTTPS',
      500,
    )
  }

  return parsed.toString().replace(/\/+$/, '')
}

function readErrorMessage(data) {
  if (typeof data === 'string') return data.trim()
  if (!data || typeof data !== 'object') return ''

  const candidates = [
    data.msg,
    data.message,
    data.error_msg,
    data.errorMessage,
    typeof data.error === 'string' ? data.error : '',
    data.error?.message,
    data.error?.msg,
    typeof data.data === 'string' ? data.data : '',
    data.data?.msg,
    data.data?.message,
    data.data?.error_msg,
  ]
  const message = candidates.find(
    (value) => typeof value === 'string' && value.trim(),
  )
  return message ? message.trim() : ''
}

function createUpstreamClient({
  platform,
  baseUrl,
  timeoutMs = 15_000,
  referer = '',
}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl)

  return {
    enabled: Boolean(normalizedBaseUrl),

    async request(path, { params = {}, cookie = '' } = {}) {
      if (!normalizedBaseUrl) {
        throw new AppError(
          'UPSTREAM_NOT_CONFIGURED',
          `${platform} 上游 API 尚未配置`,
          503,
        )
      }

      const headers = {
        Accept: 'application/json, text/plain, */*',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      }
      if (cookie) headers.Cookie = cookie
      if (referer) headers.Referer = referer

      const url = `${normalizedBaseUrl}/${String(path || '').replace(/^\/+/, '')}`

      try {
        const response = await axios.get(url, {
          params,
          headers,
          timeout: Math.max(1_000, Number(timeoutMs) || 15_000),
          maxRedirects: 3,
          validateStatus: () => true,
        })

        if (response.status >= 400) {
          const businessValidationError =
            Number(response.data?.error_code) === 20010
          const authenticationRequired =
            Number(
              response.data?.error_code ??
                response.data?.errcode,
            ) === 20028
          throw new AppError(
            authenticationRequired
              ? `${platform.toUpperCase()}_AUTH_REQUIRED`
              : businessValidationError
              ? `${platform.toUpperCase()}_UPSTREAM_BUSINESS_ERROR`
              : `${platform.toUpperCase()}_UPSTREAM_HTTP_${response.status}`,
            readErrorMessage(response.data) ||
              `${platform} 上游服务返回 HTTP ${response.status}`,
            authenticationRequired
              ? 401
              : businessValidationError
                ? 400
                : 502,
          )
        }

        return {
          data: response.data,
          status: response.status,
          headers: response.headers,
        }
      } catch (error) {
        if (error instanceof AppError) throw error
        const status = Number(error?.response?.status)
        throw new AppError(
          `${platform.toUpperCase()}_UPSTREAM_UNAVAILABLE`,
          readErrorMessage(error?.response?.data) ||
            error?.message ||
            `${platform} 上游服务不可用`,
          status >= 400 && status < 500 ? 502 : 503,
        )
      }
    },

    async get(path, options) {
      const response = await this.request(path, options)
      return response.data
    },
  }
}

module.exports = {
  createUpstreamClient,
  normalizeBaseUrl,
  readErrorMessage,
}
