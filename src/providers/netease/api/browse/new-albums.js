// 网易云最新专辑
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    '/api/album/new',
    {
      limit: query.limit || 12,
      offset: query.offset || 0,
      total: true,
      area: query.area || 'ALL',
    },
    createOption(query, 'weapi'),
  )
}
