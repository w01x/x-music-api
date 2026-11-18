// 初始化网易云客户端所需的环境。
const fs = require('fs')
const path = require('path')
const os = require('os')
const {
  cookieToJson,
} = require('./client/cookies')
const {
  generateRandomChineseIp,
} = require('./client/ip')

async function initializeNetease() {
  const tokenPath = path.join(os.tmpdir(), 'anonymous_token')
  if (!fs.existsSync(tokenPath)) {
    fs.writeFileSync(tokenPath, '', 'utf8')
  }

  global.cnIp = generateRandomChineseIp()

  const request = require('./client/request')
  const registerAnonymous = require('./api/auth/anonymous')
  const {
    getXeapiPublicKey,
  } = require('./client/xeapi-key')

  try {
    const response = await registerAnonymous({}, request)
    const cookie = cookieToJson(response.body?.cookie || '')
    if (cookie.MUSIC_A) {
      fs.writeFileSync(tokenPath, cookie.MUSIC_A, 'utf8')
    }
  } catch (error) {
    console.warn('Anonymous Netease session unavailable:', error.message)
  }

  try {
    const keyPath = path.join(os.tmpdir(), 'xeapi_public_key')
    let currentKey = {}
    try {
      currentKey = JSON.parse(fs.readFileSync(keyPath, 'utf8'))
    } catch {
      currentKey = {}
    }
    const nextKey = await getXeapiPublicKey(currentKey, global.deviceId)
    fs.writeFileSync(keyPath, JSON.stringify(nextKey), 'utf8')
  } catch (error) {
    console.warn('Netease xeapi key unavailable:', error.message)
  }
}

module.exports = initializeNetease
