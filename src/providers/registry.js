const { createNeteaseProvider } = require('./netease')
const { createQQMusicProvider } = require('./qq')
const { createKugouProvider } = require('./kugou')

function disabledProvider(platform) {
  return {
    platform,
    enabled: false,
    capabilities: {
      search: false,
      trackDetail: false,
      lyrics: false,
      playback: false,
      login: false,
      favorite: false,
      nativeRecent: false,
    },
  }
}

function createProviderRegistry(options = {}) {
  return {
    netease: createNeteaseProvider(options.netease),
    qishui: disabledProvider('qishui'),
    qq: createQQMusicProvider(options.qq),
    kugou: createKugouProvider(options.kugou),
    local: disabledProvider('local'),
  }
}

module.exports = {
  createProviderRegistry,
}
