import {
  decodeXmlEntities,
  parseRss2Feed,
  parseXmlDocument,
} from './xml.js'

export { decodeXmlEntities, parseXmlDocument }

export function classifyGeminiCategory(rawCategory = '', rawTitle = '') {
  const cat = String(rawCategory || '').trim()
  const low = cat.toLowerCase()
  if (low === 'confirmed reset' || low === 'reset') {
    return { kind: 'reset', kindLabel: '已确认重置', rawCategory: cat || 'Confirmed reset' }
  }
  if (low === 'reset promised' || low === 'promised' || low === 'promise') {
    return { kind: 'promise', kindLabel: '重置预告', rawCategory: cat || 'Reset promised' }
  }
  if (low === 'limit change' || low === 'limit_change') {
    return { kind: 'limit_change', kindLabel: '额度调整', rawCategory: cat || 'Limit change' }
  }
  if (!cat) {
    const titleLow = String(rawTitle || '').toLowerCase()
    if (titleLow.startsWith('[reset]')) {
      return { kind: 'reset', kindLabel: '已确认重置', rawCategory: 'Reset' }
    }
    if (titleLow.startsWith('[promised]')) {
      return { kind: 'promise', kindLabel: '重置预告', rawCategory: 'Promised' }
    }
    if (titleLow.startsWith('[limit change]')) {
      return { kind: 'limit_change', kindLabel: '额度调整', rawCategory: 'Limit change' }
    }
    return { kind: 'other', kindLabel: '其他动态', rawCategory: '' }
  }
  return { kind: 'other', kindLabel: cat, rawCategory: cat }
}

/**
 * 从 guid（如 geminireset:2026-12-05:2129336314948681895）或 X/Twitter URL 中提取稳定来源 ID（字符串）
 */
export function extractSourceId({ guid = '', sourceUrl = '', sourceId = '' } = {}) {
  const explicit = String(sourceId || '').trim()
  if (explicit) return explicit

  const g = String(guid || '').trim()
  if (g) {
    const parts = g.split(':')
    const tail = parts[parts.length - 1]?.trim()
    if (tail && /^\d{8,}$/.test(tail)) return tail
  }

  const u = String(sourceUrl || '').trim()
  if (u) {
    const m = u.match(/\/status(?:es)?\/(\d{8,})/i)
    if (m) return m[1]
  }
  return ''
}

export function extractEventSlugFromGuid(guid = '') {
  const g = String(guid || '').trim()
  const parts = g.split(':')
  if (parts.length >= 2 && parts[0].toLowerCase() === 'geminireset') {
    return parts[1].trim()
  }
  return ''
}

/**
 * 生成跨 /api/v1/status.json 与 /feed.xml 一致的稳定去重事件键
 */
export function buildCanonicalEventKey({ sourceId = '', eventId = '', guid = '', sourceUrl = '' } = {}) {
  const sid = extractSourceId({ guid, sourceUrl, sourceId })
  if (sid) return `source:${sid}`
  const eid = String(eventId || extractEventSlugFromGuid(guid) || '').trim()
  if (eid) return `event:${eid}`
  const g = String(guid || '').trim()
  if (g) return `guid:${g}`
  return ''
}

/**
 * 拆解 GeminiReset RSS description：摘要、原帖引号原文、作者与原帖链接
 */
export function parseRssDescription(desc = '') {
  const raw = String(desc || '').trim()
  if (!raw) return { summary: '', quote: '', author: '', sourceUrl: '', raw: '' }

  // 匹配 “...” — @author https://... 或 "..." — @author https://...
  const quoteMatch = raw.match(/[“"]([\s\S]+?)[”"]\s*[—–-]+\s*@?([^\s]+)(?:\s+(https?:\/\/\S+))?\s*$/)
  if (quoteMatch) {
    const summary = raw.slice(0, quoteMatch.index).trim()
    const quote = quoteMatch[1].trim()
    const author = quoteMatch[2].replace(/^@/, '').trim()
    const sourceUrl = (quoteMatch[3] || '').trim()
    return { summary, quote, author, sourceUrl, raw }
  }

  const urlMatch = raw.match(/(https?:\/\/\S+)\s*$/)
  return {
    summary: raw,
    quote: '',
    author: '',
    sourceUrl: urlMatch ? urlMatch[1] : '',
    raw,
  }
}

export function cleanRssTitle(title = '') {
  return String(title || '')
    .replace(/^\[(?:Reset|Promised|Limit change)\]\s*/i, '')
    .trim()
}

/**
 * 解析 Gemini Reset RSS 2.0 XML，返回频道信息与按发布时间倒序稳定排序的事件数组
 */
export function parseGeminiRssXml(xmlText) {
  const feed = parseRss2Feed(xmlText)

  const items = feed.items.map(raw => {
    const rawTitle = raw.title
    const link = raw.link
    const guid = raw.guid
    const pubDateRaw = raw.pubDateRaw
    const categoryRaw = raw.category
    const descriptionRaw = raw.description

    const descParts = parseRssDescription(descriptionRaw)
    const cls = classifyGeminiCategory(categoryRaw, rawTitle)
    const sourceId = extractSourceId({ guid, sourceUrl: descParts.sourceUrl })
    const eventId = extractEventSlugFromGuid(guid)
    const eventKey = buildCanonicalEventKey({
      sourceId,
      eventId,
      guid,
      sourceUrl: descParts.sourceUrl,
    })

    return {
      eventKey,
      eventId: eventId || sourceId || guid,
      sourceId,
      guid,
      kind: cls.kind,
      kindLabel: cls.kindLabel,
      rawCategory: cls.rawCategory,
      rawTitle,
      title: cleanRssTitle(rawTitle) || rawTitle || 'Gemini 动态记录',
      link,
      publishedAt: raw.publishedAt,
      publishedAtMs: raw.publishedAtMs,
      pubDateRaw,
      summary: descParts.summary,
      quote: descParts.quote,
      author: descParts.author,
      sourceUrl: descParts.sourceUrl || link,
      descriptionRaw,
    }
  })

  // 稳定排序：按发布时间降序，时间一致或缺失时按 guid/eventKey 降序保证顺序可复现
  items.sort((a, b) => {
    if (b.publishedAtMs !== a.publishedAtMs) return b.publishedAtMs - a.publishedAtMs
    return String(b.guid || b.eventKey).localeCompare(String(a.guid || a.eventKey))
  })

  return {
    title: feed.title,
    link: feed.link,
    description: feed.description,
    lastBuildDate: feed.lastBuildDate,
    items,
  }
}
