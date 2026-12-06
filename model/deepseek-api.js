import config from './config.js'
import { httpGetText } from './http.js'
import { decodeXmlEntities, parseRss2Feed } from './xml.js'
import { PLUGIN_NAME } from './paths.js'

const memoryCache = new Map()
const inflight = new Map()

function resolveDeepSeekApiConfig(cfgOverride) {
  const cfg = cfgOverride || config.get()
  const dsApi = cfg.deepseek?.api || {}
  const baseUrl = String(dsApi.baseUrl || 'https://status.deepseek.com').replace(/\/+$/, '')
  const lang = dsApi.lang === 'en' ? 'en' : 'zh'
  const timeoutMs = Math.max(3000, Math.min(60000, Number(dsApi.timeoutMs) || 12000))
  const cacheSeconds = Math.max(30, Math.min(3600, Number(dsApi.cacheSeconds) || 60))
  const explicitProxy = String(dsApi.proxy || '').trim()
  const inheritProxy = dsApi.inheritProxy !== false
  const proxy = explicitProxy || (inheritProxy ? String(cfg.api?.proxy || '').trim() : '')
  return { baseUrl, lang, timeoutMs, cacheSeconds, proxy }
}

function stripHtmlTags(html = '') {
  return decodeXmlEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  ).trim()
}

export function normalizeDeepSeekIncidentState(statusText = '') {
  const s = String(statusText || '').trim().toLowerCase()
  if (/已恢复|已解决|resolved|completed|operational/.test(s)) return 'resolved'
  if (/监控中|monitoring/.test(s)) return 'monitoring'
  if (/已定位|identified/.test(s)) return 'identified'
  if (/维护|maintenance|scheduled/.test(s)) return 'maintenance'
  if (/调查|investigating|异常|中断|outage|degraded|unavailable/.test(s)) return 'investigating'
  return s ? 'active' : 'unknown'
}

export function extractDeepSeekIncidentId({ guid = '', link = '' } = {}) {
  const g = String(guid || '').trim()
  const gm = g.match(/change:(\d+)/i)
  if (gm) return gm[1]
  const l = String(link || '').trim()
  const lm = l.match(/\/incidents\/(\d+)/i)
  if (lm) return lm[1]
  return g || l
}

/**
 * 解析 DeepSeek RSS 的 HTML 描述片段，提取状态、中文/英文正文及受影响组件列表
 */
export function parseDeepSeekDescription(descHtml = '') {
  const plain = stripHtmlTags(descHtml)
  const lines = plain
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)

  let statusText = ''
  let components = []
  const bodyLines = []

  for (const line of lines) {
    const statusM = line.match(/^(?:状态|Status)\s*[:：]\s*(.+)$/i)
    if (statusM) {
      statusText = statusM[1].trim()
      continue
    }
    const compM = line.match(/^(?:受影响组件|Affected\s+Components?)\s*[:：]\s*(.+)$/i)
    if (compM) {
      components = compM[1]
        .split(/[,，、]/)
        .map(x => x.trim())
        .filter(Boolean)
      continue
    }
    bodyLines.push(line)
  }

  return {
    statusText,
    state: normalizeDeepSeekIncidentState(statusText),
    components,
    summary: bodyLines.join('\n'),
    raw: plain,
  }
}

export function parseDeepSeekRssXml(xmlText) {
  const feed = parseRss2Feed(xmlText)
  const incidents = feed.items.map(raw => {
    const incidentId = extractDeepSeekIncidentId({ guid: raw.guid, link: raw.link })
    const parsed = parseDeepSeekDescription(raw.description)
    return {
      incidentId,
      guid: raw.guid,
      eventKey: `ds:${incidentId}:${parsed.state}`,
      title: String(raw.title || 'DeepSeek 服务动态').replace(/^-\s*/, '').trim(),
      link: raw.link,
      publishedAt: raw.publishedAt,
      publishedAtMs: raw.publishedAtMs,
      pubDateRaw: raw.pubDateRaw,
      statusText: parsed.statusText || (parsed.state === 'resolved' ? '已恢复' : '状态未注明'),
      state: parsed.state,
      isResolved: parsed.state === 'resolved',
      components: parsed.components,
      summary: parsed.summary,
      rawDescription: parsed.raw,
    }
  })

  incidents.sort((a, b) => {
    if (b.publishedAtMs !== a.publishedAtMs) return b.publishedAtMs - a.publishedAtMs
    return String(b.incidentId).localeCompare(String(a.incidentId))
  })

  return {
    title: feed.title || 'DeepSeek',
    link: feed.link || 'https://status.deepseek.com',
    lastBuildDate: feed.lastBuildDate,
    incidents,
  }
}

