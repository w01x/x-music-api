// 网易云歌手专辑
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    `/api/artist/albums/${query.id}`,
    {
      limit: query.limit || 12,
      offset: query.offset || 0,
      total: true,
    },
    createOption(query, 'weapi'),
  )
}
