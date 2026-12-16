const crypto = require('crypto')
const axios = require('axios')
const QRCode = require('qrcode')
const { AppError } = require('../../errors')
const { normalizeSearchType } = require('../../search-types')
const {
  extractCommentImageUrls,
} = require('../shared/comment-media')
const {
  extractSearch,
  extractTrack,
  findNumberByKey,
  mapArtistSummary,
  mapMembership,
  mapPlayback,
  mapPlaylistSummary,
  mapSession,
  mapTrack,
} = require('./mapper')

const QQ_QUALITY_MAP = {
  standard: '128',
  higher: '320',
  exhigh: '320',
  lossless: 'flac',
  hires: 'flac',
  jyeffect: 'flac',
  sky: 'flac',
  jymaster: 'flac',
}
const QR_SESSION_TTL_MS = 2 * 60 * 1000

function normalizeQQQuality(quality) {
  const value = String(quality || '128').toLowerCase()
  return QQ_QUALITY_MAP[value] || value
}

function resolveQQCookie(cookie) {
  const requestCookie = String(cookie || '').trim()
  if (requestCookie) {
    return { cookie: requestCookie, source: 'request' }
  }
  return { cookie: '', source: 'none' }
}

function requireSuccessfulResponse(response, action) {
  const status = Number(response?.status)
  const code = Number(response?.body?.code)
  if (
    (Number.isFinite(status) && status >= 400) ||
    (Number.isFinite(code) && code >= 400)
  ) {
    throw new AppError(
      'QQ_UPSTREAM_ERROR',
      response?.body?.message || `QQ ${action}失败`,
      502,
    )
  }
  return response?.body || {}
}

function mapToplist(item, groupName = 'QQ 音乐榜单') {
  return {
    platform: 'qq',
    id: String(item.topId || item.topid || ''),
    name: String(item.title || 'QQ 音乐榜单'),
    coverImgUrl: String(
      item.headPicUrl ||
        item.frontPicUrl ||
        item.musichallPicUrl ||
        '',
    ),
    updateFrequency: String(
      item.updateTime || item.updateType || '定期更新',
    ),
    description: String(item.intro || ''),
    period: String(item.period || ''),
    playCount: Number(item.listenNum) || 0,
    trackCount: Number(item.totalNum) || 0,
    group: groupName,
  }
}

function mapQQCategoryPlaylist(item) {
  const basic = item?.basic || item || {}
  const cover = basic.cover || {}
  const creator = basic.creator || {}
  return {
    platform: 'qq',
    id: String(basic.tid || ''),
    name: String(basic.title || 'QQ 音乐歌单'),
    coverImgUrl: String(
      cover.big_url ||
        cover.medium_url ||
        cover.small_url ||
        cover.default_url ||
        '',
    ),
    description: String(basic.desc || ''),
    playCount: Number(basic.play_cnt) || 0,
    creator: {
      nickname: String(creator.nick || 'QQ 音乐用户'),
      avatarUrl: normalizeImageUrl(creator.avatar),
    },
  }
}

function normalizeImageUrl(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  if (text.startsWith('//')) return `https:${text}`
  return text.replace(/^http:/i, 'https:')
}

function normalizeArtistName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, '')
}

function albumCoverUrl(albumMid) {
  const mid = String(albumMid || '').trim()
  return mid
    ? `https://y.qq.com/music/photo_new/T002R300x300M000${mid}.jpg`
    : ''
}

function mapQQAlbumSummary(item = {}) {
  const id = String(
    item.album_mid ||
      item.albummid ||
      item.albumMid ||
      item.mid ||
      '',
  )
  const numericId = String(
    item.albumid || item.albumID || item.id || '',
  )
  const artists = (
    Array.isArray(item.singers)
      ? item.singers
      : Array.isArray(item.singer)
        ? item.singer
        : []
  ).map((artist) => ({
    platform: 'qq',
    id: String(
      artist.singer_mid ||
        artist.singermid ||
        artist.singerMID ||
        artist.mid ||
        '',
    ),
    name: String(artist.singer_name || artist.name || ''),
  }))
  const publishDate = String(item.pub_time || item.publish_date || '')
  const publishTimestamp = publishDate ? Date.parse(publishDate) : NaN
  return {
    platform: 'qq',
    id,
    numericId,
    title: String(item.album_name || item.albumName || item.name || ''),
    coverUrl:
      normalizeImageUrl(
        item.pic ||
          item.cover ||
          item.coverUrl ||
          item.photo?.picurl,
      ) || albumCoverUrl(id),
    artists,
    artist: artists[0] || null,
    publishDate,
    publishTime: Number.isFinite(publishTimestamp)
      ? publishTimestamp
      : null,
    description: String(item.desc || item.description || ''),
    company: String(
      item.company?.company_name ||
        item.company ||
        '',
    ),
    type: String(item.albumtype || item.albumType || '专辑'),
    trackCount: Number(
      item.latest_song?.song_count ||
        item.song_count ||
        item.trackCount,
    ) || 0,
  }
}

