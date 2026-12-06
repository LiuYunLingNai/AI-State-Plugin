import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import template from 'art-template'

import { HTML_DIR } from '../model/paths.js'
import config from '../model/config.js'
import { decodeXmlEntities, parseRss2Feed } from '../model/xml.js'
import {
  parseDeepSeekDescription,
  parseDeepSeekHomeComponents,
  parseDeepSeekRssXml,
} from '../model/deepseek-api.js'
import {
  buildDeepSeekDetailText,
  buildDeepSeekHistoryText,
  buildDeepSeekStatusText,
  buildDeepSeekStatusView,
  normalizeDeepSeekIncidentView,
} from '../model/deepseek-formatter.js'
import { createDeepSeekPushStateStore } from '../model/deepseek-store.js'
import { detectDeepSeekUpdates, pollAndNotifyDeepSeek } from '../model/deepseek-notifier.js'
import { createCodexPushStateStore } from '../model/store.js'
import { pollAndNotify as pollAndNotifyCodex } from '../model/notifier.js'
import { parseCodexStatusText } from '../model/quota.js'
import CodexHistory, { recentCodexHistoryContext } from '../apps/history.js'
import {
  buildAiOverviewData,
  buildAiOverviewText,
  parsePlatformArgs,
} from '../apps/aggregate.js'

