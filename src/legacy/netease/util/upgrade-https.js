module.exports = function upgradeHttps(obj) {
  if (typeof obj === 'string') {
    return process.env.NODE_ENV === 'production' ? obj.replace(/http:\/\//g, 'https://') : obj
  }
  if (Array.isArray(obj)) return obj.map(upgradeHttps)
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) obj[k] = upgradeHttps(obj[k])
  }
  return obj
}
