import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import template from 'art-template'
import { DEFAULT_CONFIG_FILE, HTML_DIR } from '../model/paths.js'
import config, { ConfigManager } from '../model/config.js'
import {
  buildCanonicalEventKey,
  parseGeminiRssXml,
} from '../model/gemini-rss.js'
import {
  clearGeminiApiCache,
  getGeminiFeed,
  getGeminiStatus,
} from '../model/gemini-api.js'
import {
  buildGeminiDetailText,
  buildGeminiHistoryText,
  buildGeminiStatusText,
  buildGeminiStatusView,
  evaluateGeminiMonitor,
  normalizeGeminiRssItemView,
} from '../model/gemini-formatter.js'
import { createGeminiPushStateStore } from '../model/gemini-store.js'
import {
  detectGeminiUpdates,
  isAdapterSendSuccess,
  pollAndNotifyGemini,
} from '../model/gemini-notifier.js'
import GeminiResetApp, { recentHistoryContext } from '../apps/gemini.js'

globalThis.logger ??= {
  info() {},
  warn() {},
  error() {},
  mark() {},
  debug() {},
}

const tempDirs = []
function makeTempDir(prefix = 'gemini-reset-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

after(() => {
  config.close()
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

const SAMPLE_STATUS = {
  product: 'Google Antigravity (Gemini quotas)',
  generated_at: '2026-12-06T00:42:35.032Z',
  disclaimer: 'Public announcements only.',
  last_reset: {
    id: '2026-12-05',
    kind: 'reset',
    kind_label: 'Confirmed reset',
    posted_at: '2026-12-05T22:05:13Z',
    title: 'Gemini quota reset for everyone',
    summary: 'Detected automatically.',
    models: ['Gemini'],
    plans: 'Everyone',
    trigger: 'unknown',
    review: 'auto',
    number: 19,
    days_since_previous_reset: 4.66,
    fulfills: null,
    fulfilled_by: null,
    page: 'https://geminireset.com/history/#e-2026-12-05',
    source: {
      id: '2129336314948681895',
      author: '_mohansolo',
      url: 'https://x.com/_mohansolo/status/2129336314948681895',
      posted_at: '2026-12-05T22:05:13Z',
      text: 'Resetting Gemini quota for everyone!',
    },
    related: [
      {
        role: 'echo',
        id: '2129338428642980244',
        author: 'rodydavis',
        url: 'https://x.com/rodydavis/status/2129338428642980244',
        posted_at: '2026-12-05T22:13:37Z',
        text: 'Antigravity reset!',
      },
    ],
    days_ago: 0.11,
  },
  pending_promises: [],
  stats: {
    resets: 19,
    average_gap_days: 11.04,
    median_gap_days: 5.96,
    longest_gap_days: 43.96,
    resets_last_30_days: 8,
    resets_last_90_days: 10,
    first_reset: '2026-05-21T05:25:12Z',
  },
  monitor: {
    last_run: '2026-12-06T00:40:53.763Z',
    last_success: '2026-12-06T00:40:53.763Z',
    ok: true,
  },
}

const SAMPLE_RSS_MULTI = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Gemini Reset Tracker</title>
    <link>https://geminireset.com/</link>
    <atom:link href="https://geminireset.com/feed.xml" rel="self" type="application/rss+xml"/>
    <lastBuildDate>Sat, 05 Dec 2026 22:05:13 GMT</lastBuildDate>
    <!-- XML comment should be ignored -->
    <item>
      <title>[Limit change] Neon &amp; Argon cache &#39;boost&#39;</title>
      <link>https://geminireset.com/resets/2026-11-25-neon-cache/</link>
      <guid isPermaLink="false">geminireset:2026-11-25-neon-cache:2125641696377712968</guid>
      <pubDate>Wed, 25 Nov 2026 17:24:07 GMT</pubDate>
      <category>Limit change</category>
      <description><![CDATA[Cache hit rate improved.

“We've increased the cache hit rate &amp; saved 28% quota!” — @_mohansolo https://x.com/_mohansolo/status/2125641696377712968]]></description>
    </item>
    <item>
      <title>[Reset] Gemini quota reset for everyone</title>
      <link>https://geminireset.com/history/#e-2026-12-05</link>
      <guid isPermaLink="false">geminireset:2026-12-05:2129336314948681895</guid>
      <pubDate>Sat, 05 Dec 2026 22:05:13 GMT</pubDate>
      <category>Confirmed reset</category>
      <description>Detected automatically.

“Resetting Gemini quota for everyone!” — @_mohansolo https://x.com/_mohansolo/status/2129336314948681895</description>
    </item>
    <item>
      <title>[Promised] Reset promised after rollout</title>
      <link>https://geminireset.com/resets/2026-11-20-promise/</link>
      <guid isPermaLink="false">geminireset:2026-11-20-promise:2123848516581892181</guid>
      <pubDate>Fri, 20 Nov 2026 18:38:40 GMT</pubDate>
      <category>Reset promised</category>
      <description>Will issue reset soon.

“Will issue a reset after it&#x27;s done!” — @_mohansolo https://x.com/_mohansolo/status/2123848516581892181</description>
    </item>
    <item>
      <title>Special Maintenance Note</title>
      <link>https://geminireset.com/resets/2026-11-18-note/</link>
      <guid isPermaLink="false">geminireset:2026-11-18-note:2123000000000000001</guid>
      <pubDate>Wed, 18 Nov 2026 10:00:00 GMT</pubDate>
      <category>Special notice</category>
      <description>Custom category sample.</description>
    </item>
  </channel>
</rss>`

test('Gemini 状态适配：处理真实结构、缺失最新公告、未知审核状态、监控异常与陈旧数据', () => {
  const nowMs = Date.parse('2026-12-06T00:45:00Z')
  const view = buildGeminiStatusView(SAMPLE_STATUS, null, { nowMs, staleMinutes: 30 })
  assert.equal(view.monitor.state, 'ok')
  assert.equal(view.lastReset.sourceId, '2129336314948681895')
  assert.equal(view.lastReset.review.short, '自动收录')
  assert.equal(view.pendingPromises.length, 0)

  const txt = buildGeminiStatusText(view)
  assert.match(txt, /公开公告/)
  assert.match(txt, /不做预测/)
  assert.doesNotMatch(txt, /Gemini 官方服务故障/)

  // 缺失最新公告 + 未知审核状态 + 非空预告
  const edgeStatus = {
    last_reset: null,
    pending_promises: [
      {
        id: '2026-12-06-p1',
        posted_at: '2026-12-06T00:10:00Z',
        source: { author: '_mohansolo', text: 'Reset coming soon!' },
      },
    ],
    monitor: { last_run: '2026-12-05T20:00:00Z', last_success: '2026-12-05T20:00:00Z', ok: true },
  }
  const staleView = buildGeminiStatusView(edgeStatus, null, { nowMs, staleMinutes: 30 })
  assert.equal(staleView.lastReset, null)
  assert.equal(staleView.pendingPromises.length, 1)
  assert.equal(staleView.monitor.state, 'stale')
  assert.equal(staleView.monitor.stale, true)
  assert.match(staleView.monitor.label, /陈旧/)

  // 监控失败（health.healthy = false + problems）
  const errMon = evaluateGeminiMonitor(
    { monitor: { ok: false, last_success: '2026-12-06T00:40:00Z' } },
    { healthy: false, ok: false, problems: ['x:@_mohansolo timeout'], run_age_minutes: 2 },
    { nowMs, staleMinutes: 30 }
  )
  assert.equal(errMon.state, 'error')
  assert.match(errMon.label, /数据源监控异常/)
  assert.match(errMon.detail, /x:@_mohansolo timeout/)

  // 未知审核枚举值回退
  const unknownReviewStatus = structuredClone(SAMPLE_STATUS)
  unknownReviewStatus.last_reset.review = 'community_unverified'
  const unknownReviewView = buildGeminiStatusView(unknownReviewStatus, null, { nowMs })
  assert.equal(unknownReviewView.lastReset.review.short, 'community_unverified')
})

test('Gemini RSS XML 解析：单条/多条、实体/CDATA、未知分类、稳定排序与畸形拒绝', () => {
  const feed = parseGeminiRssXml(SAMPLE_RSS_MULTI)
  assert.equal(feed.items.length, 4)

  // 按发布时间倒序稳定排序
  assert.equal(feed.items[0].eventId, '2026-12-05')
  assert.equal(feed.items[0].kind, 'reset')
  assert.equal(feed.items[0].eventKey, 'source:2129336314948681895')

  // 实体与 CDATA 正确解析（CDATA 内不二次反转义，普通标签内实体正确还原）
  assert.equal(feed.items[1].title, "Neon & Argon cache 'boost'")
  assert.equal(feed.items[1].kind, 'limit_change')
  assert.equal(feed.items[1].author, '_mohansolo')
  assert.match(feed.items[1].quote, /saved 28% quota/)

  // 十六进制实体 &#x27;
  assert.equal(feed.items[2].kind, 'promise')
  assert.match(feed.items[2].quote, /it's done!/)

  // 未知分类保留原名称
  assert.equal(feed.items[3].kind, 'other')
  assert.equal(feed.items[3].kindLabel, 'Special notice')

  // 单条 item RSS
  const singleRss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Single</title><item><title>[Reset] One</title><guid>geminireset:2026-12-05:9999999999</guid><pubDate>Sat, 05 Dec 2026 10:00:00 GMT</pubDate><category>Confirmed reset</category><description>Only one.</description></item></channel></rss>`
  const singleFeed = parseGeminiRssXml(singleRss)
  assert.equal(singleFeed.items.length, 1)
  assert.equal(singleFeed.items[0].eventKey, 'source:9999999999')

  // 畸形 XML 抛出异常
  assert.throws(() => parseGeminiRssXml('<rss><channel><item><title>broken</rss>'), /不匹配|未闭合/)
  assert.throws(() => parseGeminiRssXml('not xml at all'), /缺少 <rss>/)
})

test('Gemini 差分检测：首次建基线不推送、status 与 RSS 同源去重、多事件增量不漏报', () => {
  const pushCfg = { notifyReset: true, notifyPromise: true, notifyLimitChange: true, notifyMonitorChange: false }
  const feed1 = parseGeminiRssXml(SAMPLE_RSS_MULTI)

  // 1) 首次建基线 -> 0 通知
  const r1 = detectGeminiUpdates({ initialized: false }, SAMPLE_STATUS, feed1, pushCfg)
  assert.equal(r1.initializedNow, true)
  assert.equal(r1.newEvents.length, 0)
  assert.ok(r1.nextSeenEventKeys.includes('source:2129336314948681895'))

  // 2) 无变化 -> 0 通知
  const state1 = { initialized: true, seenEventKeys: r1.nextSeenEventKeys, activePromiseKeys: r1.nextActivePromiseKeys, lastMonitorState: r1.nextMonitorState }
  const r2 = detectGeminiUpdates(state1, SAMPLE_STATUS, feed1, pushCfg)
  assert.equal(r2.newEvents.length, 0)

  // 3) 两次轮询之间出现 2 条新事件（1 条在 status+RSS 同出现应去重，另 1 条仅在 RSS 出现不能漏报）
  const nextStatus = structuredClone(SAMPLE_STATUS)
  nextStatus.last_reset.id = '2026-12-07'
  nextStatus.last_reset.number = 20
  nextStatus.last_reset.posted_at = '2026-12-07T08:00:00Z'
  nextStatus.last_reset.source.id = '2130000000000000002'
  nextStatus.last_reset.source.url = 'https://x.com/_mohansolo/status/2130000000000000002'

  const feed2 = parseGeminiRssXml(`<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>
    <item><title>[Reset] Reset #20</title><guid>geminireset:2026-12-07:2130000000000000002</guid><pubDate>Mon, 07 Dec 2026 08:00:00 GMT</pubDate><category>Confirmed reset</category><description>Reset #20.</description></item>
    <item><title>[Promised] Promise before #20</title><guid>geminireset:2026-12-06-p:2130000000000000001</guid><pubDate>Sun, 06 Dec 2026 12:00:00 GMT</pubDate><category>Reset promised</category><description>Promise text.</description></item>
  </channel></rss>`)

  const r3 = detectGeminiUpdates(state1, nextStatus, feed2, pushCfg)
  assert.equal(r3.newEvents.length, 2)
  assert.deepEqual(r3.newEvents.map(e => e.eventKey), [
    'source:2130000000000000001',
    'source:2130000000000000002',
  ])
  assert.equal(r3.newEvents[0].kind, 'promise')
  assert.equal(r3.newEvents[1].kind, 'reset')
  assert.equal(buildCanonicalEventKey({ guid: 'geminireset:2026-12-07:2130000000000000002' }), 'source:2130000000000000002')
})

test('Gemini 逐目标发送、失败重试、重启恢复与退订裁剪', async () => {
  const tmpDir = makeTempDir('gemini-push-')
  const store = createGeminiPushStateStore(tmpDir)
  const feedBase = parseGeminiRssXml(SAMPLE_RSS_MULTI)

  let currentCfg = {
    gemini: {
      enabled: true,
      api: { staleMinutes: 30 },
      push: {
        enabled: true,
        notifyReset: true,
        notifyPromise: true,
        notifyLimitChange: true,
        notifyMonitorChange: false,
        groups: ['1001', '1002'],
        privateUsers: [],
        retryBaseSeconds: 120,
        maxRetries: 3,
      },
    },
  }

  // 验证适配器失败语义
  assert.equal(isAdapterSendSuccess(false), false)
  assert.equal(isAdapterSendSuccess(null), false)
  assert.equal(isAdapterSendSuccess({ retcode: 100 }), false)
  assert.equal(isAdapterSendSuccess({ status: 'failed' }), false)
  assert.equal(isAdapterSendSuccess({ message_id: 'ok-1' }), true)

  const sentLog = []
  let fail1002 = true
  const mockBot = {
    pickGroup(gid) {
      return {
        async sendMsg(msg) {
          sentLog.push({ gid: String(gid), msg })
          if (String(gid) === '1002' && fail1002) {
            return { status: 'failed', retcode: 1200 }
          }
          return { message_id: `msg-${gid}-${sentLog.length}` }
        },
      }
    },
  }

  const t0 = Date.parse('2026-12-06T01:00:00Z')
  // 1) 首次建基线，不发送
  const initRes = await pollAndNotifyGemini({
    nowMs: t0,
    cfgOverride: currentCfg,
    stateStore: store,
    fetchStatus: async () => ({ data: SAMPLE_STATUS }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(initRes.initializedNow, true)
  assert.equal(sentLog.length, 0)

  // 2) 新事件到来：1001 成功，1002 失败 -> 只保留 1002 待重试
  const nextStatus = structuredClone(SAMPLE_STATUS)
  nextStatus.last_reset.id = '2026-12-08'
  nextStatus.last_reset.source.id = '2131111111111111111'
  const r2 = await pollAndNotifyGemini({
    nowMs: t0 + 60_000,
    cfgOverride: currentCfg,
    stateStore: store,
    fetchStatus: async () => ({ data: nextStatus }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r2.attempted, 2)
  assert.equal(r2.succeeded, 1)
  assert.equal(r2.failed, 1)
  assert.equal(r2.pendingTargets, 1)
  assert.deepEqual(sentLog.map(x => x.gid), ['1001', '1002'])

  // 3) 退避期内再次轮询 -> 不刷屏重发
  const r3 = await pollAndNotifyGemini({
    nowMs: t0 + 90_000,
    cfgOverride: currentCfg,
    stateStore: store,
    fetchStatus: async () => ({ data: nextStatus }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r3.attempted, 0)
  assert.equal(sentLog.length, 2)

  // 4) 模拟重启恢复（新建 store 实例读取磁盘）+ 超过退避期 + 1002 恢复正常 -> 只重试 1002，1001 不重复收到
  fail1002 = false
  const reloadedStore = createGeminiPushStateStore(tmpDir)
  assert.equal(reloadedStore.get().pendingDeliveries.length, 1)
  const r4 = await pollAndNotifyGemini({
    nowMs: t0 + 60_000 + 180_000,
    cfgOverride: currentCfg,
    stateStore: reloadedStore,
    fetchStatus: async () => ({ data: nextStatus }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r4.attempted, 1)
  assert.equal(r4.succeeded, 1)
  assert.equal(r4.pendingTargets, 0)
  assert.deepEqual(sentLog.map(x => x.gid), ['1001', '1002', '1002'])
  assert.equal(reloadedStore.get().pendingDeliveries.length, 0)

  // 5) 新事件失败后退订 -> 队列立即裁剪，关闭推送总开关也不再发送
  fail1002 = true
  const nextStatus2 = structuredClone(nextStatus)
  nextStatus2.last_reset.id = '2026-12-09'
  nextStatus2.last_reset.source.id = '2132222222222222222'
  await pollAndNotifyGemini({
    nowMs: t0 + 400_000,
    cfgOverride: currentCfg,
    stateStore: reloadedStore,
    fetchStatus: async () => ({ data: nextStatus2 }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(reloadedStore.get().pendingDeliveries.length, 1)

  // 退订 1002
  currentCfg = structuredClone(currentCfg)
  currentCfg.gemini.push.groups = ['1001']
  reloadedStore.removeTargetFromQueue('group:1002')
  assert.equal(reloadedStore.get().pendingDeliveries.length, 0)

  // 关闭总开关时不执行定时轮询
  currentCfg.gemini.push.enabled = false
  const disabledRes = await pollAndNotifyGemini({
    nowMs: t0 + 900_000,
    cfgOverride: currentCfg,
    stateStore: reloadedStore,
    fetchStatus: async () => ({ data: nextStatus2 }),
    fetchFeed: async () => ({ data: feedBase }),
    fetchHealth: async () => ({ data: null }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(disabledRes.skipped, true)
  assert.equal(disabledRes.reason, 'push_disabled')
})

test('HTTP mock 与本地真实代理：验证代理实际生效、缓存、并发去重、超时与错误不推进基线', async () => {
  clearGeminiApiCache()
  let targetHits = 0
  let mode = 'ok'

  const targetServer = http.createServer((req, res) => {
    targetHits += 1
    if (mode === 'slow') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(SAMPLE_STATUS))
      }, 400)
      return
    }
    if (mode === 'error500') {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.end('server error')
      return
    }
    if (mode === 'badjson') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{invalid')
      return
    }
    if (req.url === '/api/v1/status.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(SAMPLE_STATUS))
      return
    }
    if (req.url === '/feed.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml' })
      res.end(SAMPLE_RSS_MULTI)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  const proxyRequests = []
  const proxyServer = http.createServer((req, res) => {
    proxyRequests.push(req.url)
    const target = new URL(req.url)
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers: { ...req.headers, host: target.host },
      },
      upRes => {
        res.writeHead(upRes.statusCode || 502, upRes.headers)
        upRes.pipe(res)
      }
    )
    upstream.on('error', err => {
      res.writeHead(502)
      res.end(err.message)
    })
    upstream.end()
  })

  await new Promise(r => targetServer.listen(0, '127.0.0.1', r))
  await new Promise(r => proxyServer.listen(0, '127.0.0.1', r))

  const targetPort = targetServer.address().port
  const proxyPort = proxyServer.address().port
  const baseUrl = `http://127.0.0.1:${targetPort}`
  const proxyUrl = `http://127.0.0.1:${proxyPort}`

  try {
    // 1) 通过继承全局 api.proxy 走本地代理 + 并发请求合并
    const cfgWithInheritedProxy = {
      api: { proxy: proxyUrl },
      gemini: { api: { baseUrl, timeoutMs: 3000, cacheSeconds: 60, proxy: '', inheritProxy: true } },
    }
    const [a, b, c] = await Promise.all([
      getGeminiStatus({ cfgOverride: cfgWithInheritedProxy }),
      getGeminiStatus({ cfgOverride: cfgWithInheritedProxy }),
      getGeminiStatus({ cfgOverride: cfgWithInheritedProxy }),
    ])
    assert.equal(a.data.last_reset.id, '2026-12-05')
    assert.equal(b.data.last_reset.id, '2026-12-05')
    assert.equal(c.data.last_reset.id, '2026-12-05')
    assert.equal(proxyRequests.length, 1, '请求应真实经过代理且并发合并为 1 次')
    assert.equal(proxyRequests[0], `${baseUrl}/api/v1/status.json`)
    assert.equal(targetHits, 1)

    // 2) 缓存命中不再打上游
    const cached = await getGeminiStatus({ cfgOverride: cfgWithInheritedProxy })
    assert.equal(cached.fromCache, true)
    assert.equal(targetHits, 1)

    // 3) RSS 拉取经过代理
    const feedRes = await getGeminiFeed({ cfgOverride: cfgWithInheritedProxy })
    assert.equal(feedRes.data.items.length, 4)
    assert.equal(proxyRequests.length, 2)

    // 4) HTTP 500 & 无效 JSON 抛错，且不推进基线
    clearGeminiApiCache()
    mode = 'error500'
    const tmpDir = makeTempDir('gemini-err-')
    const store = createGeminiPushStateStore(tmpDir)
    await assert.rejects(
      pollAndNotifyGemini({
        cfgOverride: {
          ...cfgWithInheritedProxy,
          gemini: { ...cfgWithInheritedProxy.gemini, enabled: true, push: { enabled: true, groups: ['1001'] } },
        },
        stateStore: store,
      }),
      /HTTP 500/
    )
    assert.equal(store.get().initialized, false)

    clearGeminiApiCache()
    mode = 'badjson'
    await assert.rejects(getGeminiStatus({ cfgOverride: cfgWithInheritedProxy }), /无效 JSON/)

    // 5) 超时控制（使用直连快速触发 timeout）
    clearGeminiApiCache()
    mode = 'slow'
    const fastTimeoutCfg = {
      api: { proxy: '' },
      gemini: { api: { baseUrl, timeoutMs: 120, cacheSeconds: 60, proxy: '', inheritProxy: false } },
    }
    // 绕过 normalizeConfig 最小 3s，直接在 httpGetText 层测试真实超时
    const { httpGetText } = await import('../model/http.js')
    await assert.rejects(httpGetText(`${baseUrl}/api/v1/status.json`, { timeoutMs: 80 }), /请求超时/)
    assert.ok(fastTimeoutCfg.gemini.api.baseUrl)
  } finally {
    targetServer.close()
    proxyServer.close()
  }
})

test('配置向后兼容与 Codex/Gemini 订阅隔离 + 群权限/主人权限校验', async () => {
  const tmpCfgDir = makeTempDir('gemini-cfg-')
  const userCfgFile = path.join(tmpCfgDir, 'config.yaml')
  // 写入一份旧版仅含 Codex 配置的用户文件
  fs.writeFileSync(
    userCfgFile,
    'api:\n  proxy: "http://127.0.0.1:7890"\npush:\n  groups:\n    - "888888"\n',
    'utf8'
  )
  const mgr = new ConfigManager({
    defaultConfigFile: DEFAULT_CONFIG_FILE,
    userConfigDir: tmpCfgDir,
    userConfigFile: userCfgFile,
    enableWatch: false,
  })
  const loaded = mgr.get()
  assert.deepEqual(loaded.push.groups, ['888888'], '应保留原有 Codex 群订阅')
  assert.deepEqual(loaded.gemini.push.groups, [], '升级后不应自动把 Codex 群加入 Gemini 订阅')
  assert.equal(loaded.gemini.enabled, true)
  assert.equal(loaded.gemini.api.baseUrl, 'https://geminireset.com')
  assert.equal(loaded.gemini.api.inheritProxy, true)

  // 权限测试：普通群员不能开关订阅，非主人不能手动检查
  const app = new GeminiResetApp()
  const replies = []
  const mkEvent = overrides => ({
    isGroup: true,
    isMaster: false,
    group_id: '999999',
    user_id: '12345',
    self_id: '10000',
    sender: { role: 'member' },
    msg: '',
    async reply(text) { replies.push(String(text)) },
    ...overrides,
  })

  await app.enableGroupPush(mkEvent({ msg: '#gemini订阅' }))
  assert.match(replies.at(-1), /只有群主、群管理员或机器人主人/)

  await app.disableGroupPush(mkEvent({ msg: '#gemini关闭推送' }))
  assert.match(replies.at(-1), /只有群主、群管理员或机器人主人/)

  await app.manualCheck(mkEvent({ msg: '#gemini立即检查' }))
  assert.match(replies.at(-1), /只有机器人主人/)

  // 验证筛选后的历史序号详情上下文隔离（不复现 Codex history.js 的序号错位问题）
  const parsedFeed = parseGeminiRssXml(SAMPLE_RSS_MULTI)
  const onlyPromises = parsedFeed.items.filter(it => it.kind === 'promise')
  const ctxEvent = mkEvent({ group_id: '777777', msg: '#gemini详情 1' })
  recentHistoryContext.set('group:777777', { items: onlyPromises, savedAt: Date.now() })
  await app.showDetail(ctxEvent)
  assert.match(replies.at(-1), /Reset promised after rollout/)
  recentHistoryContext.delete('group:777777')
})

test('Gemini 3 套卡片模板在 Sakura/Starlight/Clarity/Obsidian 四主题与长原帖下均可无错编译', () => {
  const nowMs = Date.parse('2026-12-06T00:45:00Z')
  const longStatus = structuredClone(SAMPLE_STATUS)
  longStatus.last_reset.source.text = 'Long announcement paragraph. '.repeat(25)
  const view = buildGeminiStatusView(longStatus, null, { nowMs })
  assert.equal(view.lastReset.quoteTruncated, true)
  assert.ok(view.lastReset.quoteFull.length > view.lastReset.quoteCard.length)

  const feed = parseGeminiRssXml(SAMPLE_RSS_MULTI)
  const historyItems = feed.items.map((it, i) => normalizeGeminiRssItemView(it, i + 1, { nowMs }))

  const tplCases = [
    ['gemini_status', { ...view, timezone: 'Asia/Shanghai' }],
    [
      'gemini_history',
      {
        items: historyItems,
        page: 1,
        totalPages: 1,
        totalCount: historyItems.length,
        rssTotalCount: historyItems.length,
        filterLabel: '全部分类',
        filterKind: 'all',
        generatedAt: '2026-12-06 08:45',
        timezone: 'Asia/Shanghai',
      },
    ],
    [
      'gemini_push',
      {
        notifications: [
          {
            badge: '已确认重置',
            tone: 'emerald',
            headline: '#19 Gemini quota reset for everyone',
            detail: '模型：Gemini | 方案：Everyone',
            quoteCard: view.lastReset.quoteCard,
            sourceUrl: view.lastReset.sourceUrl,
            eventId: view.lastReset.id,
          },
        ],
        monitor: view.monitor,
        checkedAt: '2026-12-06 08:45',
      },
    ],
  ]

  const mockAssets = {
    codexChibi: 'file:///codex-chibi.webp',
    geminiChibi: 'file:///gemini-chibi.webp',
    deepseekChibi: 'file:///deepseek-chibi.webp',
    openaiLogo: 'file:///logo-openai.svg',
    geminiLogo: 'file:///logo-gemini.svg',
    deepseekLogo: 'file:///logo-deepseek.svg',
  }

  for (const theme of ['sakura', 'starlight', 'clarity', 'obsidian']) {
    for (const [name, data] of tplCases) {
      const src = fs.readFileSync(path.join(HTML_DIR, `${name}.html`), 'utf8')
      const html = template.render(src, { cssHref: 'file:///common.css', assets: mockAssets, theme, renderScale: 1.4, ...data })
      assert.ok(html.includes('id="container"'), `${name} (${theme}) 缺少 #container`)
      assert.ok(html.includes(`data-theme="${theme}"`), `${name} 缺少主题标记`)
    }
  }

  assert.match(buildGeminiHistoryText({ items: historyItems, page: 1, totalPages: 1, totalCount: 4, filterLabel: '全部' }), /feed\.xml/)
  assert.match(buildGeminiDetailText(historyItems[0]), /公告原文/)
})
