// 网易云歌单/榜单详情
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    '/api/v6/playlist/detail',
    {
      id: query.id,
      n: 100000,
      s: query.s || 8,
    },
    createOption(query),
  )
}
