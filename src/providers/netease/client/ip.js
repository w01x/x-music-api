const fs = require('fs')
const path = require('path')
const logger = require('./logger')

function ipToInt(ip) {
  const [a, b, c, d] = ip.split('.').map(Number)
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0
}

function intToIp(value) {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ].join('.')
}

function parseCidr(cidr) {
  const [ip, prefixText] = cidr.split('/')
  const prefix = Number(prefixText)
  const mask = (0xffffffff << (32 - prefix)) >>> 0
  const start = (ipToInt(ip) & mask) >>> 0
  const end = (start | (~mask >>> 0)) >>> 0
  return { start, end, count: end - start + 1, cidr }
}

function loadRanges() {
  try {
    const filePath = path.join(__dirname, 'data/china-ip-ranges.txt')
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))

    const ranges = lines.map(parseCidr)
    ranges.totalCount = ranges.reduce((total, range) => total + range.count, 0)
    logger.info(`Loaded ${ranges.length} China IP ranges, ${ranges.totalCount} IPs`)
    return ranges
  } catch (error) {
    logger.error('Failed to load China IP ranges:', error.message)
    return Object.assign([], { totalCount: 0 })
  }
}

const ranges = loadRanges()

function fallbackIp() {
  const randomPart = () => Math.floor(Math.random() * 254) + 1
  return `116.${Math.floor(Math.random() * 70) + 25}.${randomPart()}.${randomPart()}`
}

function generateRandomChineseIp() {
  if (!ranges.totalCount) return fallbackIp()
  let offset = Math.floor(Math.random() * ranges.totalCount)
  const range = ranges.find((item) => {
    if (offset < item.count) return true
    offset -= item.count
    return false
  }) || ranges[ranges.length - 1]
  return intToIp(range.start + Math.floor(Math.random() * range.count))
}

module.exports = {
  generateRandomChineseIp,
}
