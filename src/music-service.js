// 按 platform 调度 Provider，并提供统一的音乐业务入口。
const { AppError } = require('./errors')

class MusicService {
  constructor({ registry, cache }) {
    this.registry = registry
    this.cache = cache
  }

  listProviders() {
    return Object.values(this.registry).map((provider) => ({
      platform: provider.platform,
      enabled: provider.enabled,
      capabilities: provider.capabilities,
    }))
  }

  getProvider(platform) {
    const provider = this.registry[platform]
    if (!provider) {
      throw new AppError('PLATFORM_NOT_FOUND', '平台不存在', 404)
    }
    if (!provider.enabled) {
      throw new AppError(
        'PLATFORM_NOT_ENABLED',
        `${platform} Provider 尚未启用`,
        501,
      )
    }
    return provider
  }

  async search({ platform, keyword, limit, offset, cookie }) {
    const provider = this.getProvider(platform)
    const cacheKey = `search:${platform}:${keyword}:${limit}:${offset}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) {
        return cached
      }
    }

    const result = await provider.search({ keyword, limit, offset, cookie })
    if (!cookie) {
      this.cache.set(cacheKey, result, 30_000)
    }
    return result
  }

  async getTrack({ platform, id, cookie }) {
    const provider = this.getProvider(platform)
    const cacheKey = `track:${platform}:${id}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) {
        return cached
      }
    }

    const track = await provider.getTrack({ id, cookie })
    if (!cookie) {
      this.cache.set(cacheKey, track, 6 * 60 * 60 * 1000)
    }
    return track
  }

  async getLyrics({ platform, id, cookie }) {
    const provider = this.getProvider(platform)
    const cacheKey = `lyrics:${platform}:${id}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) {
        return cached
      }
    }

    const lyrics = await provider.getLyrics({ id, cookie })
    if (!cookie) {
      this.cache.set(cacheKey, lyrics, 6 * 60 * 60 * 1000)
    }
    return lyrics
  }

  async resolvePlayback({ platform, id, quality, cookie }) {
    const provider = this.getProvider(platform)
    return provider.resolvePlayback({ id, quality, cookie })
  }

  async getSession({ platform, cookie }) {
    return this.getProvider(platform).getSession({ cookie })
  }

  async getQrKey({ platform, cookie }) {
    return this.getProvider(platform).getQrKey({ cookie })
  }

  async createQr({ platform, key, cookie }) {
    return this.getProvider(platform).createQr({ key, cookie })
  }

  async checkQr({ platform, key, cookie }) {
    return this.getProvider(platform).checkQr({ key, cookie })
  }

  async sendPhoneCode({ platform, phone, countryCode, cookie }) {
    return this.getProvider(platform).sendPhoneCode({
      phone,
      countryCode,
      cookie,
    })
  }

  async verifyPhoneCode({ platform, phone, captcha, countryCode, cookie }) {
    return this.getProvider(platform).verifyPhoneCode({
      phone,
      captcha,
      countryCode,
      cookie,
    })
  }

  async loginPhone({ platform, phone, captcha, countryCode, cookie }) {
    return this.getProvider(platform).loginPhone({
      phone,
      captcha,
      countryCode,
      cookie,
    })
  }

  async listFavorites({ platform, uid, cookie }) {
    return this.getProvider(platform).listFavorites({ uid, cookie })
  }

  async setFavorite({ platform, uid, id, liked, cookie }) {
    return this.getProvider(platform).setFavorite({
      uid,
      id,
      liked,
      cookie,
    })
  }
}

module.exports = {
  MusicService,
}
