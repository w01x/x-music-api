// 网易云热门搜索
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    '/api/search/hot',
    { type: 1111 },
    createOption(query),
  )
}
