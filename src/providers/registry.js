const { createNeteaseProvider } = require('./netease')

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

function createProviderRegistry() {
  return {
    netease: createNeteaseProvider(),
    qishui: disabledProvider('qishui'),
    qq: disabledProvider('qq'),
    kugou: disabledProvider('kugou'),
    local: disabledProvider('local'),
  }
}

module.exports = {
  createProviderRegistry,
}