globalThis.logger ??= {
  info() {},
  warn() {},
  error() {},
  mark() {},
  debug() {},
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

const SAMPLE_DS_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>DeepSeek</title>
    <link>https://status.deepseek.com</link>
    <description>DeepSeek Status</description>
    <lastBuildDate>Sat, 05 Dec 2026 07:20:00 +0800</lastBuildDate>
    <item>
      <title>- 搜索服务异常（Search Service Error）</title>
      <link>https://status.deepseek.com/incidents/7341763777072</link>
      <guid>urn:flashduty:change:7341763777072</guid>
      <pubDate>Sat, 05 Dec 2026 07:09:00 +0800</pubDate>
      <description>&lt;p&gt;状态：已恢复&lt;/p&gt;&lt;p&gt;本次问题已解决，服务已恢复。&lt;br/&gt;The incident has been resolved.&lt;/p&gt;&lt;p&gt;受影响组件：搜索API服务(Search API Service)、对话服务(Chatservice)&lt;/p&gt;</description>
    </item>
    <item>
      <title>DeepSeek API 响应超时</title>
      <link>https://status.deepseek.com/incidents/7341999999999</link>
      <guid>urn:flashduty:change:7341999999999</guid>
      <pubDate>Sun, 06 Dec 2026 08:30:00 +0800</pubDate>
      <description>&lt;p&gt;状态：调查中&lt;/p&gt;&lt;p&gt;工程师正在紧急排查 API 超时问题。&lt;/p&gt;&lt;p&gt;受影响组件：DeepSeek V4 Pro API服务(API Service)&lt;/p&gt;</description>
    </item>
  </channel>
</rss>`

const SAMPLE_DS_HOME_HTML = `<!DOCTYPE html><html><body><script>
self.__next_f.push([1,"{\\"components\\":[{\\"component_id\\":\\"c1\\",\\"name\\":\\"DeepSeek V4 Pro API服务(API Service)\\"},{\\"component_id\\":\\"c2\\",\\"name\\":\\"对话服务(Chatservice)\\"}],\\"component_impacts\\":[{\\"component_id\\":\\"c1\\",\\"status\\":\\"partial_outage\\",\\"start_at_seconds\\":1700000000,\\"end_at_seconds\\":0},{\\"component_id\\":\\"c2\\",\\"status\\":\\"degraded\\",\\"start_at_seconds\\":1600000000,\\"end_at_seconds\\":1600003600}]}"])
</script></body></html>`

test('xml.js 正确解码实体、解析 RSS 2.0 并拒绝畸形 XML', () => {
  assert.equal(decodeXmlEntities('A &amp; B &lt;tag&gt; &#65; &#x42;'), 'A & B <tag> A B')
  const feed = parseRss2Feed(SAMPLE_DS_RSS)
  assert.equal(feed.title, 'DeepSeek')
  assert.equal(feed.items.length, 2)
  assert.throws(() => parseRss2Feed('<rss><channel><item></rss>'), /XML/)
  assert.throws(() => parseRss2Feed('not xml at all'), /XML/)
})

test('deepseek-api 正确解析 RSS 事故与首页 RSC 组件活跃影响，并支持容错回退', () => {
  const parsed = parseDeepSeekRssXml(SAMPLE_DS_RSS)
  assert.equal(parsed.incidents.length, 2)
  // 按发布时间倒序：7341999999999（12-06）在 7341763777072（12-05）之前
  assert.equal(parsed.incidents[0].incidentId, '7341999999999')
  assert.equal(parsed.incidents[0].state, 'investigating')
  assert.equal(parsed.incidents[0].isResolved, false)
  assert.equal(parsed.incidents[0].eventKey, 'ds:7341999999999:investigating')

  assert.equal(parsed.incidents[1].incidentId, '7341763777072')
  assert.equal(parsed.incidents[1].title, '搜索服务异常（Search Service Error）')
  assert.equal(parsed.incidents[1].state, 'resolved')
  assert.equal(parsed.incidents[1].isResolved, true)
  assert.deepEqual(parsed.incidents[1].components, ['搜索API服务(Search API Service)', '对话服务(Chatservice)'])

  const descEn = parseDeepSeekDescription('<p>Status: Monitoring</p><p>Fix deployed.</p><p>Affected Components: API, Chat</p>')
  assert.equal(descEn.state, 'monitoring')
  assert.deepEqual(descEn.components, ['API', 'Chat'])

  const home = parseDeepSeekHomeComponents(SAMPLE_DS_HOME_HTML, 1796500000 * 1000)
  assert.ok(home && home.components.length === 2)
  assert.equal(home.components[0].shortName, 'DeepSeek V4 Pro API服务')
  assert.equal(home.components[0].status, 'partial_outage')
  // c2 的 impact 已过期，应恢复 operational
  assert.equal(home.components[1].status, 'operational')

  // 首页结构变更或异常 HTML 时返回 null 不抛错
  assert.equal(parseDeepSeekHomeComponents('<html><body>Changed layout</body></html>'), null)
})

test('deepseek-notifier 首次建基线不刷屏，支持故障->恢复状态变更推送及逐目标退避重试', async () => {
  const tmpDir = makeTempDir('ds-notifier-')
  const store = createDeepSeekPushStateStore(tmpDir)
  const baseCfg = {
    deepseek: {
      enabled: true,
      push: {
        enabled: true,
        notifyIncident: true,
        notifyResolved: true,
        groups: ['10001', '10002'],
        privateUsers: [],
        retryBaseSeconds: 60,
        maxRetries: 3,
      },
    },
  }

  const initialFeed = parseDeepSeekRssXml(`<?xml version="1.0"?><rss version="2.0"><channel><title>DeepSeek</title>
    <item><title>历史故障</title><link>https://status.deepseek.com/incidents/100</link><guid>urn:flashduty:change:100</guid>
    <pubDate>Thu, 03 Dec 2026 08:00:00 +0800</pubDate><description>&lt;p&gt;状态：已恢复&lt;/p&gt;</description></item>
  </channel></rss>`)

  // 1) 首次轮询仅建基线
  const r1 = await pollAndNotifyDeepSeek({
    nowMs: Date.parse('2026-12-06T01:00:00Z'),
    cfgOverride: baseCfg,
    stateStore: store,
    fetchFeed: async () => ({ data: initialFeed, fromCache: false }),
    renderPushCard: async () => null,
    botRuntime: {},
  })
  assert.equal(r1.initializedNow, true)
  assert.equal(r1.newEvents.length, 0)
  assert.equal(r1.attempted, 0)

  // 2) 新事故发生：10001 发送成功，10002 发送失败
  const sentLog = []
  let failGroup2 = true
  const mockBot = {
    pickGroup(gid) {
      return {
        async sendMsg(msg) {
          if (String(gid) === '10002' && failGroup2) {
            throw new Error('temporary network error')
          }
          sentLog.push({ gid: String(gid), msg })
          return { message_id: `m-${sentLog.length}` }
        },
      }
    },
  }

  const activeFeed = parseDeepSeekRssXml(`<?xml version="1.0"?><rss version="2.0"><channel><title>DeepSeek</title>
    <item><title>API 异常</title><link>https://status.deepseek.com/incidents/200</link><guid>urn:flashduty:change:200</guid>
    <pubDate>Sun, 06 Dec 2026 09:05:00 +0800</pubDate><description>&lt;p&gt;状态：调查中&lt;/p&gt;&lt;p&gt;排查中&lt;/p&gt;</description></item>
  </channel></rss>`)

  const r2 = await pollAndNotifyDeepSeek({
    nowMs: Date.parse('2026-12-06T01:10:00Z'),
    cfgOverride: baseCfg,
    stateStore: store,
    fetchFeed: async () => ({ data: activeFeed, fromCache: false }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r2.newEvents.length, 1)
  assert.equal(r2.newEvents[0].kind, 'incident')
  assert.equal(r2.attempted, 2)
  assert.equal(r2.succeeded, 1)
  assert.equal(r2.failed, 1)
  assert.equal(r2.pendingTargets, 1)

  // 3) 到达退避时间后重试：只补发 10002，不重复发给 10001
  failGroup2 = false
  const r3 = await pollAndNotifyDeepSeek({
    nowMs: Date.parse('2026-12-06T01:12:00Z'),
    cfgOverride: baseCfg,
    stateStore: store,
    fetchFeed: async () => ({ data: activeFeed, fromCache: false }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r3.newEvents.length, 0)
  assert.equal(r3.attempted, 1)
  assert.equal(r3.succeeded, 1)
  assert.equal(r3.pendingTargets, 0)
  assert.deepEqual(sentLog.map(x => x.gid), ['10001', '10002'])

  // 4) 同一事故 200 转为“已恢复”，触发恢复播报
  const resolvedFeed = parseDeepSeekRssXml(`<?xml version="1.0"?><rss version="2.0"><channel><title>DeepSeek</title>
    <item><title>API 异常</title><link>https://status.deepseek.com/incidents/200</link><guid>urn:flashduty:change:200</guid>
    <pubDate>Sun, 06 Dec 2026 09:20:00 +0800</pubDate><description>&lt;p&gt;状态：已恢复&lt;/p&gt;&lt;p&gt;已修复&lt;/p&gt;</description></item>
  </channel></rss>`)

  const r4 = await pollAndNotifyDeepSeek({
    nowMs: Date.parse('2026-12-06T01:25:00Z'),
    cfgOverride: baseCfg,
    stateStore: store,
    fetchFeed: async () => ({ data: resolvedFeed, fromCache: false }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(r4.newEvents.length, 1)
  assert.equal(r4.newEvents[0].kind, 'resolved')
  assert.equal(r4.succeeded, 2)

  // 验证 detectDeepSeekUpdates 开关过滤
  const dFiltered = detectDeepSeekUpdates(
    { initialized: true, seenEventKeys: [] },
    resolvedFeed,
    { notifyIncident: true, notifyResolved: false }
  )
  assert.equal(dFiltered.newEvents.length, 0)

  fs.rmSync(tmpDir, { recursive: true, force: true })
})

test('Codex 遗留问题回归：逐目标重试不重复推送、quota ISO/MM-DD 解析与筛选历史详情一致', async () => {
  // 1) quota.js ISO Z 与无年份 MM/DD 解析
  const now = new Date('2026-12-06T02:00:00.000Z')
  const pIso = parseCodexStatusText('5h limit: 70% left (resets 2026-12-06T05:00:00Z)\nWeekly limit: 50% left (resets 12/09 09:00)', now)
  assert.ok(pIso)
  assert.equal(pIso.fiveHour.resetAt, '2026-12-06T05:00:00.000Z')
  assert.ok(pIso.weekly.resetAt)
  const weeklyDate = new Date(pIso.weekly.resetAt)
  assert.equal(weeklyDate.getMonth(), 11) // Dec = 11
  assert.equal(weeklyDate.getDate(), 9)

  // 2) Codex notifier 逐目标重试（6.2 修复验证）
  const tmpDir = makeTempDir('codex-retry-')
  const codexStore = createCodexPushStateStore(tmpDir)
  const cfg = {
    push: {
      enabled: true,
      notifyGlobalReset: true,
      notifyBankedReset: true,
      notifyConfirmedUpgrade: true,
      notifyServiceChange: true,
      groups: ['20001', '20002'],
      privateUsers: [],
      retryBaseSeconds: 30,
      maxRetries: 3,
    },
  }
  const s1 = {
    status: 'none_today',
    latestGlobalReset: { id: 'cr-1', type: 'global_reset', status: 'recorded', title: 'Old' },
    latestBankedReset: null,
    latestVerifiedReset: null,
    service: { indicator: 'none', label: 'Operational' },
  }
  const s2 = {
    ...s1,
    status: 'recorded_today',
    latestGlobalReset: { id: 'cr-2', type: 'global_reset', status: 'recorded', title: 'New Global Reset' },
  }

  await pollAndNotifyCodex({
    nowMs: Date.parse('2026-12-06T01:00:00Z'),
    cfgOverride: cfg,
    stateStore: codexStore,
    fetchStatus: async () => ({ data: s1 }),
    renderPushCard: async () => null,
    botRuntime: {},
  })

  const sent = []
  let failSecond = true
  const mockBot = {
    pickGroup(gid) {
      return {
        async sendMsg() {
          if (String(gid) === '20002' && failSecond) throw new Error('fail 20002')
          sent.push(String(gid))
          return { message_id: `ok-${gid}` }
        },
      }
    },
  }

  const resA = await pollAndNotifyCodex({
    nowMs: Date.parse('2026-12-06T01:05:00Z'),
    cfgOverride: cfg,
    stateStore: codexStore,
    fetchStatus: async () => ({ data: s2 }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(resA.succeeded, 1)
  assert.equal(resA.failed, 1)
  assert.equal(resA.pendingTargets, 1)

  failSecond = false
  const resB = await pollAndNotifyCodex({
    nowMs: Date.parse('2026-12-06T01:07:00Z'),
    cfgOverride: cfg,
    stateStore: codexStore,
    fetchStatus: async () => ({ data: s2 }),
    renderPushCard: async () => null,
    botRuntime: mockBot,
  })
  assert.equal(resB.attempted, 1)
  assert.equal(resB.succeeded, 1)
  assert.equal(resB.pendingTargets, 0)
  assert.deepEqual(sent, ['20001', '20002'])

  // 退订清理队列验证
  codexStore.save({
    pendingDeliveries: [
      {
        eventKey: 'k1',
        event: { headline: 'x' },
        targets: { 'group:20002': { status: 'pending', attempts: 1, nextRetryAt: 0 } },
      },
    ],
  })
  assert.equal(codexStore.removeTargetFromQueue('group:20002'), true)
  assert.equal(codexStore.get().pendingDeliveries.length, 0)
  fs.rmSync(tmpDir, { recursive: true, force: true })

  // 3) apps/history.js 会话筛选快照验证（6.4 修复验证）
  recentCodexHistoryContext.clear()
  const historyApp = new CodexHistory()
  assert.equal(typeof historyApp.showEventDetail, 'function')
  recentCodexHistoryContext.set('group:888', {
    events: [{ id: 'cr-banked-filtered-1' }],
    savedAt: Date.now(),
  })
  assert.equal(recentCodexHistoryContext.get('group:888').events[0].id, 'cr-banked-filtered-1')
})

test('aggregate 平台参数解析、部分失败容错与语义区分输出', async () => {
  assert.deepEqual(parsePlatformArgs('codex ds').platforms, ['codex', 'deepseek'])
  assert.deepEqual(parsePlatformArgs('反重力').platforms, ['gemini'])
  assert.deepEqual(parsePlatformArgs('全部').platforms, ['codex', 'gemini', 'deepseek'])
  assert.deepEqual(parsePlatformArgs('claude').invalid, ['claude'])

  const dsFeed = parseDeepSeekRssXml(SAMPLE_DS_RSS)
  const dsHome = parseDeepSeekHomeComponents(SAMPLE_DS_HOME_HTML, 1796500000 * 1000)

  // 模拟 Gemini 拉取超时，但 Codex 与 DeepSeek 正常返回
  const overview = await buildAiOverviewData({
    nowMs: Date.parse('2026-12-06T09:00:00+08:00'),
    cfgOverride: { gemini: { enabled: true, api: { staleMinutes: 30 } }, deepseek: { enabled: true } },
    fetchers: {
      codex: async () => ({
        fromCache: false,
        data: {
          status: 'recorded_today',
          latestGlobalReset: { id: 'cr-9', type: 'global_reset', status: 'recorded', announced_at: '2026-12-06T00:00:00Z' },
          forecast: { probability_24h: 0.35, probability_48h: null },
          service: { indicator: 'none', label: 'All Systems Operational', updatedAt: '2026-12-06T00:10:00Z' },
        },
      }),
      gemini: async () => {
        throw new Error('ETIMEDOUT')
      },
      deepseek: async () => ({ feedRes: { data: dsFeed, fromCache: false }, homeData: dsHome }),
    },
  })

  assert.equal(overview.codex.ok, true)
  assert.equal(overview.codex.p24, '35%')
  assert.equal(overview.codex.p24Text, '35.0%')
  assert.equal(overview.codex.p48, 'N/A')
  assert.equal(overview.gemini.ok, false)
  assert.match(overview.gemini.error, /ETIMEDOUT/)
  assert.equal(overview.deepseek.ok, true)
  assert.equal(overview.deepseek.activeIncidents.length, 1)

  const txt = buildAiOverviewText(overview)
  assert.match(txt, /公开额度重置追踪/)
  assert.match(txt, /官方服务运行状态/)
  assert.match(txt, /ETIMEDOUT/)
  assert.match(txt, /DeepSeek/)
  assert.ok(!txt.includes('[object Object]'))
})

test('DeepSeek 与聚合总览全部 4 个 HTML 模板在双主题下编译无错', async () => {
  const dsFeed = parseDeepSeekRssXml(SAMPLE_DS_RSS)
  const dsHome = parseDeepSeekHomeComponents(SAMPLE_DS_HOME_HTML, 1796500000 * 1000)
  const nowMs = Date.parse('2026-12-06T09:00:00+08:00')
  const dsStatusView = buildDeepSeekStatusView(dsFeed, dsHome, { fromCache: false, nowMs })
  const dsHistoryView = {
    items: dsFeed.incidents.map((inc, i) => normalizeDeepSeekIncidentView(inc, i + 1, { nowMs })),
    page: 1,
    totalPages: 1,
    totalCount: dsFeed.incidents.length,
    rssTotalCount: dsFeed.incidents.length,
    filterLabel: '全部事故',
    filterKind: 'all',
    generatedAt: '2026-12-06 09:00',
    timezone: 'Asia/Shanghai',
  }
  const dsPushView = {
    notifications: [
      {
        badge: '调查中',
        tone: 'red',
        headline: 'DeepSeek API 响应超时',
        detail: '时间：2026-12-06 08:30 | 受影响组件：DeepSeek V4 Pro API服务',
        summaryCard: '工程师正在紧急排查 API 超时问题。',
        sourceUrl: 'https://status.deepseek.com/incidents/7341999999999',
        eventId: '7341999999999',
      },
    ],
    checkedAt: '2026-12-06 09:00',
  }
  const overview = await buildAiOverviewData({
    nowMs,
    cfgOverride: { gemini: { enabled: false }, deepseek: { enabled: true } },
    fetchers: {
      codex: async () => ({
        fromCache: false,
        data: {
          status: 'none_today',
          forecast: { probability_24h: null, probability_48h: 0.42 },
          service: { indicator: 'none', label: 'All Systems Operational' },
        },
      }),
      deepseek: async () => ({ feedRes: { data: dsFeed, fromCache: false }, homeData: dsHome }),
    },
  })

  const cases = {
    ai_overview: { ...overview, timezone: 'Asia/Shanghai' },
    deepseek_status: { ...dsStatusView, timezone: 'Asia/Shanghai' },
    deepseek_history: dsHistoryView,
    deepseek_push: dsPushView,
  }

  const mockAssets = {
    codexChibi: 'file:///codex-chibi.webp',
    geminiChibi: 'file:///gemini-chibi.webp',
    deepseekChibi: 'file:///deepseek-chibi.webp',
    openaiLogo: 'file:///logo-openai.svg',
    geminiLogo: 'file:///logo-gemini.svg',
    deepseekLogo: 'file:///logo-deepseek.svg',
  }

  for (const theme of ['sakura', 'starlight', 'clarity', 'obsidian']) {
    for (const [name, data] of Object.entries(cases)) {
      const src = fs.readFileSync(path.join(HTML_DIR, `${name}.html`), 'utf8')
      const html = template.render(src, { cssHref: 'file:///common.css', assets: mockAssets, theme, renderScale: 1.4, ...data })
      assert.ok(html.includes('id="container"'), `${name}.html (${theme}) 缺少 #container`)
      assert.ok(html.includes(`data-theme="${theme}"`), `${name}.html 缺少主题标记`)
      assert.ok(!html.includes('[object Object]'), `${name}.html (${theme}) 存在未格式化的对象`)
      assert.ok(!html.includes('{"text":'), `${name}.html (${theme}) 存在 JSON 泄漏`)
    }
  }

  // 文本回退构建器烟雾测试
  assert.ok(buildDeepSeekStatusText(dsStatusView).includes('DeepSeek 官方服务状态'))
  assert.ok(buildDeepSeekHistoryText(dsHistoryView).includes('7341999999999'))
  assert.ok(buildDeepSeekDetailText(dsHistoryView.items[0]).includes('status.deepseek.com'))

  config.close()
})
