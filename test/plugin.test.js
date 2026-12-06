import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import template from 'art-template'
import { HTML_DIR, PLUGIN_NAME } from '../model/paths.js'
import config from '../model/config.js'
import {
  buildEventText,
  buildForecastText,
  buildHistoryText,
  buildSignalsText,
  buildStatusText,
  formatBrier,
  formatProbability,
  formatTime,
  getConfidenceLabel,
  getServiceMeta,
  getStatusMeta,
  normalizeEventView,
} from '../model/formatter.js'
import {
  buildQuotaReport,
  calculateBudget,
  parseCodexStatusText,
} from '../model/quota.js'
import { detectPushNotifications } from '../model/notifier.js'
import { supportGuoba } from '../guoba.support.js'

// 提供最小 logger 以便脱离云崽启动也可加载插件
globalThis.logger ??= {
  info() {},
  warn() {},
  error() {},
  mark() {},
  debug() {},
}

test('入口 index.js 正确加载全部 10 个 apps 且正则合法', async () => {
  const { apps } = await import('../index.js')
  const keys = Object.keys(apps).sort()
  assert.deepEqual(keys, ['aggregate', 'deepseek', 'forecast', 'gemini', 'help', 'history', 'quota', 'status', 'subscribe', 'update'])

  for (const [key, AppClass] of Object.entries(apps)) {
    const instance = new AppClass()
    assert.ok(Array.isArray(instance.rule) && instance.rule.length > 0, `${key} 缺少 rule`)
    for (const r of instance.rule) {
      assert.equal(typeof instance[r.fnc], 'function', `${key}.${r.fnc} 应为函数`)
      assert.ok(r.reg instanceof RegExp && r.reg.ignoreCase, `${key}.${r.fnc} 正则应为带 /i 的 RegExp`)
    }
  }

  // 验证中英文大小写与别名匹配无冲突
  const instances = Object.entries(apps).map(([key, Cls]) => [key, new Cls()])
  const matchCmd = msg => {
    const hits = []
    for (const [key, inst] of instances) {
      for (const r of inst.rule) {
        if (r.reg.test(msg)) hits.push(`${key}.${r.fnc}`)
      }
    }
    return hits
  }

  assert.deepEqual(matchCmd('#Codex'), ['status.showStatus'])
  assert.deepEqual(matchCmd('#CX状态 刷新'), ['status.showStatus'])
  assert.deepEqual(matchCmd('#今日重置'), ['status.showStatus'])
  assert.deepEqual(matchCmd('#codex历史 全局 2'), ['history.showHistory'])
  assert.deepEqual(matchCmd('#重置详情 1'), ['history.showEventDetail'])
  assert.deepEqual(matchCmd('#CX预测'), ['forecast.showForecast'])
  assert.deepEqual(matchCmd('#codex线索 5'), ['forecast.showSignals'])
  assert.deepEqual(matchCmd('#codex我的额度'), ['quota.showMyQuota'])
  assert.deepEqual(matchCmd('#codex额度 5h 78% 18:45\nWeekly 42% 3d'), ['quota.parseAndSaveQuota'])
  assert.deepEqual(matchCmd('#codex计算 42 3.5 17.5'), ['quota.calcDailyBudget'])
  assert.deepEqual(matchCmd('#codex订阅'), ['subscribe.enableGroupPush'])
  assert.deepEqual(matchCmd('#codex更新'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#CX强制更新'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#codex更新日志'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#CODEX帮助'), ['help.showHelp'])

  // 验证 Gemini 新增指令匹配无冲突，且不影响旧 Codex 指令
  assert.deepEqual(matchCmd('#gemini'), ['gemini.showStatus'])
  assert.deepEqual(matchCmd('#GM状态 刷新'), ['gemini.showStatus'])
  assert.deepEqual(matchCmd('#反重力状态'), ['gemini.showStatus'])
  assert.deepEqual(matchCmd('#gemini历史 重置 2'), ['gemini.showHistory'])
  assert.deepEqual(matchCmd('#gm详情 1'), ['gemini.showDetail'])
  assert.deepEqual(matchCmd('#gemini订阅'), ['gemini.enableGroupPush'])
  assert.deepEqual(matchCmd('#gemini关闭推送'), ['gemini.disableGroupPush'])
  assert.deepEqual(matchCmd('#gm推送状态'), ['gemini.showPushStatus'])
  assert.deepEqual(matchCmd('#gemini立即检查'), ['gemini.manualCheck'])
  assert.deepEqual(matchCmd('#gemini帮助'), ['gemini.showHelp'])
  // 裸词不误触发
  assert.deepEqual(matchCmd('gemini'), [])
  assert.deepEqual(matchCmd('gm'), [])
  assert.deepEqual(matchCmd('ds'), [])
  assert.deepEqual(matchCmd('deepseek'), [])
  assert.deepEqual(matchCmd('ai'), [])
  assert.deepEqual(matchCmd('#ai 帮我写代码'), [])

  // 验证 DeepSeek 指令无冲突
  assert.deepEqual(matchCmd('#ds'), ['deepseek.showStatus'])
  assert.deepEqual(matchCmd('#DeepSeek 刷新'), ['deepseek.showStatus'])
  assert.deepEqual(matchCmd('#ds状态'), ['deepseek.showStatus'])
  assert.deepEqual(matchCmd('#deepseek历史 异常 2'), ['deepseek.showHistory'])
  assert.deepEqual(matchCmd('#ds详情 1'), ['deepseek.showDetail'])
  assert.deepEqual(matchCmd('#ds订阅'), ['deepseek.enableGroupPush'])
  assert.deepEqual(matchCmd('#deepseek关闭推送'), ['deepseek.disableGroupPush'])
  assert.deepEqual(matchCmd('#ds推送状态'), ['deepseek.showPushStatus'])
  assert.deepEqual(matchCmd('#ds立即检查'), ['deepseek.manualCheck'])
  assert.deepEqual(matchCmd('#ds帮助'), ['deepseek.showHelp'])

  // 验证统一聚合指令无冲突
  assert.deepEqual(matchCmd('#ai状态'), ['aggregate.showOverview'])
  assert.deepEqual(matchCmd('#模型状态 刷新'), ['aggregate.showOverview'])
  assert.deepEqual(matchCmd('#ai总览'), ['aggregate.showOverview'])
  assert.deepEqual(matchCmd('#ai订阅'), ['aggregate.enableGroupPush'])
  assert.deepEqual(matchCmd('#ai订阅 codex ds'), ['aggregate.enableGroupPush'])
  assert.deepEqual(matchCmd('#ai关闭推送 deepseek'), ['aggregate.disableGroupPush'])
  assert.deepEqual(matchCmd('#ai推送状态'), ['aggregate.showPushStatus'])
  assert.deepEqual(matchCmd('#ai立即检查 all'), ['aggregate.manualCheck'])
  assert.deepEqual(matchCmd('#ai帮助'), ['aggregate.showHelp'])
  assert.deepEqual(matchCmd('#ai更新'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#ai强制更新'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#ai更新日志'), ['update.updatePlugin'])
  assert.deepEqual(matchCmd('#aiState更新'), ['update.updatePlugin'])
})

test('锅巴面板支持配置读写与结构完整', () => {
  const guoba = supportGuoba()
  assert.equal(guoba.pluginInfo.name, PLUGIN_NAME)
  assert.equal(PLUGIN_NAME, 'AI-State-Plugin')
  assert.ok(Array.isArray(guoba.configInfo.schemas) && guoba.configInfo.schemas.length >= 30)
  const fields = new Set(guoba.configInfo.schemas.map(s => s.field).filter(Boolean))
  assert.ok(fields.has('gemini.enabled'))
  assert.ok(fields.has('gemini.api.baseUrl'))
  assert.ok(fields.has('gemini.push.groups'))
  assert.ok(fields.has('deepseek.enabled'))
  assert.ok(fields.has('deepseek.api.baseUrl'))
  assert.ok(fields.has('deepseek.push.groups'))
  const cfg = guoba.configInfo.getConfigData()
  assert.equal(cfg.api.baseUrl, 'https://codexreset.dev')
  assert.equal(cfg.gemini.api.baseUrl, 'https://geminireset.com')
  assert.equal(cfg.deepseek.api.baseUrl, 'https://status.deepseek.com')
  assert.ok(cfg.api.cacheSeconds >= 30)
})

test('formatter 正确处理 null 概率、未知状态与按日精度', () => {
  const pNull = formatProbability(null)
  assert.equal(pNull.available, false)
  assert.equal(pNull.pct, null)
  assert.match(pNull.text, /暂无可靠概率/)

  const pFrac = formatProbability(0.425)
  assert.equal(pFrac.available, true)
  assert.equal(pFrac.text, '42.5%')

  assert.equal(formatBrier(null), '暂无数据')
  assert.equal(formatBrier(0.12345), '0.1235')

  assert.equal(getStatusMeta('unknown').tone, 'red')
  assert.equal(getStatusMeta('recorded_today').tone, 'amber')
  assert.equal(getStatusMeta('confirmed_today').tone, 'emerald')
  assert.match(formatTime('2026-11-20', { precision: 'day' }), /2026-11-20/)
})

test('quota 解析器支持 Codex CLI /status 多行输出、used 百分比与中文简写', () => {
  const now = new Date('2026-12-03T10:00:00.000Z')

  const cliOut = `
    5h limit:             [████████████████████] 78% left (resets in 2h 15m)
    Weekly limit:         [████████████░░░░░░░░] 42% left (resets Dec 7 09:00 UTC)
  `
  const parsed = parseCodexStatusText(cliOut, now)
  assert.ok(parsed)
  assert.equal(parsed.fiveHour.remainingPct, 78)
  assert.equal(Date.parse(parsed.fiveHour.resetAt) - now.getTime(), (2 * 60 + 15) * 60000)
  assert.equal(parsed.weekly.remainingPct, 42)
  assert.equal(parsed.weekly.resetAt, '2026-12-07T09:00:00.000Z')

  const usedText = '5h limit: 65% used (resets in 90m)\nWeekly limit: 30% used (resets in 3d 12h)'
  const parsedUsed = parseCodexStatusText(usedText, now)
  assert.equal(parsedUsed.fiveHour.remainingPct, 35)
  assert.equal(parsedUsed.weekly.remainingPct, 70)

  const cnShort = '5h 80% 18:45 周 42% 3天14小时'
  const parsedCn = parseCodexStatusText(cnShort, now)
  assert.equal(parsedCn.fiveHour.remainingPct, 80)
  assert.equal(parsedCn.weekly.remainingPct, 42)
  assert.equal(Date.parse(parsedCn.weekly.resetAt) - now.getTime(), (3 * 24 + 14) * 3600000)
})

test('quota 预算计算器正确计算每日预算、耗尽与断档等待时间', () => {
  const b1 = calculateBudget({ remainingPct: 42, remainingHours: 3.5 * 24, dailyUsagePct: 17.5 })
  assert.equal(b1.sustainablePerDay, 12)
  assert.equal(b1.willRunOut, true)
  assert.equal(b1.runoutDays, 2.4)
  assert.ok(b1.reduceByPct > 30 && b1.reduceByPct < 33)
  assert.ok(b1.chart.actualLine)

  const b2 = calculateBudget({ remainingPct: 60, remainingHours: 3 * 24, dailyUsagePct: 15 })
  assert.equal(b2.sustainablePerDay, 20)
  assert.equal(b2.willRunOut, false)
  assert.match(b2.advice, /可持续使用至额度恢复/)
})

test('notifier 首次建基线不刷屏，增量变化精准触发通知且去重', () => {
  const baseStatus = {
    status: 'recorded_today',
    latestGlobalReset: {
      id: 'cr-100',
      type: 'global_reset',
      title: 'Codex 全局额度重置记录',
      status: 'recorded',
      announced_at: '2026-12-03T07:47:17.000Z',
      time_basis: 'announcement',
      source_author: '@thsottiaux',
      evidence_text: 'reset done',
      source_url: 'https://x.com/example/100',
    },
    latestBankedReset: {
      id: 'cr-90',
      type: 'banked_reset',
      title: 'Codex 备用重置发放记录',
      status: 'recorded',
      announced_at: '2026-11-26T07:26:16.000Z',
      time_basis: 'announcement',
    },
    latestVerifiedReset: null,
    service: { indicator: 'none', label: 'All Systems Operational', updatedAt: '2026-12-03T08:00:00Z' },
  }

  // 1) 首次建基线 -> 0 通知
  const r1 = detectPushNotifications({ initialized: false }, baseStatus, config.get().push)
  assert.equal(r1.initializedNow, true)
  assert.equal(r1.notifications.length, 0)

  // 2) 无变化 -> 0 通知
  const r2 = detectPushNotifications(r1.nextState, baseStatus, config.get().push)
  assert.equal(r2.initializedNow, false)
  assert.equal(r2.notifications.length, 0)

  // 3) 出现新全局重置 + 服务降级 -> 2 条通知
  const changed = {
    ...baseStatus,
    status: 'confirmed_today',
    latestGlobalReset: { ...baseStatus.latestGlobalReset, id: 'cr-101', status: 'confirmed' },
    latestVerifiedReset: { ...baseStatus.latestGlobalReset, id: 'cr-101', status: 'confirmed' },
    service: { indicator: 'minor', label: 'Degraded Performance', updatedAt: '2026-12-03T09:00:00Z' },
  }
  const r3 = detectPushNotifications(r2.nextState, changed, config.get().push)
  const kinds = r3.notifications.map(n => n.kind).sort()
  assert.deepEqual(kinds, ['confirmed_upgrade', 'global_reset', 'service_change'])

  // 4) 重复同数据 -> 0 通知（去重有效）
  const r4 = detectPushNotifications(r3.nextState, changed, config.get().push)
  assert.equal(r4.notifications.length, 0)
})

test('全部 8 个 art-template HTML 卡片模板均可无错编译渲染', () => {
  const sampleEv = normalizeEventView({
    id: 'cr-2128395632465576043',
    type: 'global_reset',
    title: 'Codex 全局额度重置记录',
    summary: 'Codex Resets 收录的额度重置公告',
    scope: '以原始公告所述账户为准',
    status: 'recorded',
    announced_at: '2026-12-03T07:47:17.000Z',
    time_precision: 'minute',
    time_basis: 'announcement',
    source_author: '@thsottiaux',
    source_url: 'https://x.com/thsottiaux/status/2128395632465576043',
    evidence_text: 'My dot just confirmed that the reset is done',
    notes: '记录通过公开 API 收录。',
    origin: 'codex_resets',
  }, 1)

  const quotaReport = buildQuotaReport(
    parseCodexStatusText('5h 78% 18:45 周 42% 3天14小时', new Date('2026-12-03T10:00:00Z')),
    { dailyUsagePct: 17.5, now: new Date('2026-12-03T10:00:00Z') }
  )

  const cases = {
    status: {
      statusCode: 'recorded_today',
      statusMeta: getStatusMeta('recorded_today'),
      serviceMeta: getServiceMeta({ indicator: 'none', label: 'All Systems Operational' }),
      serviceUpdatedAt: '2026-12-03 17:00',
      globalEv: sampleEv,
      bankedEv: sampleEv,
      verifiedEv: null,
      forecast: {
        p24: formatProbability(null),
        p48: formatProbability(0.35),
        confidenceLabel: getConfidenceLabel('insufficient'),
        sampleSize: 0,
        modelVersion: 'historical-gap-v1',
        explanation: ['样本不足说明'],
      },
      sources: [{ id: 'codex-resets', name: 'Codex Resets 历史库', statusText: '在线', tone: 'emerald', detail: '已同步 76 条' }],
      recentEvents: [sampleEv],
      totalEvents: 77,
      lastChecked: '2026-12-03 17:45',
      lastCheckedRel: '5 分钟前',
      archiveSyncedAt: '2026-12-03 17:45',
      fromCache: false,
      timezone: 'Asia/Shanghai',
    },
    history: {
      events: [sampleEv],
      page: 1,
      totalPages: 10,
      totalCount: 77,
      filterLabel: '全部类型',
      filterType: 'all',
      coverage: 'partial',
      generatedAt: '2026-12-03 17:50',
      timezone: 'Asia/Shanghai',
    },
    event: {
      ev: sampleEv,
      generatedAt: '2026-12-03 17:50',
      timezone: 'Asia/Shanghai',
    },
    forecast: {
      p24: formatProbability(null),
      p48: formatProbability(null),
      confidence: 'insufficient',
      confidenceLabel: getConfidenceLabel('insufficient'),
      sampleSize: 0,
      modelVersion: 'historical-gap-v1',
      generatedAtApi: '暂无生成时间',
      explanation: ['至少需要 10 次已核验记录'],
      accuracy: { windowDays: 30, samples24: 0, brier24: '暂无数据', samples48: 0, brier48: '暂无数据' },
      fromCache: false,
      renderedAt: '2026-12-03 17:50',
    },
    signals: {
      signals: [{ index: 1, kind: 'GITHUB', title: 'Test Signal', summary: '待核验', url: 'https://github.com/openai/codex/issues/1', detectedAt: '2026-12-03 15:30', detectedRel: '2 小时前' }],
      total: 50,
      renderedAt: '2026-12-03 17:50',
    },
    quota: {
      title: '我的 Codex 个人额度',
      userName: '测试用户',
      fiveHour: { ...quotaReport.fiveHour, resetAtText: '2026-12-03 18:45' },
      weekly: { ...quotaReport.weekly, resetAtText: '2026-12-07 08:00' },
      budget: quotaReport.budget,
      savedAtText: '2026-12-03 18:00',
      renderedAt: '2026-12-03 18:00',
    },
    push: {
      notifications: [{ badge: '新全局重置', tone: 'emerald', headline: '测试播报', detail: '详情', evidence: 'reset done', sourceUrl: 'https://x.com/1', eventId: 'cr-101' }],
      statusMeta: getStatusMeta('confirmed_today'),
      serviceMeta: getServiceMeta({ indicator: 'none', label: 'All Systems Operational' }),
      checkedAt: '2026-12-03 18:00',
    },
    help: {
      groups: [{ title: '状态与历史', badge: 'OPEN API', items: [{ cmd: '#codex状态', alias: '#cx', desc: '查看总览' }] }],
      lang: 'zh',
      cacheSeconds: 60,
      cron: '2 */15 * * * *',
      renderedAt: '2026-12-03 18:00',
    },
  }

  for (const [name, data] of Object.entries(cases)) {
    const file = path.join(HTML_DIR, `${name}.html`)
    const src = fs.readFileSync(file, 'utf8')
    const html = template.render(src, { cssHref: 'file:///common.css', ...data })
    assert.ok(html.includes('id="container"'), `${name}.html 缺少 #container`)
    assert.ok(html.length > 300, `${name}.html 渲染结果异常偏短`)
  }

  // 文本回退构建器烟雾测试
  assert.ok(buildStatusText({ status: 'unknown' }).includes('未知'))
  assert.ok(buildHistoryText({ events: [sampleEv], page: 1, totalPages: 1, totalCount: 1, filterLabel: '全部' }).includes('cr-2128395632465576043'))
  assert.ok(buildEventText(sampleEv).includes('My dot just confirmed'))
  assert.ok(buildForecastText({ probability_24h: null, probability_48h: null }, { window_days: 30 }).includes('暂无可靠概率'))
  assert.ok(buildSignalsText([], 0).includes('暂无公开线索'))

  // 关闭配置监听器避免测试进程悬挂
  config.close()
})
