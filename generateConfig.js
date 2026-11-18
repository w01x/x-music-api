const fs = require('fs')
const path = require('path')
const os = require('os')
const { cookieToJson, generateRandomChineseIP } = require('./util/index')

async function generateConfig() {
  const tokenPath = path.join(os.tmpdir(), 'anonymous_token')
  if (!fs.existsSync(tokenPath)) {
    fs.writeFileSync(tokenPath, '', 'utf8')
  }

  global.cnIp = generateRandomChineseIP()

  const request = require('./util/request')
  const registerAnonymous = require('./module/register_anonimous')
  const { getXeapiPublicKey } = require('./util/xeapiKey')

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

module.exports = generateConfig
