const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/**
 * 单次解码 XML/HTML 实体（命名实体 + 十进制/十六进制数字实体），避免二次反转义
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
    i++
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
 * 零依赖状态机 XML 解析器：支持声明、注释、CDATA、自闭合标签、嵌套与实体，
 * 对格式错误的 XML 严格抛出异常。
 */
export function parseXmlDocument(xmlText) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error('XML 内容为空')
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
      stack[stack.length - 1].text += decodeXmlEntities(src.slice(pos, lt))
    }

    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      if (end === -1) throw new Error('XML CDATA 未闭合')
      stack[stack.length - 1].text += src.slice(lt + 9, end)
      pos = end + 3
      continue
    }

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      if (end === -1) throw new Error('XML 注释未闭合')
      pos = end + 3
      continue
    }

    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2)
      if (end === -1) throw new Error('XML 处理指令未闭合')
      pos = end + 2
      continue
    }

    if (src.startsWith('<!DOCTYPE', lt) || src.startsWith('<!doctype', lt)) {
      const end = src.indexOf('>', lt + 9)
      if (end === -1) throw new Error('XML DOCTYPE 未闭合')
      pos = end + 1
      continue
    }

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

    if (inside[0] === '/') {
      const closeName = inside.slice(1).trim()
      if (stack.length <= 1) throw new Error(`多余的闭合标签：/${closeName}`)
      const top = stack.pop()
      if (top.tag !== closeName) {
        throw new Error(`XML 标签不匹配：期望 </${top.tag}>，实际为 </${closeName}>`)
      }
      continue
    }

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
    throw new Error(`XML 标签未闭合：<${stack[stack.length - 1].tag}>`)
  }

  return root
}

export function getChild(node, tag) {
  return (node?.children || []).find(c => c.tag === tag) || null
}

export function getChildren(node, tag) {
  return (node?.children || []).filter(c => c.tag === tag)
}

export function getChildText(node, tag) {
  const c = getChild(node, tag)
  return c ? c.text.trim() : ''
}

/**
 * 解析标准 RSS 2.0 频道与原始条目列表（供 Gemini / DeepSeek 共用）
 */
export function parseRss2Feed(xmlText) {
  const doc = parseXmlDocument(xmlText)
  const rss = getChild(doc, 'rss')
  if (!rss) throw new Error('无效的 RSS XML：缺少 <rss> 根节点')
  const channel = getChild(rss, 'channel')
  if (!channel) throw new Error('无效的 RSS XML：缺少 <channel> 节点')

  const lastBuildDateRaw = getChildText(channel, 'lastBuildDate') || getChildText(channel, 'pubDate')
  const lastBuildMs = lastBuildDateRaw ? Date.parse(lastBuildDateRaw) : Number.NaN

  const items = getChildren(channel, 'item').map(itemNode => {
    const pubDateRaw = getChildText(itemNode, 'pubDate')
    const parsedDateMs = pubDateRaw ? Date.parse(pubDateRaw) : Number.NaN
    return {
      title: getChildText(itemNode, 'title'),
      link: getChildText(itemNode, 'link'),
      guid: getChildText(itemNode, 'guid'),
      pubDateRaw,
      publishedAt: Number.isNaN(parsedDateMs) ? null : new Date(parsedDateMs).toISOString(),
      publishedAtMs: Number.isNaN(parsedDateMs) ? -1 : parsedDateMs,
      category: getChildText(itemNode, 'category'),
      description: getChildText(itemNode, 'description'),
    }
  })

  return {
    title: getChildText(channel, 'title'),
    link: getChildText(channel, 'link'),
    description: getChildText(channel, 'description'),
    lastBuildDate: Number.isNaN(lastBuildMs) ? null : new Date(lastBuildMs).toISOString(),
    items,
  }
}
