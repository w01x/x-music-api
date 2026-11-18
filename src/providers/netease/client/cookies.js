function toBoolean(value) {
  if (typeof value === 'boolean') return value
  if (value === '') return value
  return value === 'true' || value == '1'
}

function cookieToJson(cookie) {
  if (!cookie) return {}
  const result = {}
  for (const part of String(cookie).split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) continue
    const key = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (key) result[key] = value
  }
  return result
}

function cookieObjToString(cookie) {
  return Object.keys(cookie)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(cookie[key])}`)
    .join('; ')
}

module.exports = {
  toBoolean,
  cookieToJson,
  cookieObjToString,
}