function extractSearchItems(container) {
  if (Array.isArray(container)) return container
  if (Array.isArray(container?.items)) return container.items
  if (Array.isArray(container?.list)) return container.list
  return []
}

function mapQQComment(item = {}) {
  const rawTime = Number(item.time) || 0
  return {
    platform: 'qq',
    commentId: String(item.commentid || item.rootcommentid || ''),
    content: String(
      item.rootcommentcontent ||
        item.middlecommentcontent ||
        item.content ||
        '',
    ),
    time: rawTime > 0 && rawTime < 1_000_000_000_000
      ? rawTime * 1000
      : rawTime,
    user: {
      id: String(
        item.encrypt_uin ||
          item.encrypt_rootcommentuin ||
          item.uin ||
          '',
      ),
      userId: String(
        item.encrypt_uin ||
          item.encrypt_rootcommentuin ||
          item.uin ||
          '',
      ),
      nickname: String(item.nick || 'QQ 音乐用户'),
      avatarUrl: normalizeImageUrl(item.avatarurl),
    },
    likedCount: Number(item.praisenum) || 0,
    liked: Number(item.ispraise) === 1,
    richContent: String(item.richcontent || ''),
    imageUrls: extractCommentImageUrls(item),
  }
}

function extractSSRInitialData(html) {
  const marker = 'window.__INITIAL_DATA__ ='
  const markerIndex = String(html || '').indexOf(marker)
  if (markerIndex < 0) {
    throw new AppError(
      'QQ_ALBUM_PARSE_FAILED',
      'QQ 专辑页面缺少初始化数据',
      502,
    )
  }
  let start = markerIndex + marker.length
  while (/\s/.test(html[start] || '')) start += 1
  if (html[start] !== '{') {
    throw new AppError(
      'QQ_ALBUM_PARSE_FAILED',
      'QQ 专辑页面数据格式异常',
      502,
    )
  }

  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < html.length; index += 1) {
    const character = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) {
        const source = html.slice(start, index + 1)
        let normalized = ''
        let sourceInString = false
        let sourceEscaped = false
        for (let offset = 0; offset < source.length; offset += 1) {
          const character = source[offset]
          if (sourceInString) {
            normalized += character
            if (sourceEscaped) sourceEscaped = false
            else if (character === '\\') sourceEscaped = true
            else if (character === '"') sourceInString = false
            continue
          }
          if (character === '"') {
            sourceInString = true
            normalized += character
            continue
          }
          if (source.startsWith('undefined', offset)) {
            const before = source[offset - 1] || ''
            const after = source[offset + 9] || ''
            if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) {
              normalized += 'null'
              offset += 8
              continue
            }
          }
          normalized += character
        }
        return JSON.parse(normalized)
      }
    }
  }

  throw new AppError(
    'QQ_ALBUM_PARSE_FAILED',
    'QQ 专辑页面数据不完整',
    502,
  )
}

