import http from 'node:http'
import https from 'node:https'
import { HttpsProxyAgent } from 'https-proxy-agent'

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5
const proxyAgentCache = new Map()

function getHttpsProxyAgent(proxyUrl) {
  let agent = proxyAgentCache.get(proxyUrl)
  if (!agent) {
    agent = new HttpsProxyAgent(proxyUrl)
    proxyAgentCache.set(proxyUrl, agent)
  }
  return agent
}

function buildProxyAuthHeader(proxyParsed) {
  if (!proxyParsed.username && !proxyParsed.password) return null
  const raw = `${decodeURIComponent(proxyParsed.username)}:${decodeURIComponent(proxyParsed.password)}`
  return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`
}

function singleRequest(targetUrl, { headers = {}, timeoutMs = 12000, proxy = '' } = {}) {
  return new Promise((resolve, reject) => {
    let parsedTarget
    try {
      parsedTarget = new URL(targetUrl)
    } catch {
      reject(new Error(`无效的请求地址：${targetUrl}`))
      return
    }

    const isHttpsTarget = parsedTarget.protocol === 'https:'
    const proxyStr = String(proxy || '').trim()
    let transport
    let reqOptions

    if (proxyStr) {
      let parsedProxy
      try {
        parsedProxy = new URL(proxyStr)
      } catch {
        reject(new Error(`无效的代理地址：${proxyStr}`))
        return
      }
      if (parsedProxy.protocol !== 'http:' && parsedProxy.protocol !== 'https:') {
        reject(new Error(`不支持的代理协议（仅支持 http/https）：${parsedProxy.protocol}`))
        return
      }

      if (isHttpsTarget) {
        // HTTPS 目标经由 HttpsProxyAgent 建立标准 CONNECT 隧道
        transport = https
        reqOptions = {
          protocol: parsedTarget.protocol,
          hostname: parsedTarget.hostname,
          port: parsedTarget.port || 443,
          path: `${parsedTarget.pathname}${parsedTarget.search}`,
          method: 'GET',
          headers: { ...headers },
          agent: getHttpsProxyAgent(proxyStr),
        }
      } else {
        // HTTP 目标直接向代理服务器发送完整绝对 URI 请求
        const proxyAuth = buildProxyAuthHeader(parsedProxy)
        const reqHeaders = {
          ...headers,
          Host: parsedTarget.host,
        }
        if (proxyAuth) reqHeaders['Proxy-Authorization'] = proxyAuth

        transport = parsedProxy.protocol === 'https:' ? https : http
        reqOptions = {
          hostname: parsedProxy.hostname,
          port: parsedProxy.port || (parsedProxy.protocol === 'https:' ? 443 : 80),
          path: parsedTarget.toString(),
          method: 'GET',
          headers: reqHeaders,
        }
      }
    } else {
      transport = isHttpsTarget ? https : http
      reqOptions = {
        protocol: parsedTarget.protocol,
        hostname: parsedTarget.hostname,
        port: parsedTarget.port || (isHttpsTarget ? 443 : 80),
        path: `${parsedTarget.pathname}${parsedTarget.search}`,
        method: 'GET',
        headers: { ...headers },
      }
    }

    let settled = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(val)
    }

    const req = transport.request(reqOptions, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', err => done(err))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        done(null, {
          status: res.statusCode || 0,
          headers: res.headers || {},
          body,
          url: targetUrl,
        })
      })
    })

    const timer = setTimeout(() => {
      const err = new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s），可检查网络或在配置中设置代理`)
      err.code = 'ETIMEDOUT'
      req.destroy(err)
      done(err)
    }, timeoutMs)

    req.on('error', err => done(err))
    req.end()
  })
}

/**
 * 通用 HTTP/HTTPS GET 请求（支持真实 HTTP/HTTPS 代理、超时控制和有限次重定向）
 * 不依赖宿主 lib/modules/node-fetch（其直接映射 global.fetch 且忽略 agent）。
 */
export async function httpGetText(url, { headers = {}, timeoutMs = 12000, proxy = '' } = {}) {
  let currentUrl = String(url)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await singleRequest(currentUrl, { headers, timeoutMs, proxy })
    if (REDIRECT_CODES.has(res.status) && res.headers.location && hop < MAX_REDIRECTS) {
      currentUrl = new URL(res.headers.location, currentUrl).toString()
      continue
    }
    return res
  }
  throw new Error('重定向次数过多')
}
