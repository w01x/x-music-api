// 网易云歌手详情
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    `/api/v1/artist/${query.id}`,
    {},
    createOption(query, 'weapi'),
  )
}
