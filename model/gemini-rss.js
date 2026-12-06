const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/**
 * 单次解码 XML 实体（命名实体 + 十进制/十六进制数字实体），避免二次反转义
 */
export function decodeXmlEntities(text) {
  if (!text) return ''
  return String(text).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return full
      try {
        return String.fromCodePoint(code)
      } catch {
        return full
      }
    }
    return NAMED_ENTITIES[body] ?? full
  })
}

function parseAttributes(raw) {
  const attrs = {}
  let i = 0
  const len = raw.length
  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++
    if (i >= len) break
    const nameStart = i
    while (i < len && !/[\s=/>]/.test(raw[i])) i++
    const name = raw.slice(nameStart, i)
    if (!name) break
    while (i < len && /\s/.test(raw[i])) i++
    if (raw[i] !== '=') {
      attrs[name] = ''
      continue
    }
    i++ // skip '='
    while (i < len && /\s/.test(raw[i])) i++
    const quote = raw[i]
    if (quote !== '"' && quote !== "'") {
      throw new Error(`XML 属性值缺少引号：${name}`)
    }
    i++
    const valStart = i
    const valEnd = raw.indexOf(quote, valStart)
    if (valEnd === -1) throw new Error(`XML 属性引号未闭合：${name}`)
    attrs[name] = decodeXmlEntities(raw.slice(valStart, valEnd))
    i = valEnd + 1
  }
  return attrs
}

/**
 * 零依赖状态机 XML 解析器：正确处理声明、注释、CDATA、自闭合标签、嵌套与实体，
 * 对格式错误的 XML 抛出异常，避免静默吞错。
 */
export function parseXmlDocument(xmlText) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error('RSS XML 内容为空')
  }
  const src = xmlText.replace(/^\uFEFF/, '')
  const len = src.length
  let pos = 0

  const root = { tag: '#document', attrs: {}, children: [], text: '' }
  const stack = [root]

  while (pos < len) {
    const lt = src.indexOf('<', pos)
    if (lt === -1) {
      const tail = src.slice(pos)
      if (tail) stack[stack.length - 1].text += decodeXmlEntities(tail)
      break
    }

    if (lt > pos) {
      const chunk = src.slice(pos, lt)
      stack[stack.length - 1].text += decodeXmlEntities(chunk)
    }

    // CDATA: <![CDATA[...]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      if (end === -1) throw new Error('XML CDATA 未闭合')
      stack[stack.length - 1].text += src.slice(lt + 9, end)
      pos = end + 3
      continue
    }

    // Comment: <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      if (end === -1) throw new Error('XML 注释未闭合')
      pos = end + 3
      continue
    }

    // Processing Instruction: <?...?>
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2)
      if (end === -1) throw new Error('XML 处理指令未闭合')
      pos = end + 2
      continue
    }

    // DOCTYPE: <!DOCTYPE ...>
    if (src.startsWith('<!DOCTYPE', lt) || src.startsWith('<!doctype', lt)) {
      const end = src.indexOf('>', lt + 9)
      if (end === -1) throw new Error('XML DOCTYPE 未闭合')
      pos = end + 1
      continue
    }

    // Find tag end '>' respecting quoted attributes
    let gt = -1
    let inQuote = null
    for (let i = lt + 1; i < len; i++) {
      const ch = src[i]
      if (inQuote) {
        if (ch === inQuote) inQuote = null
      } else if (ch === '"' || ch === "'") {
        inQuote = ch
      } else if (ch === '>') {
        gt = i
        break
      }
    }
    if (gt === -1) throw new Error('XML 标签未闭合')

    const inside = src.slice(lt + 1, gt).trim()
    pos = gt + 1
    if (!inside) throw new Error('发现空 XML 标签')

    // Closing tag </name>
    if (inside[0] === '/') {
      const closeName = inside.slice(1).trim()
      if (stack.length <= 1) throw new Error(`多余的闭合标签：/${closeName}`)
      const top = stack.pop()
      if (top.tag !== closeName) {
        throw new Error(`XML 标签不匹配：期望 </${top.tag}>，实际为 </${closeName}>`)
      }
      continue
    }

    // Opening or self-closing tag
    const selfClosing = inside.endsWith('/')
    const body = selfClosing ? inside.slice(0, -1).trim() : inside
    let spaceIdx = -1
    for (let i = 0; i < body.length; i++) {
      if (/\s/.test(body[i])) { spaceIdx = i; break }
    }
    const tagName = spaceIdx === -1 ? body : body.slice(0, spaceIdx)
    if (!/^[A-Za-z_][\w:.-]*$/.test(tagName)) {
      throw new Error(`非法 XML 标签名：${tagName}`)
    }
    const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1)
    const node = {
      tag: tagName,
      attrs: parseAttributes(attrStr),
      children: [],
      text: '',
    }
    stack[stack.length - 1].children.push(node)
    if (!selfClosing) {
      stack.push(node)
    }
  }

  if (stack.length !== 1) {
    const unclosed = stack[stack.length - 1].tag
    throw new Error(`XML 标签未闭合：<${unclosed}>`)
  }

  return root
}

function getChild(node, tag) {
  return (node?.children || []).find(c => c.tag === tag) || null
}

function getChildren(node, tag) {
  return (node?.children || []).filter(c => c.tag === tag)
}

function getChildText(node, tag) {
  const c = getChild(node, tag)
  return c ? c.text.trim() : ''
}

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
  const doc = parseXmlDocument(xmlText)
  const rss = getChild(doc, 'rss')
  if (!rss) throw new Error('无效的 RSS XML：缺少 <rss> 根节点')
  const channel = getChild(rss, 'channel')
  if (!channel) throw new Error('无效的 RSS XML：缺少 <channel> 节点')

  const rawItems = getChildren(channel, 'item')
  const items = rawItems.map(itemNode => {
    const rawTitle = getChildText(itemNode, 'title')
    const link = getChildText(itemNode, 'link')
    const guid = getChildText(itemNode, 'guid')
    const pubDateRaw = getChildText(itemNode, 'pubDate')
    const categoryRaw = getChildText(itemNode, 'category')
    const descriptionRaw = getChildText(itemNode, 'description')

    const parsedDateMs = pubDateRaw ? Date.parse(pubDateRaw) : Number.NaN
    const publishedAt = Number.isNaN(parsedDateMs) ? null : new Date(parsedDateMs).toISOString()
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
      publishedAt,
      publishedAtMs: Number.isNaN(parsedDateMs) ? -1 : parsedDateMs,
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

  const lastBuildDateRaw = getChildText(channel, 'lastBuildDate')
  const lastBuildMs = lastBuildDateRaw ? Date.parse(lastBuildDateRaw) : Number.NaN

  return {
    title: getChildText(channel, 'title'),
    link: getChildText(channel, 'link'),
    description: getChildText(channel, 'description'),
    lastBuildDate: Number.isNaN(lastBuildMs) ? null : new Date(lastBuildMs).toISOString(),
    items,
  }
}
