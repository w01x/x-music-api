// 网易云推荐歌单
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    '/api/personalized/playlist',
    {
      limit: query.limit || 12,
      total: true,
      n: 1000,
    },
    createOption(query, 'weapi'),
  )
}
