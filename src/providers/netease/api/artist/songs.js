// 网易云歌手热门歌曲
const createOption = require('../../client/options')

module.exports = (query, request) => {
  return request(
    '/api/v1/artist/songs',
    {
      id: query.id,
      private_cloud: 'true',
      work_type: 1,
      order: query.order || 'hot',
      offset: query.offset || 0,
      limit: query.limit || 20,
    },
    createOption(query),
  )
}
