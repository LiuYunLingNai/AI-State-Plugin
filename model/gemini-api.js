import config from './config.js'
import { httpGetText } from './http.js'
import { parseGeminiRssXml } from './gemini-rss.js'
import { PLUGIN_NAME } from './paths.js'

const memoryCache = new Map()
const inflight = new Map()

function resolveGeminiApiConfig(cfgOverride) {
  const cfg = cfgOverride || config.get()
  const gApi = cfg.gemini?.api || {}
  const baseUrl = String(gApi.baseUrl || 'https://geminireset.com').replace(/\/+$/, '')
  const timeoutMs = Math.max(3000, Math.min(60000, Number(gApi.timeoutMs) || 12000))
  const cacheSeconds = Math.max(30, Math.min(3600, Number(gApi.cacheSeconds) || 60))
  const explicitProxy = String(gApi.proxy || '').trim()
  const inheritProxy = gApi.inheritProxy !== false
  const proxy = explicitProxy || (inheritProxy ? String(cfg.api?.proxy || '').trim() : '')
  return { baseUrl, timeoutMs, cacheSeconds, proxy }
}

async function fetchCachedResource(
  pathname,
  { accept = 'application/json', parse, force = false, cfgOverride, httpClient = httpGetText } = {}
) {
  const apiCfg = resolveGeminiApiConfig(cfgOverride)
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

  if (inflight.has(url)) {
    return inflight.get(url)
  }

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

function parseJsonObject(body, label) {
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new Error(`${label} 返回了无效 JSON`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 响应格式异常：期望 JSON 对象`)
  }
  return parsed
}

/**
 * 读取 Gemini Reset 状态快照（/api/v1/status.json）
 */
export async function getGeminiStatus(options = {}) {
  return fetchCachedResource('/api/v1/status.json', {
    accept: 'application/json',
    parse: body => parseJsonObject(body, 'Gemini 状态接口'),
    ...options,
  })
}

/**
 * 读取 Gemini Reset 数据源追踪器健康信息（/api/v1/health.json）
 */
export async function getGeminiHealth(options = {}) {
  return fetchCachedResource('/api/v1/health.json', {
    accept: 'application/json',
    parse: body => parseJsonObject(body, 'Gemini 监控健康接口'),
    ...options,
  })
}

/**
 * 读取并解析 Gemini Reset RSS 事件列表（/feed.xml）
 */
export async function getGeminiFeed(options = {}) {
  return fetchCachedResource('/feed.xml', {
    accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
    parse: body => parseGeminiRssXml(body),
    ...options,
  })
}

export function clearGeminiApiCache() {
  memoryCache.clear()
  inflight.clear()
}

export { resolveGeminiApiConfig }
