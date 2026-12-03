import config from './config.js'
import { PLUGIN_NAME } from './paths.js'

const memoryCache = new Map()
const inflight = new Map()

let proxyDepsPromise = null
async function getProxyFetcher(proxyUrl) {
  if (!proxyDepsPromise) {
    proxyDepsPromise = Promise.all([
      import('node-fetch').then(m => m.default || m),
      import('https-proxy-agent').then(m => m.HttpsProxyAgent || m.default),
    ])
  }
  const [nodeFetch, HttpsProxyAgent] = await proxyDepsPromise
  const agent = new HttpsProxyAgent(proxyUrl)
  return (url, opts) => nodeFetch(url, { ...opts, agent })
}

function buildUrl(pathname, params = {}) {
  const cfg = config.get()
  const url = new URL(`${cfg.api.baseUrl}${pathname}`)
  const lang = params.lang || cfg.api.lang || 'zh'
  url.searchParams.set('lang', lang)
  for (const [k, v] of Object.entries(params)) {
    if (k === 'lang' || v == null || v === '') continue
    url.searchParams.set(k, String(v))
  }
  return url.toString()
}

async function fetchJson(pathname, params = {}, { force = false } = {}) {
  const cfg = config.get()
  const url = buildUrl(pathname, params)
  const ttlMs = Math.max(30, cfg.api.cacheSeconds) * 1000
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
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), cfg.api.timeoutMs)
    try {
      const headers = {
        Accept: 'application/json',
        'User-Agent': `Yunzai-${PLUGIN_NAME}/1.0`,
      }
      let res
      if (cfg.api.proxy) {
        const proxyFetch = await getProxyFetcher(cfg.api.proxy)
        res = await proxyFetch(url, { headers, signal: controller.signal })
      } else {
        res = await fetch(url, { headers, signal: controller.signal })
      }

      if (!res.ok) {
        let detail = ''
        try {
          const errJson = await res.json()
          detail = errJson?.error || errJson?.message || ''
        } catch {}
        throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`)
      }

      const data = await res.json()
      const fetchedAt = Date.now()
      memoryCache.set(url, { data, fetchedAt })
      return { data, fromCache: false, fetchedAt, url }
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error(`请求超时（>${Math.round(cfg.api.timeoutMs / 1000)}s），可检查网络或在配置中设置代理`)
      }
      throw err
    } finally {
      clearTimeout(timer)
      inflight.delete(url)
    }
  })()

  inflight.set(url, task)
  return task
}

function getFreshStatusCache(lang) {
  const cfg = config.get()
  const url = buildUrl('/api/status', { lang: lang || cfg.api.lang })
  const cached = memoryCache.get(url)
  if (!cached) return null
  const ttlMs = Math.max(30, cfg.api.cacheSeconds) * 1000
  if (Date.now() - cached.fetchedAt < ttlMs) {
    return { data: cached.data, fetchedAt: cached.fetchedAt, url }
  }
  return null
}

/**
 * 综合状态接口（优先复用，一次性返回今日状态、事件列表、来源检查、官方服务状态和预测）
 */
export async function getStatus(options = {}) {
  return fetchJson('/api/status', { lang: options.lang }, options)
}

/**
 * 今日最新状态接口（如 /api/status 缓存新鲜且非强制，直接复用减少请求）
 */
export async function getLatest(options = {}) {
  if (!options.force) {
    const st = getFreshStatusCache(options.lang)
    if (st?.data) {
      const s = st.data
      return {
        data: {
          status: s.status ?? 'unknown',
          reset: s.reset ?? null,
          latestReset: s.latestReset ?? s.latestGlobalReset ?? null,
          latestGlobalReset: s.latestGlobalReset ?? null,
          latestBankedReset: s.latestBankedReset ?? null,
          latestResetEvent: s.latestResetEvent ?? null,
          latestVerifiedReset: s.latestVerifiedReset ?? null,
          resetArchiveSyncedAt: s.resetArchiveSyncedAt ?? null,
          lastChecked: s.lastChecked ?? null,
          dateTimezone: 'UTC',
          coverage: s.coverage || 'partial',
        },
        fromCache: true,
        fetchedAt: st.fetchedAt,
        url: st.url,
      }
    }
  }
  return fetchJson('/api/latest', { lang: options.lang }, options)
}

/**
 * 重置历史记录（支持 type=global_reset | banked_reset）
 */
export async function getHistory({ type = '', lang, force = false } = {}) {
  if (!force) {
    const st = getFreshStatusCache(lang)
    if (Array.isArray(st?.data?.events)) {
      const filtered = type
        ? st.data.events.filter(ev => ev.type === type)
        : st.data.events
      return {
        data: {
          events: filtered,
          count: filtered.length,
          coverage: st.data.coverage || 'partial',
          timezone: 'UTC',
        },
        fromCache: true,
        fetchedAt: st.fetchedAt,
        url: st.url,
      }
    }
  }
  return fetchJson('/api/history', { type, lang }, { force })
}

/**
 * 按事件 ID 读取单条记录及原始证据
 */
export async function getEventById(id, options = {}) {
  const cleanId = String(id || '').trim()
  if (!cleanId) throw new Error('请提供有效的事件 ID')
  return fetchJson(`/api/events/${encodeURIComponent(cleanId)}`, { lang: options.lang }, options)
}

/**
 * 24h / 48h 概率预测（优先复用 /api/status）
 */
export async function getForecast(options = {}) {
  if (!options.force) {
    const st = getFreshStatusCache(options.lang)
    if (st?.data?.forecast) {
      return {
        data: st.data.forecast,
        fromCache: true,
        fetchedAt: st.fetchedAt,
        url: st.url,
      }
    }
  }
  return fetchJson('/api/forecast', { lang: options.lang }, options)
}

/**
 * 最近待核验公开线索
 */
export async function getSignals(options = {}) {
  return fetchJson('/api/signals', { lang: options.lang }, options)
}

/**
 * 最近 30 天预测准确度与 Brier 分数
 */
export async function getAccuracy(options = {}) {
  return fetchJson('/api/accuracy', { lang: options.lang }, options)
}

export function clearApiCache() {
  memoryCache.clear()
}
