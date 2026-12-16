// 按 platform 调度 Provider，并提供统一的音乐业务入口。
const { AppError } = require('./errors')
const { normalizeSearchType } = require('./search-types')

const HOME_CHART_IDS = {
  netease: '19723756',
  qq: '26',
  kugou: '74534',
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length)
  let cursor = 0

  async function worker() {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await mapper(items[index], index)
    }
  }

  const workers = Array.from(
    {
      length: Math.min(
        Math.max(1, Number(concurrency) || 1),
        items.length,
      ),
    },
    () => worker(),
  )
  await Promise.all(workers)
  return results
}

function failureSummary(section, result) {
  if (result.status !== 'rejected') return null
  return {
    section,
    code: String(result.reason?.code || 'SECTION_UNAVAILABLE'),
    message: String(
      result.reason?.message || '该首页分区暂时不可用',
    ),
  }
}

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

  async search({
    platform,
    keyword,
    type = 'song',
    limit,
    offset,
    cookie,
  }) {
    const provider = this.getProvider(platform)
    const searchType = normalizeSearchType(type)
    const cacheKey =
      `search:${platform}:${searchType}:${keyword}:${limit}:${offset}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) {
        return cached
      }
    }

    const result = await provider.search({
      keyword,
      type: searchType,
      limit,
      offset,
      cookie,
    })
    if (!cookie) {
      this.cache.set(cacheKey, result, 30_000)
    }
    return result
  }

  async getHotSearches({ platform, limit = 20, cookie }) {
    const provider = this.getProvider(platform)
    const cacheKey = `search-hot:${platform}:${limit}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }

    let result
    if (typeof provider.getHotSearches === 'function') {
      result = await provider.getHotSearches({
        limit,
        cookie,
      })
    } else if (typeof provider.listCharts === 'function') {
      const charts = await this.listCharts({ platform, cookie })
      const chart =
        charts.charts.find(
          (item) => item.id === HOME_CHART_IDS[platform],
        ) || charts.charts[0]
      if (!chart) {
        result = {
          platform,
          keywords: [],
          total: 0,
          source: 'chart',
        }
      } else {
        const detail = await this.getChart({
          platform,
          id: chart.id,
          rankCid: chart.rankCid,
          period: chart.period,
          limit,
          cookie,
        })
        const keywords = (detail.chart.tracks || [])
          .slice(0, limit)
          .map((track, index) => ({
            keyword: track.title,
            rank: index + 1,
            score: null,
            source: `${platform}-chart`,
          }))
        result = {
          platform,
          keywords,
          total: keywords.length,
          source: 'chart',
        }
      }
    } else {
      throw new AppError(
        'HOT_SEARCH_NOT_SUPPORTED',
        `${platform} 热搜接口尚未接入`,
        501,
      )
    }

    const seenKeywords = new Set()
    const keywords = (result.keywords || [])
      .filter((item) => {
        const keyword = String(item.keyword || '').trim()
        if (!keyword || seenKeywords.has(keyword)) return false
        seenKeywords.add(keyword)
        return true
      })
      .map((item, index) => ({
        ...item,
        keyword: String(item.keyword).trim(),
        rank: index + 1,
      }))
    result = {
      ...result,
      keywords,
      total: keywords.length,
    }

    if (!cookie) this.cache.set(cacheKey, result, 2 * 60 * 1000)
    return result
  }

  async getHome({ platform, limit = 12, cookie }) {
    const provider = this.getProvider(platform)
    const pageSize = Math.max(1, Math.min(Number(limit) || 12, 24))
    const cacheKey = `home:${platform}:${pageSize}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }

    const playlistTask =
      typeof provider.listPlaylists === 'function'
        ? (async () => {
            let categoryId = '0'
            if (
              typeof provider.listPlaylistCategories === 'function'
            ) {
              try {
                const categories =
                  await this.listPlaylistCategories({
                    platform,
                    cookie,
                  })
                categoryId =
                  categories.categories?.[0]?.id || categoryId
              } catch {
                // Some providers accept an empty category for their home feed.
              }
            }
            const result = await this.listPlaylists({
              platform,
              categoryId,
              page: 1,
              limit: pageSize,
              cookie,
            })
            if (
              result.playlists?.length === 0 &&
              categoryId !== '0'
            ) {
              return this.listPlaylists({
                platform,
                categoryId: '0',
                page: 1,
                limit: pageSize,
                cookie,
              })
            }
            return result
          })()
        : Promise.resolve({ playlists: [] })

    const tasks = {
      hotSearches: Promise.resolve().then(() =>
        this.getHotSearches({
          platform,
          limit: Math.min(pageSize, 20),
          cookie,
        }),
      ),
      playlists: playlistTask,
      newAlbums:
        typeof provider.listNewAlbums === 'function'
          ? provider.listNewAlbums({
              limit: pageSize,
              cookie,
            })
          : Promise.resolve({ albums: [] }),
      charts:
        typeof provider.listCharts === 'function'
          ? this.listCharts({ platform, cookie })
          : Promise.resolve({ charts: [] }),
    }
    const entries = Object.entries(tasks)
    const settled = await Promise.allSettled(
      entries.map(([, task]) => task),
    )
    const values = Object.fromEntries(
      entries.map(([key], index) => [
        key,
        settled[index].status === 'fulfilled'
          ? settled[index].value
          : null,
      ]),
    )
    const charts = (values.charts?.charts || []).slice(0, 6)
    const preferredChart =
      charts.find(
        (item) => item.id === HOME_CHART_IDS[platform],
      ) || charts[0]
    let featuredChart = null
    if (
      preferredChart &&
      typeof provider.getChart === 'function'
    ) {
      try {
        const detail = await this.getChart({
          platform,
          id: preferredChart.id,
          rankCid: preferredChart.rankCid,
          period: preferredChart.period,
          limit: Math.min(pageSize, 10),
          cookie,
        })
        featuredChart = detail.chart
      } catch {
        featuredChart = {
          ...preferredChart,
          tracks: [],
        }
      }
    }

    const result = {
      platform,
      generatedAt: Date.now(),
      hotSearches: values.hotSearches?.keywords || [],
      playlists: values.playlists?.playlists || [],
      newAlbums: values.newAlbums?.albums || [],
      charts,
      featuredChart,
      partialFailures: entries
        .map(([key], index) =>
          failureSummary(key, settled[index]),
        )
        .filter(Boolean),
    }
    const hasContent = [
      result.hotSearches,
      result.playlists,
      result.newAlbums,
      result.charts,
    ].some((items) => items.length > 0)
    if (!hasContent) {
      throw new AppError(
        'HOME_UNAVAILABLE',
        `${platform} 首页数据暂时不可用`,
        503,
      )
    }

    if (!cookie) this.cache.set(cacheKey, result, 5 * 60 * 1000)
    return result
  }

  async getArtist({
    platform,
    id,
    artistName,
    limit = 12,
    cookie,
  }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getArtist !== 'function') {
      throw new AppError(
        'ARTIST_DETAIL_NOT_SUPPORTED',
        `${platform} 歌手详情接口尚未接入`,
        501,
      )
    }
    const cacheKey = `artist:${platform}:${id || artistName}:${limit}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }
    const result = await provider.getArtist({
      id,
      artistName,
      limit,
      cookie,
    })
    if (!cookie) {
      this.cache.set(cacheKey, result, 10 * 60 * 1000)
    }
    return result
  }

  async getTracks({ platform, ids, cookie }) {
    const provider = this.getProvider(platform)
    const uniqueIds = [
      ...new Set(ids.map((id) => String(id).trim()).filter(Boolean)),
    ].slice(0, 100)
    if (!uniqueIds.length) {
      return { platform, tracks: [], missing: [] }
    }
    const cacheKey = `tracks:${platform}:${uniqueIds.join(',')}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }

    let result
    if (typeof provider.getTracks === 'function') {
      result = await provider.getTracks({
        ids: uniqueIds,
        cookie,
      })
    } else {
      const values = await mapWithConcurrency(
        uniqueIds,
        6,
        async (id) => {
          try {
            return {
              track: await this.getTrack({
                platform,
                id,
                cookie,
              }),
            }
          } catch (error) {
            return {
              missing: {
                id,
                code: String(error?.code || 'TRACK_NOT_FOUND'),
                message: String(
                  error?.message || '歌曲读取失败',
                ),
              },
            }
          }
        },
      )
      result = {
        platform,
        tracks: values
          .map((item) => item.track)
          .filter(Boolean),
        missing: values
          .map((item) => item.missing)
          .filter(Boolean),
      }
    }

    if (!cookie) {
      this.cache.set(cacheKey, result, 5 * 60 * 1000)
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

  async getVipInfo({ platform, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getVipInfo !== 'function') {
      throw new AppError(
        'VIP_INFO_NOT_SUPPORTED',
        `${platform} 会员信息接口尚未接入`,
        501,
      )
    }
    return provider.getVipInfo({ cookie })
  }

  async listCharts({ platform, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.listCharts !== 'function') {
      throw new AppError(
        'CHARTS_NOT_SUPPORTED',
        `${platform} 榜单接口尚未接入`,
        501,
      )
    }
    const cacheKey = `charts:${platform}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }
    const result = await provider.listCharts({ cookie })
    if (!cookie) this.cache.set(cacheKey, result, 10 * 60 * 1000)
    return result
  }

  async getChart({ platform, id, rankCid, period, cookie, limit }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getChart !== 'function') {
      throw new AppError(
        'CHARTS_NOT_SUPPORTED',
        `${platform} 榜单接口尚未接入`,
        501,
      )
    }
    const cacheKey =
      `chart:${platform}:${id}:${rankCid || ''}:${period || ''}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }
    const result = await provider.getChart({
      id,
      rankCid,
      period,
      cookie,
      limit,
    })
    if (!cookie) this.cache.set(cacheKey, result, 5 * 60 * 1000)
    return result
  }

  async listPlaylistCategories({ platform, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.listPlaylistCategories !== 'function') {
      throw new AppError(
        'PLAYLISTS_NOT_SUPPORTED',
        `${platform} 歌单分类尚未接入`,
        501,
      )
    }
    return provider.listPlaylistCategories({ cookie })
  }

  async listPlaylists({ platform, categoryId, page, limit, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.listPlaylists !== 'function') {
      throw new AppError(
        'PLAYLISTS_NOT_SUPPORTED',
        `${platform} 歌单接口尚未接入`,
        501,
      )
    }
    const cacheKey =
      `playlists:${platform}:${categoryId}:${page}:${limit}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }
    const result = await provider.listPlaylists({
      categoryId,
      page,
      limit,
      cookie,
    })
    if (!cookie) this.cache.set(cacheKey, result, 5 * 60 * 1000)
    return result
  }

  async getPlaylist({ platform, id, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getPlaylist !== 'function') {
      throw new AppError(
        'PLAYLISTS_NOT_SUPPORTED',
        `${platform} 歌单详情尚未接入`,
        501,
      )
    }
    const cacheKey = `playlist:${platform}:${id}`
    if (!cookie) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }
    const result = await provider.getPlaylist({ id, cookie })
    if (!cookie) this.cache.set(cacheKey, result, 5 * 60 * 1000)
    return result
  }

  async getAlbum({ platform, id, cookie }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getAlbum !== 'function') {
      throw new AppError(
        'ALBUM_DETAIL_NOT_SUPPORTED',
        `${platform} 专辑详情尚未接入`,
        501,
      )
    }
    return provider.getAlbum({ id, cookie })
  }

  async getAlbumComments({
    platform,
    id,
    externalId,
    offset,
    limit,
    cookie,
  }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getAlbumComments !== 'function') {
      throw new AppError(
        'ALBUM_COMMENTS_NOT_SUPPORTED',
        `${platform} 专辑评论接口尚未接入`,
        501,
      )
    }
    return provider.getAlbumComments({
      id,
      externalId,
      offset,
      limit,
      cookie,
    })
  }

  async getTrackComments({
    platform,
    id,
    offset = 0,
    limit = 20,
    cookie,
  }) {
    const provider = this.getProvider(platform)
    if (typeof provider.getTrackComments !== 'function') {
      throw new AppError(
        'TRACK_COMMENTS_NOT_SUPPORTED',
        `${platform} 单曲评论接口尚未接入`,
        501,
      )
    }
    return provider.getTrackComments({
      id,
      offset,
      limit,
      cookie,
    })
  }

  async listArtistAlbums({
    platform,
    artistId,
    artistName,
    limit,
    cookie,
  }) {
    const provider = this.getProvider(platform)
    if (typeof provider.listArtistAlbums !== 'function') {
      throw new AppError(
        'ARTIST_ALBUMS_NOT_SUPPORTED',
        `${platform} 歌手专辑接口尚未接入`,
        501,
      )
    }
    return provider.listArtistAlbums({
      artistId,
      artistName,
      limit,
      cookie,
    })
  }

  async getQrKey({ platform, cookie, type }) {
    return this.getProvider(platform).getQrKey({ cookie, type })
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
