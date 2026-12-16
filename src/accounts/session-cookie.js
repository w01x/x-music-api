const SESSION_COOKIE = 'minimo_session'

function parseCookies(header) {
  const result = {}
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    result[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }
  return result
}

function readSessionToken(req) {
  const authorization = String(req.get('authorization') || '')
  if (authorization.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim()
  }
  return parseCookies(req.headers.cookie)[SESSION_COOKIE] || ''
}

function setSessionCookie(req, res, token) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=2592000',
  ]
  if (req.secure || process.env.NODE_ENV === 'production') {
    parts.push('Secure')
  }
  res.append('Set-Cookie', parts.join('; '))
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ]
  if (req.secure || process.env.NODE_ENV === 'production') {
    parts.push('Secure')
  }
  res.append('Set-Cookie', parts.join('; '))
}

module.exports = {
  SESSION_COOKIE,
  parseCookies,
  readSessionToken,
  setSessionCookie,
  clearSessionCookie,
}