function createQQMusicProvider(options = {}) {
  const apiPromise = options.api
    ? Promise.resolve(options.api)
    : import('qqmusic-api-enhanced')
  const qrSessions = new Map()
  const albumPageLoader =
    options.albumPageLoader ||
    (async (albumMid) => {
      const response = await axios.get(
        `https://y.qq.com/n/yqq/album/${encodeURIComponent(
          albumMid,
        )}.html`,
        {
          timeout: 20_000,
          responseType: 'text',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
            Referer: 'https://y.qq.com/',
          },
        },
      )
      return response.data
    })
  const albumCommentLoader =
    options.albumCommentLoader ||
    (async ({ albumId, page, limit, cookie }) => {
      const response = await axios.get(
        'https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg',
        {
          timeout: 20_000,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
            Referer: 'https://y.qq.com/',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          params: {
            biztype: 2,
            topid: albumId,
            cmd: 8,
            pagenum: page - 1,
            pagesize: limit,
            format: 'json',
            inCharset: 'utf8',
            outCharset: 'utf-8',
          },
        },
      )
      return response.data
    })
  const songCommentLoader =
    options.songCommentLoader ||
    (async ({ songId, page, limit, cookie }) => {
      const response = await axios.get(
        'https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg',
        {
          timeout: 20_000,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
            Referer: 'https://y.qq.com/',
            ...(cookie ? { Cookie: cookie } : {}),
          },
          params: {
            g_tk: 5381,
            hostuin: 0,
            loginUin: 0,
            format: 'json',
            inCharset: 'utf8',
            outCharset: 'utf-8',
            notice: 0,
            platform: 'yqq.json',
            needNewCode: 0,
            cid: 205360772,
            reqtype: 2,
            biztype: 1,
            topid: songId,
            cmd: 8,
            pagenum: page - 1,
            pagesize: limit,
          },
        },
      )
      return response.data
    })

  async function getApi() {
    return apiPromise
  }

  function getQrSession(key) {
    const session = qrSessions.get(key)
    if (!session || session.expiresAt <= Date.now()) {
      qrSessions.delete(key)
      throw new AppError(
        'QQ_QR_SESSION_EXPIRED',
        'QQ 二维码会话不存在或已过期',
        410,
      )
    }
    return session
  }

  return {
    platform: 'qq',
    enabled: true,
    capabilities: {
      search: true,
      trackDetail: true,
      lyrics: true,
      playback: true,
      login: true,
      browseCharts: true,
      browsePlaylists: true,
      albumDetail: true,
      listArtistAlbums: true,
      albumComments: true,
      trackComments: true,
      hotSearch: true,
      searchTypes: ['song', 'artist', 'album', 'playlist'],
      artistDetail: true,
      favorite: false,
      nativeRecent: false,
      loginModes: ['qq_qr', 'mobile_qr', 'wx_qr', 'cookie'],
    },

    async search({
      keyword,
      type = 'song',
      limit = 30,
      offset = 0,
      cookie,
    }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const searchType = normalizeSearchType(type)
      const upstreamTypes = {
        song: 0,
        artist: 1,
        album: 2,
        playlist: 3,
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 30, 100))
      const currentOffset = Math.max(0, Number(offset) || 0)
      const page = Math.floor(currentOffset / pageSize) + 1
      const response = await api.search({
        keywords: keyword,
        type: upstreamTypes[searchType],
        page,
        limit: pageSize,
        cookie: credentials.cookie,
      })
      const body = requireSuccessfulResponse(response, '搜索')
      const raw = body.data?.body || body.data || body
      if (searchType === 'artist') {
        const artists = extractSearchItems(
          raw.singer || raw.item_singer,
        ).map(mapArtistSummary)
        return {
          platform: 'qq',
          type: 'artist',
          artists,
          items: artists,
          total:
            Number(body.data?.meta?.sum || raw.meta?.sum) ||
            artists.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'album') {
        const albums = extractSearchItems(raw.item_album)
          .map(mapQQAlbumSummary)
          .filter((item) => item.id)
        return {
          platform: 'qq',
          type: 'album',
          albums,
          items: albums,
          total:
            Number(body.data?.meta?.sum || raw.meta?.sum) ||
            albums.length,
          offset: currentOffset,
        }
      }
      if (searchType === 'playlist') {
        const playlists = extractSearchItems(raw.item_songlist)
          .map(mapPlaylistSummary)
          .filter((item) => item.id)
        return {
          platform: 'qq',
          type: 'playlist',
          playlists,
          items: playlists,
          total:
            Number(body.data?.meta?.sum || raw.meta?.sum) ||
            playlists.length,
          offset: currentOffset,
        }
      }
      const search = extractSearch(body)
      const tracks = search.tracks.map(mapTrack)
      return {
        platform: 'qq',
        type: 'song',
        tracks,
        items: tracks,
        total:
          search.total ||
          findNumberByKey(body, ['total', 'totalnum', 'total_count']),
        offset: currentOffset,
      }
    },

    async getHotSearches({ limit = 20, cookie }) {
      const max = Math.max(1, Math.min(Number(limit) || 20, 30))
      const charts = await this.listCharts({ cookie })
      const chart =
        charts.charts.find((item) => item.id === '26') ||
        charts.charts.find(
          (item) => String(item.name).includes('热歌'),
        ) ||
        charts.charts[0]
      if (!chart) {
        return {
          platform: 'qq',
          keywords: [],
          total: 0,
          source: 'chart',
        }
      }
      const detail = await this.getChart({
        id: chart.id,
        period: chart.period,
        limit: max,
        cookie,
      })
      const keywords = detail.chart.tracks
        .slice(0, max)
        .map((track, index) => ({
          keyword: track.title,
          rank: index + 1,
          score: null,
          source: 'qq-chart',
        }))
        .filter((item) => item.keyword)
      return {
        platform: 'qq',
        keywords,
        total: keywords.length,
        source: 'chart',
      }
    },

    async getTrack({ id, cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const response = await api.song_detail({
        id,
        cookie: credentials.cookie,
      })
      const body = requireSuccessfulResponse(response, '歌曲详情')
      const raw = extractTrack(body)
      if (!raw) {
        throw new AppError('TRACK_NOT_FOUND', 'QQ 音乐歌曲不存在', 404)
      }
      return mapTrack(raw)
    },

    async getArtist({
      id,
      artistName = '',
      limit = 12,
      cookie,
    }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      let singerMid = String(id || '').trim()
      if (!singerMid && artistName) {
        const search = await this.search({
          keyword: artistName,
          type: 'artist',
          limit: 5,
          cookie,
        })
        singerMid = search.artists?.[0]?.id || ''
      }
      if (!singerMid) {
        throw new AppError(
          'QQ_ARTIST_NOT_FOUND',
          '没有找到对应的 QQ 音乐歌手',
          404,
        )
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 12, 50))
      const [detailResponse, songsResponse, albums] =
        await Promise.all([
          api.artist_detail({
            id: singerMid,
            cookie: credentials.cookie,
          }),
          api.artist_songs({
            id: singerMid,
            page: 1,
            limit: pageSize,
            order: 'hot',
            cookie: credentials.cookie,
          }),
          this.listArtistAlbums({
            artistId: singerMid,
            limit: pageSize,
            cookie,
          }),
        ])
      const detailBody = requireSuccessfulResponse(
        detailResponse,
        '歌手详情',
      )
      const songsBody = requireSuccessfulResponse(
        songsResponse,
        '歌手歌曲',
      )
      const detail =
        detailBody.data?.singer_list?.[0] || {}
      const basic = detail.basic_info || {}
      const extra = detail.ex_info || {}
      const hotSongs = (
        Array.isArray(songsBody.data?.songList)
          ? songsBody.data.songList
          : []
      )
        .map((item) => item?.songInfo || item)
        .filter(Boolean)
        .slice(0, pageSize)
        .map(mapTrack)
      return {
        platform: 'qq',
        artist: mapArtistSummary({
          ...basic,
          name: basic.name,
          singerMID: basic.singer_mid || singerMid,
          desc: extra.desc || '',
          pic: detail.pic?.pic || detail.pic?.big_white || '',
        }),
        hotSongs,
        albums: albums.albums || [],
      }
    },

    async getLyrics({ id, cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const [normalResult, wordResult] = await Promise.allSettled([
        api.lyric({
          id,
          qrc: false,
          trans: true,
          cookie: credentials.cookie,
        }),
        api.lyric({
          id,
          qrc: true,
          trans: false,
          cookie: credentials.cookie,
        }),
      ])

      const normal =
        normalResult.status === 'fulfilled'
          ? requireSuccessfulResponse(normalResult.value, '歌词')
          : {}
      const word =
        wordResult.status === 'fulfilled'
          ? requireSuccessfulResponse(wordResult.value, '逐字歌词')
          : {}

      return {
        platform: 'qq',
        trackId: String(id),
        lrc: String(normal.lyric || ''),
        translation: String(normal.trans || ''),
        wordLyric:
          word.lyric && word.lyric !== normal.lyric
            ? String(word.lyric)
            : '',
      }
    },

    async listCharts({ cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const response = await api.requestCgi(
        'musicToplist.ToplistInfoServer',
        'GetAll',
        {},
        { cookie: credentials.cookie, platform: 'web' },
      )
      const body = requireSuccessfulResponse(response, '榜单读取')
      const groups = Array.isArray(body.group) ? body.group : []
      return {
        platform: 'qq',
        charts: groups.flatMap((group) => {
          const groupName = String(group.groupName || 'QQ 音乐榜单')
          return (Array.isArray(group.toplist) ? group.toplist : [])
            .map((item) => mapToplist(item, groupName))
            .filter((item) => item.id)
        }),
      }
    },

    async getChart({
      id,
      period = '',
      cookie,
      limit = 100,
    }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const response = await api.requestCgi(
        'musicToplist.ToplistInfoServer',
        'GetDetail',
        {
          topid: Number(id),
          offset: 0,
          num: Math.max(1, Math.min(Number(limit) || 100, 100)),
          period: String(period || ''),
        },
        { cookie: credentials.cookie, platform: 'web' },
      )
      const body = requireSuccessfulResponse(response, '榜单详情')
      const info = body.data || {}
      const songs = Array.isArray(body.songInfoList)
        ? body.songInfoList
        : []
      return {
        platform: 'qq',
        chart: {
          ...mapToplist({ ...info, topId: id }, 'QQ 音乐榜单'),
          period: String(info.period || period || ''),
          tracks: songs.map(mapTrack),
        },
      }
    },

    async listPlaylistCategories({ cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const response = await api.requestCgi(
        'music.web_category_svr',
        'get_hot_category',
        { qq: '' },
        { cookie: credentials.cookie, platform: 'web' },
      )
      const body = requireSuccessfulResponse(response, '歌单分类')
      const groups = Array.isArray(body.category) ? body.category : []
      return {
        platform: 'qq',
        categories: groups.flatMap((group) =>
          (Array.isArray(group.items) ? group.items : [])
            .map((item) => ({
              id: String(item.item_id || ''),
              name: String(item.item_name || ''),
              group: String(group.group_name || ''),
            }))
            .filter((item) => item.id),
        ),
      }
    },

    async listPlaylists({
      categoryId = '0',
      page = 1,
      limit = 36,
      cookie,
    }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const response = await api.requestCgi(
        'music.playlist.PlayListCategory',
        'get_category_content',
        {
          caller: '0',
          category_id: Number(categoryId),
          page: Math.max(0, (Number(page) || 1) - 1),
          size: Math.max(1, Math.min(Number(limit) || 36, 40)),
          use_page: 1,
        },
        { cookie: credentials.cookie, platform: 'web' },
      )
      const body = requireSuccessfulResponse(response, '歌单读取')
      const content = body.content || {}
      const items = Array.isArray(content.v_item)
        ? content.v_item
        : []
      return {
        platform: 'qq',
        playlists: items
          .map(mapQQCategoryPlaylist)
          .filter((item) => item.id),
        total: Number(content.total_cnt) || 0,
      }
    },

    async getPlaylist({ id, cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const [detailResponse, tracksResponse] = await Promise.all([
        api.playlist_detail({
          id,
          cookie: credentials.cookie,
        }),
        api.playlist_track_all({
          id,
          limit: 100,
          offset: 0,
          cookie: credentials.cookie,
        }),
      ])
      const detailBody = requireSuccessfulResponse(
        detailResponse,
        '歌单详情',
      )
      requireSuccessfulResponse(tracksResponse, '歌单歌曲')
      const raw = detailBody.data || detailBody
      const detail =
        raw.dirinfo ||
        raw.cdlist?.[0] ||
        raw
      if (!detail?.id && !detail?.dissid && !detail?.disstid) {
        throw new AppError('PLAYLIST_NOT_FOUND', 'QQ 音乐歌单不存在', 404)
      }
      const tracks = Array.isArray(tracksResponse.body?.songs)
        ? tracksResponse.body.songs
        : Array.isArray(detail.songlist)
          ? detail.songlist
          : []
      return {
        platform: 'qq',
        playlist: {
          platform: 'qq',
          id: String(detail.id || detail.dissid || detail.disstid || id),
          name: String(
            detail.title ||
              detail.dissname ||
              'QQ 音乐歌单',
          ),
          coverImgUrl: String(
            detail.picurl ||
              detail.logo ||
              detail.photo?.new_photo ||
              '',
          ),
          description: String(detail.desc || detail.description || ''),
          playCount:
            Number(
              detail.listennum ||
                detail.visitnum ||
                detail.play_count,
            ) || 0,
          subscribedCount:
            Number(detail.subscribenum || detail.collect_num) || 0,
          shareCount: 0,
          trackCount:
            Number(
              detail.songnum ||
                detail.total_song_num ||
                tracksResponse.body?.total,
            ) ||
            tracks.length,
          creator: {
            nickname: String(
              detail.host_nick ||
                detail.creator?.nick ||
                detail.nickname ||
                detail.nick ||
                'QQ 音乐用户',
            ),
            avatarUrl: normalizeImageUrl(
              detail.headurl ||
                detail.creator?.headurl ||
                '',
            ),
          },
          tags: Array.isArray(detail.tags || detail.tag)
            ? (detail.tags || detail.tag).map((tag) =>
                String(tag.name || tag),
              )
            : [],
          createTime:
            Number(detail.ctime || detail.create_time) * 1000 || null,
          tracks: tracks.map(mapTrack),
        },
      }
    },

    async getAlbum({ id, cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const albumMid = String(id || '').trim()
      if (!albumMid) {
        throw new AppError('ALBUM_ID_REQUIRED', '缺少 QQ 专辑 MID', 400)
      }

      const [infoResponse, tracksResponse] = await Promise.all([
        api.requestCgi(
          'music.musichallAlbum.AlbumInfoServer',
          'GetAlbumDetail',
          { albumMid, albumID: 0 },
          { cookie: credentials.cookie, platform: 'web' },
        ),
        api.requestCgi(
          'music.musichallAlbum.AlbumSongList',
          'GetAlbumSongList',
          {
            albumMid,
            albumID: 0,
            begin: 0,
            num: 500,
            order: 2,
          },
          { cookie: credentials.cookie, platform: 'web' },
        ),
      ])
      const tracksBody = requireSuccessfulResponse(
        tracksResponse,
        '专辑歌曲读取',
      )
      const tracks = (
        Array.isArray(tracksBody.songList)
          ? tracksBody.songList
          : []
      ).map((item) => item?.songInfo || item).filter(Boolean)
      const infoBody = requireSuccessfulResponse(infoResponse, '专辑信息读取')
      const basicInfo = infoBody.basicInfo
      let detail = basicInfo
        ? {
            ...basicInfo,
            singer: infoBody.singer?.singerList || [],
            company: infoBody.company?.name || '',
          }
        : null
      if (!detail) {
        const html = await albumPageLoader(albumMid)
        const initial = extractSSRInitialData(html)
        detail =
          initial?.detail ||
          initial?.albumDetail ||
          initial?.data?.detail
      }
      if (!detail) {
        throw new AppError('ALBUM_NOT_FOUND', 'QQ 专辑不存在', 404)
      }
      const artists = (
        Array.isArray(detail.singer) ? detail.singer : []
      ).map((artist) => ({
        platform: 'qq',
        id: String(artist.mid || artist.singerID || ''),
        name: String(artist.name || ''),
      }))
      const publishDate = String(
        detail.publishDate || detail.ctime || '',
      )
      const publishTimestamp = publishDate ? Date.parse(publishDate) : NaN
      const coverUrl =
        normalizeImageUrl(detail.picurl) || albumCoverUrl(albumMid)
      const album = {
        platform: 'qq',
        id: String(detail.albumMid || albumMid),
        numericId: String(detail.albumID || detail.id || ''),
        title: String(detail.albumName || detail.title || ''),
        name: String(detail.albumName || detail.title || ''),
        picUrl: coverUrl,
        coverUrl,
        artists,
        artist: artists[0] || null,
        publishDate,
        publishTime: Number.isFinite(publishTimestamp)
          ? publishTimestamp
          : null,
        company: String(detail.company || ''),
        description: String(detail.desc || ''),
        subType: String(detail.albumType || ''),
        type: String(detail.albumType || '专辑'),
        language: String(detail.language || ''),
        size: tracks.length,
        tracks: tracks.map(mapTrack),
      }
      return { platform: 'qq', album }
    },

    async getTrackComments({
      id,
      offset = 0,
      limit = 20,
      cookie,
    }) {
      const credentials = resolveQQCookie(cookie)
      const track = await this.getTrack({ id, cookie })
      const numericSongId = String(track?.extras?.songId || '').trim()
      if (!numericSongId) {
        throw new AppError(
          'QQ_SONG_COMMENT_ID_REQUIRED',
          '缺少 QQ 歌曲数字 ID，无法读取评论',
          400,
        )
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 20, 50))
      const page = Math.floor(Math.max(0, Number(offset) || 0) / pageSize) + 1
      const body = await songCommentLoader({
        songId: numericSongId,
        page,
        limit: pageSize,
        cookie: credentials.cookie,
      })
      if (Number(body?.code) !== 0) {
        throw new AppError(
          'QQ_SONG_COMMENTS_FAILED',
          body?.msg || 'QQ 歌曲评论读取失败',
          502,
        )
      }
      const comments = (
        Array.isArray(body?.comment?.commentlist)
          ? body.comment.commentlist
          : []
      ).map(mapQQComment)
      const hotComments = (
        Array.isArray(body?.hot_comment?.commentlist)
          ? body.hot_comment.commentlist
          : []
      ).map(mapQQComment)
      const total =
        Number(body?.comment?.commenttotal) ||
        Number(body?.hot_comment?.commenttotal) ||
        comments.length + hotComments.length
      return {
        platform: 'qq',
        trackId: String(id),
        numericId: numericSongId,
        title: track.title,
        comments,
        hotComments,
        total,
        offset: Math.max(0, Number(offset) || 0),
        limit: pageSize,
      }
    },

    async getAlbumComments({
      id,
      externalId = '',
      offset = 0,
      limit = 20,
      cookie,
    }) {
      const credentials = resolveQQCookie(cookie)
      const albumId = String(externalId || '').trim()
      if (!albumId) {
        throw new AppError(
          'QQ_ALBUM_COMMENT_ID_REQUIRED',
          '缺少 QQ 专辑数字 ID，无法读取评论',
          400,
        )
      }
      const pageSize = Math.max(1, Math.min(Number(limit) || 20, 50))
      const page = Math.floor(Math.max(0, Number(offset) || 0) / pageSize) + 1
      const body = await albumCommentLoader({
        albumId,
        page,
        limit: pageSize,
        cookie: credentials.cookie,
      })
      if (Number(body?.code) !== 0) {
        throw new AppError(
          'QQ_ALBUM_COMMENTS_FAILED',
          body?.msg || 'QQ 专辑评论读取失败',
          502,
        )
      }
      const comments = (
        Array.isArray(body?.comment?.commentlist)
          ? body.comment.commentlist
          : []
      ).map(mapQQComment)
      const hotComments = (
        Array.isArray(body?.hot_comment?.commentlist)
          ? body.hot_comment.commentlist
          : []
      ).map(mapQQComment)
      const total =
        Number(body?.comment?.commenttotal) ||
        comments.length + hotComments.length
      return {
        platform: 'qq',
        albumId: String(id),
        numericId: albumId,
        title: String(body?.topic_name || ''),
        comments,
        hotComments,
        total,
        offset: Math.max(0, Number(offset) || 0),
        limit: pageSize,
      }
    },

    async listArtistAlbums({
      artistId = '',
      artistName = '',
      limit = 8,
      cookie,
    }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      let singerMid = String(artistId || '').trim()
      let singerName = String(artistName || '').trim()

      if (!singerMid && singerName) {
        const response = await api.search({
          keywords: singerName,
          type: 1,
          page: 1,
          limit: 10,
          platform: 'desktop',
          cookie: credentials.cookie,
        })
        const body = requireSuccessfulResponse(response, '歌手搜索')
        const data = body.data?.body || body.data || body
        const singerContainer = data.item_singer || data.singer
        const singers = Array.isArray(singerContainer)
          ? singerContainer
          : singerContainer?.list ||
            singerContainer?.items ||
            []
        const expected = normalizeArtistName(singerName)
        const selected =
          singers.find(
            (item) =>
              normalizeArtistName(
                item.singerName ||
                  item.name ||
                  item.title,
              ) === expected,
          ) || singers[0]
        if (selected) {
          singerMid = String(
            selected.singerMID ||
              selected.mid ||
              selected.singerMid ||
              selected.singermid ||
              '',
          )
          singerName = String(
            selected.singerName ||
              selected.name ||
              selected.title ||
              singerName,
          )
        }
      }

      if (!singerMid) {
        throw new AppError(
          'QQ_ARTIST_NOT_FOUND',
          '没有找到对应的 QQ 音乐歌手',
          404,
        )
      }

      const response = await api.requestCgi(
        'music.web_singer_info_svr',
        'get_singer_album',
        {
          singermid: singerMid,
          order: 'time',
          begin: 0,
          num: Math.max(1, Math.min(Number(limit) || 8, 30)),
          exstatus: 1,
        },
        { cookie: credentials.cookie, platform: 'web' },
      )
      const body = requireSuccessfulResponse(response, '歌手专辑读取')
      const albums = (
        Array.isArray(body.list) ? body.list : []
      ).map(mapQQAlbumSummary)
      return {
        platform: 'qq',
        artist: {
          platform: 'qq',
          id: singerMid,
          name: String(body.singer_name || singerName || ''),
        },
        albums,
      }
    },

    async resolvePlayback({ id, quality = 'standard', cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const upstreamQuality = normalizeQQQuality(quality)
      const hasAccount = Boolean(credentials.cookie)

      const response = await api.song_url({
        id,
        type: upstreamQuality,
        cookie: credentials.cookie,
      })
      const body = requireSuccessfulResponse(response, '播放地址解析')
      const playback = mapPlayback(body, {
        id,
        quality: upstreamQuality,
      })

      if (!playback.available) {
        return {
          ...playback,
          reasonCode: hasAccount
            ? 'QQ_AUTH_OR_ENTITLEMENT_DENIED'
            : 'QQ_LOGIN_OR_ENTITLEMENT_REQUIRED',
          reason: hasAccount
            ? 'QQ 登录 Cookie 可能已失效，或当前歌曲没有播放权限'
            : '当前 QQ 歌曲无法匿名播放，请连接 QQ 音乐账号后重试',
          upstreamReason:
            playback.reason || 'QQ 未返回可播放 URL',
        }
      }
      return {
        ...playback,
        reasonCode: '',
        upstreamReason: '',
      }
    },

    async getSession({ cookie }) {
      const api = await getApi()
      const credentials = resolveQQCookie(cookie)
      const session = mapSession(credentials.cookie)
      if (!credentials.cookie) {
        return {
          ...session,
          configured: false,
          credentialSource: 'none',
          validated: false,
          validation: 'cookie-missing',
          cookie: null,
        }
      }

      try {
        const response = await api.login_status({
          cookie: credentials.cookie,
        })
        const body = response?.body || {}
        const account = body.account || {}
        return {
          platform: 'qq',
          anonymous: false,
          loggedIn: Boolean(body.isLogin),
          accountId: String(account.userId || body.uin || ''),
          profile: {
            id: String(account.userId || body.uin || ''),
            nickname: String(account.nickname || body.nickname || ''),
            avatarUrl: String(account.avatarUrl || body.avatarUrl || ''),
          },
          membership: mapMembership(
            Object.keys(account).length > 0 ? account : body.vip || {},
          ),
          cookie: null,
          loginModes: ['qq_qr', 'mobile_qr', 'wx_qr', 'cookie'],
          configured: true,
          credentialSource: credentials.source,
          validated: true,
          validation: body.isLogin ? 'valid' : 'invalid',
          cookieRotated: Boolean(
            body.cookieStr && body.cookieStr !== credentials.cookie,
          ),
          expiresAt: body.expiresAt || null,
        }
      } catch (error) {
        return {
          ...session,
          loggedIn: false,
          configured: true,
          credentialSource: credentials.source,
          validated: true,
          validation: 'invalid',
          cookie: null,
          error: error.message,
        }
      }
    },

    async getQrKey({ type = 'qq' } = {}) {
      const api = await getApi()
      const loginType = ['qq', 'wx', 'mobile'].includes(type)
        ? type
        : 'qq'
      const response = await api.login_qr_create({ type: loginType })
      const body = requireSuccessfulResponse(response, '二维码生成')
      const qrImage = body.qrimg || body.qrcode || ''
      const hasSession =
        loginType === 'qq'
          ? Boolean(body.qrsig && body.ptqrtoken !== undefined)
          : loginType === 'wx'
            ? Boolean(body.uuid)
            : Boolean(body.qrcodeID)
      if (!hasSession || (!qrImage && !body.qrurl)) {
        throw new AppError(
          'QQ_QR_CREATE_FAILED',
          'QQ 没有返回完整二维码数据',
          502,
        )
      }

      const key = crypto.randomUUID()
      qrSessions.set(key, {
        type: loginType,
        qrsig: body.qrsig,
        ptqrtoken: body.ptqrtoken,
        uuid: body.uuid,
        qrcodeID: body.qrcodeID,
        guid: body.guid,
        qrUrl: body.url || body.qrurl || '',
        qrImage,
        expiresAt: Date.now() + QR_SESSION_TTL_MS,
      })
      return {
        platform: 'qq',
        key,
        type: loginType,
        expiresIn: Math.floor(QR_SESSION_TTL_MS / 1000),
      }
    },

    async createQr({ key }) {
      const session = getQrSession(key)
      let qrImage = session.qrImage
      if (!qrImage && session.type === 'wx' && session.qrUrl) {
        qrImage = await QRCode.toDataURL(session.qrUrl, {
          margin: 1,
          width: 320,
        })
      }
      return {
        platform: 'qq',
        key,
        type: session.type,
        qrUrl: session.qrUrl,
        qrImage,
      }
    },

    async cancelQr({ key }) {
      qrSessions.delete(String(key))
      return { cancelled: true }
    },

    async checkQr({ key }) {
      const api = await getApi()
      const session = qrSessions.get(key)
      if (!session || session.expiresAt <= Date.now()) {
        qrSessions.delete(key)
        return {
          platform: 'qq',
          key,
          code: 800,
          message: '二维码已过期，请重新获取',
          reason: 'QR_SESSION_EXPIRED',
          stage: 'expired',
        }
      }
      const response = await api.login_qr_check({
        type: session.type,
        qrsig: session.qrsig,
        ptqrtoken: session.ptqrtoken,
        uuid: session.uuid,
        qrcodeID: session.qrcodeID,
        guid: session.guid,
      })
      const body = response?.body || {}
      const code = Number(body.code)

      if ([200, 500, 800, 803].includes(code)) {
        qrSessions.delete(key)
      }
      if (code !== 200) {
        return {
          platform: 'qq',
          key,
          type: session.type,
          code,
          message: String(body.message || ''),
          reason: String(body.reason || ''),
          stage: String(body.stage || ''),
        }
      }

      const cookie = String(body.cookieStr || '')
      if (!cookie) {
        throw new AppError(
          'QQ_QR_LOGIN_FAILED',
          'QQ 登录成功响应缺少 Cookie',
          502,
        )
      }
      const loginSession = mapSession(cookie)
      return {
        ...loginSession,
        type: session.type,
        loggedIn: true,
        anonymous: false,
        accountId: String(body.uin || loginSession.accountId || ''),
        profile: {
          id: String(body.uin || loginSession.accountId || ''),
          nickname: String(
            body.data?.user?.nick ||
              body.data?.info?.nick ||
              body.nickname ||
              '',
          ),
          avatarUrl: String(
            body.data?.user?.headurl ||
              body.data?.info?.logo ||
              body.avatarUrl ||
              '',
          ),
        },
        cookie,
        code: 200,
        expiresAt: body.expiresAt || null,
      }
    },

    async sendPhoneCode() {
      throw new AppError(
        'LOGIN_MODE_NOT_SUPPORTED',
        'QQ Music 增强版没有手机号登录接口',
        501,
      )
    },

    async verifyPhoneCode() {
      throw new AppError(
        'LOGIN_MODE_NOT_SUPPORTED',
        'QQ Music 增强版没有手机号登录接口',
        501,
      )
    },

    async loginPhone() {
      throw new AppError(
        'LOGIN_MODE_NOT_SUPPORTED',
        'QQ Music 增强版没有手机号登录接口',
        501,
      )
    },

    async listFavorites() {
      throw new AppError(
        'FAVORITE_NOT_SUPPORTED',
        'QQ 音乐收藏接口尚未接入',
        501,
      )
    },

    async setFavorite() {
      throw new AppError(
        'FAVORITE_NOT_SUPPORTED',
        'QQ 音乐收藏接口尚未接入',
        501,
      )
    },
  }
}

module.exports = {
  createQQMusicProvider,
  normalizeQQQuality,
  resolveQQCookie,
}
