// 网易云榜单目录
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request('/api/toplist/detail', {}, createOption(query, 'weapi'))
}
