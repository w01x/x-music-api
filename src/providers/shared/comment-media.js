const IMAGE_CONTEXT =
  /(image|imageurl|pic|photo|media|attach|attachment|richcontent|contentresource|content_resource)/i
const EXCLUDED_CONTEXT =
  /(avatar|user_pic|userpic|nameplate|vip|icon|logo|headurl|head_pic)/i
const IMAGE_EXTENSION =
  /\.(?:jpe?g|png|gif|webp|avif)(?:[?#][^\s"'<>]*)?$/i

function normalizeImageUrl(url) {
  const value = String(url || '').trim()
  if (/^http:\/\/webimg\.bssdl\.kugou\.com\//i.test(value)) {
    return value
  }
  return value.replace(/^http:/, 'https:')
}

function extractUrls(text) {
  const value = String(text || '')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
  const urls = []
  for (const match of value.matchAll(
    /https?:\/\/[^\s"'<>]+/gi,
  )) {
    const url = match[0].replace(/[),.;]+$/, '')
    if (
      IMAGE_EXTENSION.test(url) ||
      /(?:image|img|pic|photo|media|cdn|imge)/i.test(url)
    ) {
      urls.push(url)
    }
  }
  return urls
}

function extractCommentImageUrls(source) {
  const urls = new Set()

  function visit(value, key = '', depth = 0, imageContext = false) {
    if (depth > 7 || urls.size >= 6) return
    const currentKey = String(key || '')
    if (EXCLUDED_CONTEXT.test(currentKey)) return
    const allowImage =
      imageContext || IMAGE_CONTEXT.test(currentKey)

    if (typeof value === 'string') {
      const decoded = value
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&')
      for (const match of decoded.matchAll(
        /<img[^>]+src=["']([^"']+)["']/gi,
      )) {
        if (match[1]) {
          urls.add(
            normalizeImageUrl(match[1]),
          )
        }
      }
      if (allowImage) {
        for (const url of extractUrls(decoded)) {
          urls.add(normalizeImageUrl(url))
        }
      }
      return
    }

    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, currentKey, depth + 1, allowImage)
      }
      return
    }
    for (const [childKey, childValue] of Object.entries(value)) {
      visit(childValue, childKey, depth + 1, allowImage)
    }
  }

  visit(source)
  return [...urls]
}

module.exports = {
  extractCommentImageUrls,
}