function extractBalancedJson(text, startIdx) {
  const openChar = text[startIdx]
  const closeChar = openChar === '[' ? ']' : '}'
  let depth = 0
  let inStr = false
  let escaped = false
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return text.slice(startIdx, i + 1)
    }
  }
  return null
}

/**
 * 容错提取 DeepSeek 首页 RSC 内嵌的组件清单与当前活跃影响（失败时返回 null，不影响 RSS 主源）
 */
export function parseDeepSeekHomeComponents(htmlText, nowMs = Date.now()) {
  if (typeof htmlText !== 'string' || !htmlText.includes('__next_f')) return null
  try {
    const chunks = [...htmlText.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/g)]
      .map(m => {
        try { return JSON.parse(`"${m[1]}"`) } catch { return m[1] }
      })
      .join('\n')

    const compMarker = '"components":['
    const compIdx = chunks.indexOf(compMarker)
    if (compIdx === -1) return null
    const compJson = extractBalancedJson(chunks, compIdx + compMarker.length - 1)
    if (!compJson) return null
    const rawComponents = JSON.parse(compJson)
    if (!Array.isArray(rawComponents) || !rawComponents.length) return null

    // 查找当前正在生效的 component_impacts
    const activeImpactByComp = new Map()
    const nowSec = Math.floor(nowMs / 1000)
    const impactMarker = '"component_impacts":['
    const impactIdx = chunks.indexOf(impactMarker)
    if (impactIdx !== -1) {
      const impactJson = extractBalancedJson(chunks, impactIdx + impactMarker.length - 1)
      if (impactJson) {
        const impacts = JSON.parse(impactJson)
        if (Array.isArray(impacts)) {
          for (const imp of impacts) {
            if (!imp?.component_id) continue
            const start = Number(imp.start_at_seconds || 0)
            const end = Number(imp.end_at_seconds || 0)
            if (start <= nowSec && (!end || end > nowSec)) {
              activeImpactByComp.set(imp.component_id, imp.status || 'degraded')
            }
          }
        }
      }
    }

    const components = rawComponents
      .filter(c => c && c.component_id && c.name)
      .map(c => {
        const liveStatus = activeImpactByComp.get(c.component_id) || 'operational'
        return {
          id: String(c.component_id),
          name: String(c.name),
          shortName: String(c.name).replace(/\([^)]*\)\s*$/, '').trim() || String(c.name),
          status: liveStatus,
        }
      })

    return components.length ? { components } : null
  } catch {
    return null
  }
}

async function fetchCached(pathname, { accept, parse, force = false, cfgOverride, httpClient = httpGetText } = {}) {
  const apiCfg = resolveDeepSeekApiConfig(cfgOverride)
  const url = `${apiCfg.baseUrl}${pathname}`
  const ttlMs = apiCfg.cacheSeconds * 1000
  const minForceIntervalMs = 15 * 1000
  const now = Date.now()

  const cached = memoryCache.get(url)
  if (cached) {
    const age = now - cached.fetchedAt
    if (!force && age < ttlMs) {
      return { data: cached.data, fromCache: true, fetchedAt: cached.fetchedAt, url }
    }
    if (force && age < minForceIntervalMs) {
      return { data: cached.data, fromCache: true, fetchedAt: cached.fetchedAt, url }
    }
  }

  if (inflight.has(url)) return inflight.get(url)

  const task = (async () => {
    try {
      const res = await httpClient(url, {
        headers: {
          Accept: accept,
          'User-Agent': `Yunzai-${PLUGIN_NAME}/1.0`,
        },
        timeoutMs: apiCfg.timeoutMs,
        proxy: apiCfg.proxy,
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status}`)
      }
      const data = parse(res.body)
      const fetchedAt = Date.now()
      memoryCache.set(url, { data, fetchedAt })
      return { data, fromCache: false, fetchedAt, url }
    } finally {
      inflight.delete(url)
    }
  })()

  inflight.set(url, task)
  return task
}

export async function getDeepSeekFeed(options = {}) {
  const apiCfg = resolveDeepSeekApiConfig(options.cfgOverride)
  return fetchCached(`/feed.rss?lang=${encodeURIComponent(apiCfg.lang)}`, {
    accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
    parse: body => parseDeepSeekRssXml(body),
    ...options,
  })
}

export async function getDeepSeekComponents(options = {}) {
  return fetchCached('/', {
    accept: 'text/html,application/xhtml+xml;q=0.9',
    parse: body => parseDeepSeekHomeComponents(body),
    ...options,
  })
}

export function clearDeepSeekApiCache() {
  memoryCache.clear()
  inflight.clear()
}

export { resolveDeepSeekApiConfig }
