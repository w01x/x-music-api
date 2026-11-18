function getCookieValue(cookie, name) {
  if (!cookie) return ''
  const parts = (`; ${cookie}`).split(`; ${name}=`)
  return parts.length === 2 ? parts.pop().split(';').shift() : ''
}

function generateChainId(cookie) {
  const randomNum = Math.floor(Math.random() * 1e6)
  const deviceId = getCookieValue(cookie, 'sDeviceId') || `unknown-${randomNum}`
  return `v1_${deviceId}_web_login_${Date.now()}`
}

function generateDeviceId() {
  const chars = '0123456789ABCDEF'
  let value = ''
  for (let index = 0; index < 52; index += 1) {
    value += chars[Math.floor(Math.random() * chars.length)]
  }
  return value
}

module.exports = {
  generateChainId,
  generateDeviceId,
}
