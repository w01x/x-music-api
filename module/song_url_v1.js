const createOption = require('../util/option.js')

module.exports = (query, request) => {
  const data = {
    ids: `[${query.id}]`,
    level: query.level || 'standard',
    encodeType: 'flac',
  }

  if (data.level === 'sky') {
    data.immerseType = 'c51'
  }

  return request(
    '/api/song/enhance/player/url/v1',
    data,
    createOption(query, 'xeapi'),
  )
}
