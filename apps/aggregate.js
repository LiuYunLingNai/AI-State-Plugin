import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getStatus as getCodexStatus } from '../model/api.js'
import {
  formatProbability,
  formatRelativeAge,
  formatTime,
  getServiceMeta,
  getStatusMeta,
  normalizeEventView,
} from '../model/formatter.js'
import { pushStateStore } from '../model/store.js'
import { getPushTargets as getCodexPushTargets, pollAndNotify as pollAndNotifyCodex } from '../model/notifier.js'
import { getGeminiHealth, getGeminiStatus } from '../model/gemini-api.js'
import { buildGeminiStatusView } from '../model/gemini-formatter.js'
import geminiPushStateStore from '../model/gemini-store.js'
import { getGeminiPushTargets, pollAndNotifyGemini } from '../model/gemini-notifier.js'
import { getDeepSeekComponents, getDeepSeekFeed } from '../model/deepseek-api.js'
import { buildDeepSeekStatusView } from '../model/deepseek-formatter.js'
import deepSeekPushStateStore from '../model/deepseek-store.js'
import { getDeepSeekPushTargets, pollAndNotifyDeepSeek } from '../model/deepseek-notifier.js'
import { countPendingTargets } from '../model/delivery.js'
import { replyCard } from '../model/render.js'

const ALL_PLATFORMS = ['codex', 'gemini', 'deepseek']

const PLATFORM_LABELS = {
  codex: 'Codex Reset',
  gemini: 'Gemini Reset',
  deepseek: 'DeepSeek 服务状态',
}

/**
 * 解析 #ai订阅 / #ai关闭推送 / #ai立即检查 的平台参数
 * @param {string} rawArgs
 * @param {{ defaultPlatforms?: string[] }} options
 */
export function parsePlatformArgs(rawArgs = '', { defaultPlatforms = ALL_PLATFORMS } = {}) {
  const trimmed = String(rawArgs || '').trim()
  if (!trimmed) {
    return { platforms: [...defaultPlatforms], invalid: [], explicitAll: false }
  }

  const tokens = trimmed.split(/[\s,，、/+]+/).filter(Boolean)
  const selected = new Set()
  const invalid = []
  let explicitAll = false

  for (const tok of tokens) {
    const low = tok.toLowerCase()
    if (/^(?:全部|所有|all)$/.test(low)) {
      explicitAll = true
      for (const p of defaultPlatforms) selected.add(p)
    } else if (/^(?:codex|cx|openai)$/.test(low)) {
      selected.add('codex')
    } else if (/^(?:gemini|gm|反重力|antigravity)$/.test(low)) {
      selected.add('gemini')
    } else if (/^(?:deepseek|ds)$/.test(low)) {
      selected.add('deepseek')
    } else {
      invalid.push(tok)
    }
  }

  return {
    platforms: ALL_PLATFORMS.filter(p => selected.has(p)),
    invalid,
    explicitAll,
  }
}

/**
 * 并行拉取并组装三平台聚合总览视图数据（任一数据源失败不影响其他平台正常呈现）
 */
export async function buildAiOverviewData({
  force = false,
  cfgOverride = null,
  nowMs = Date.now(),
  fetchers = {},
} = {}) {
  const cfg = cfgOverride || config.get()
  const geminiEnabled = cfg.gemini?.enabled !== false
  const deepseekEnabled = cfg.deepseek?.enabled !== false

  const loadCodex = fetchers.codex || (() => getCodexStatus({ force }))
  const loadGemini = fetchers.gemini || (async () => {
    const [statusRes, healthRes] = await Promise.all([
      getGeminiStatus({ force }),
      getGeminiHealth({ force: false }).catch(() => ({ data: null })),
    ])
    return { statusRes, healthData: healthRes?.data || null }
  })
  const loadDeepSeek = fetchers.deepseek || (async () => {
    const [feedRes, compRes] = await Promise.all([
      getDeepSeekFeed({ force }),
      getDeepSeekComponents({ force }).catch(() => ({ data: null })),
    ])
    return { feedRes, homeData: compRes?.data || null }
  })

  const [codexRes, geminiRes, deepseekRes] = await Promise.allSettled([
    loadCodex(),
    geminiEnabled ? loadGemini() : Promise.resolve({ disabled: true }),
    deepseekEnabled ? loadDeepSeek() : Promise.resolve({ disabled: true }),
  ])

  // 1) Codex + OpenAI Service Status
  let codex = { enabled: true, ok: false, error: null }
  let openaiService = { ok: false, label: '暂未获取', tone: 'slate', rawLabel: '', updatedAtText: '未知' }
  if (codexRes.status === 'fulfilled' && codexRes.value?.data) {
    const data = codexRes.value.data
    const statusMeta = getStatusMeta(data.status)
    const serviceMeta = getServiceMeta(data.service)
    const globalEv = normalizeEventView(data.latestGlobalReset)
    const bankedEv = normalizeEventView(data.latestBankedReset)
    const p24Obj = formatProbability(data.forecast?.probability_24h)
    const p48Obj = formatProbability(data.forecast?.probability_48h)
    const globalTimeIso = data.latestGlobalReset?.announced_at || data.latestGlobalReset?.effective_at || data.latestGlobalReset?.retrieved_at
    const globalEvRel = data.latestGlobalReset?.time_precision === 'day'
      ? ''
      : formatRelativeAge(globalTimeIso, nowMs)
    codex = {
      enabled: true,
      ok: true,
      error: null,
      statusCode: data.status || 'unknown',
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      statusDesc: statusMeta.desc,
      p24: p24Obj.shortText,
      p24Text: p24Obj.text,
      p48: p48Obj.shortText,
      p48Text: p48Obj.text,
      globalEv,
      globalEvRel,
      bankedEv,
      lastCheckedRel: formatRelativeAge(data.lastChecked, nowMs),
      fromCache: Boolean(codexRes.value.fromCache),
    }
    openaiService = {
      ok: true,
      label: serviceMeta.label,
      tone: serviceMeta.tone,
      rawLabel: serviceMeta.rawLabel,
      updatedAtText: formatTime(data.service?.updatedAt),
    }
  } else if (codexRes.status === 'rejected') {
    codex = { enabled: true, ok: false, error: codexRes.reason?.message || '请求失败' }
  } else {
    codex = { enabled: true, ok: false, error: '接口未返回有效数据' }
  }

  // 2) Gemini Reset
  let gemini = { enabled: geminiEnabled, ok: false, error: null }
  if (!geminiEnabled) {
    gemini = { enabled: false, ok: false, error: '模块已在配置中关闭' }
  } else if (geminiRes.status === 'fulfilled' && geminiRes.value?.statusRes?.data) {
    const view = buildGeminiStatusView(
      geminiRes.value.statusRes.data,
      geminiRes.value.healthData || null,
      {
        fromCache: Boolean(geminiRes.value.statusRes.fromCache),
        staleMinutes: cfg.gemini?.api?.staleMinutes,
        nowMs,
      }
    )
    const shortHeadline = view.lastReset?.number
      ? `第 ${view.lastReset.number} 次公开重置`
      : view.headline
    gemini = {
      enabled: true,
      ok: true,
      error: null,
      shortHeadline,
      ...view,
    }
  } else if (geminiRes.status === 'rejected') {
    gemini = { enabled: true, ok: false, error: geminiRes.reason?.message || '请求失败' }
  } else {
    gemini = { enabled: true, ok: false, error: '接口未返回有效数据' }
  }

  // 3) DeepSeek Official Service Status
  let deepseek = { enabled: deepseekEnabled, ok: false, error: null }
  if (!deepseekEnabled) {
    deepseek = { enabled: false, ok: false, error: '模块已在配置中关闭' }
  } else if (deepseekRes.status === 'fulfilled' && deepseekRes.value?.feedRes?.data) {
    const view = buildDeepSeekStatusView(
      deepseekRes.value.feedRes.data,
      deepseekRes.value.homeData || null,
      {
        fromCache: Boolean(deepseekRes.value.feedRes.fromCache),
        nowMs,
      }
    )
    deepseek = {
      enabled: true,
      ok: true,
      error: null,
      ...view,
    }
  } else if (deepseekRes.status === 'rejected') {
    deepseek = { enabled: true, ok: false, error: deepseekRes.reason?.message || '请求失败' }
  } else {
    deepseek = { enabled: true, ok: false, error: 'RSS 未返回有效数据' }
  }

  return {
    codex,
    openaiService,
    gemini,
    deepseek,
    renderedAt: formatTime(new Date(nowMs).toISOString()),
  }
}

export function buildAiOverviewText(overview) {
  const lines = ['【AI 额度重置与官方服务状态总览】']

  lines.push('\n▸ 一、公开额度重置追踪（非个人账户额度）')
  if (overview.codex.ok) {
    const c = overview.codex
    lines.push(`• Codex Reset：${c.statusLabel}（24h 概率 ${c.p24Text} / 48h ${c.p48Text}）`)
    if (c.globalEv) lines.push(`  最近全局重置：${c.globalEv.timeText}${c.globalEvRel ? `（${c.globalEvRel}）` : ''}`)
  } else {
    lines.push(`• Codex Reset：获取失败（${overview.codex.error}）`)
  }

  if (!overview.gemini.enabled) {
    lines.push('• Gemini Reset：模块已关闭')
  } else if (overview.gemini.ok) {
    const g = overview.gemini
    lines.push(`• Gemini Reset：${g.headline}（追踪源：${g.monitor?.label || '未知'}）`)
    if (g.lastReset) {
      const gapPart = g.stats?.medianGap ? ` | 历史中位间隔：${g.stats.medianGap}` : ''
      lines.push(`  最近重置：${g.lastReset.postedAtText}${g.lastReset.postedAtRel ? `（${g.lastReset.postedAtRel}）` : ''}${gapPart}`)
    }
    if (Array.isArray(g.pendingPromises) && g.pendingPromises.length > 0) {
      lines.push(`  待兑现预告（${g.pendingPromises.length} 条）：${g.pendingPromises[0].title}`)
    }
  } else {
    lines.push(`• Gemini Reset：获取失败（${overview.gemini.error}）`)
  }

  lines.push('\n▸ 二、官方服务运行状态（可用性与故障）')
  if (overview.openaiService.ok) {
    lines.push(`• OpenAI 服务：${overview.openaiService.label}（${overview.openaiService.rawLabel}）`)
  } else {
    lines.push('• OpenAI 服务：暂未获取')
  }

  if (!overview.deepseek.enabled) {
    lines.push('• DeepSeek 服务：模块已关闭')
  } else if (overview.deepseek.ok) {
    const d = overview.deepseek
    const compPart = d.componentTotalCount > 0 ? `，组件 ${d.componentOnlineCount}/${d.componentTotalCount} 正常` : ''
    lines.push(`• DeepSeek 服务：${d.overallLabel}${compPart}`)
    if (d.activeIncidents.length > 0) {
      lines.push(`  当前异常：[${d.activeIncidents[0].statusLabel}] ${d.activeIncidents[0].title}`)
    } else if (d.latestIncident) {
      lines.push(`  最近记录：[${d.latestIncident.statusLabel}] ${d.latestIncident.title}（${d.latestIncident.publishedAtRel || d.latestIncident.publishedAtText}）`)
    }
  } else {
    lines.push(`• DeepSeek 服务：获取失败（${overview.deepseek.error}）`)
  }

  lines.push('\n单平台详情：#codex / #gemini / #ds | 统一推送管理：#ai订阅 / #ai推送状态 / #ai帮助')
  return lines.join('\n')
}

const AI_HELP_GROUPS = [
  {
    title: '三平台聚合总览与统一推送',
    badge: 'UNIFIED',
    items: [
      { cmd: '#ai状态 / #模型状态', alias: '#ai总览、可加「刷新」', desc: '一图总览 Codex & Gemini 公开重置追踪 + OpenAI & DeepSeek 官方服务可用性' },
      { cmd: '#ai订阅 [平台...]', alias: '#ai开启推送，支持 codex / gemini / deepseek / 全部', desc: '一键订阅本群全部已启用平台，或按需指定如「#ai订阅 codex ds」（各平台仍独立存储）' },
      { cmd: '#ai关闭推送 [平台...]', alias: '#ai取消订阅，不带参数默认全关', desc: '一键退订指定平台或全部平台的本群推送，并同步清理对应重试队列' },
      { cmd: '#ai推送状态', alias: '#ai订阅状态', desc: '合并查看 Codex / Gemini / DeepSeek 三平台的开关、订阅数、待重试队列与最近检查时间' },
      { cmd: '#ai立即检查 [平台]', alias: '仅机器人主人', desc: '一键触发所有已启用平台（或指定平台）的即时轮询与重试' },
      { cmd: '#ai更新 / #ai强制更新', alias: '#ai更新日志、兼容 #codex更新', desc: '主人拉取 AI-State-Plugin 最新代码或查看近期提交更新日志' },
    ],
  },
  {
    title: 'Codex Reset（额度重置 + 预测 + 个人 /status）',
    badge: 'CODEX',
    items: [
      { cmd: '#codex / #codex历史 / #codex详情', alias: '#cx、#今日重置、#codex预测、#codex线索', desc: '查看 Codex 公开重置详情、24/48h 概率模型及原始公告证据' },
      { cmd: '#codex额度 / #codex我的额度', alias: '#codex计算、#codex清除额度', desc: '解析并本地记录个人 5h 与周额度倒计时，测算耗尽与降幅预算' },
      { cmd: '#codex帮助 / #codex更新', alias: '#cx帮助、#cx更新', desc: '查看 Codex 完整指令菜单，或由主人拉取插件最新代码' },
    ],
  },
  {
    title: 'Gemini Reset（Google Antigravity 公开重置）',
    badge: 'GEMINI',
    items: [
      { cmd: '#gemini / #gemini历史 / #gemini详情', alias: '#gm、#反重力状态', desc: '查看公开重置公告、待兑现预告、历史间隔统计与 RSS 原帖（不做概率预测）' },
      { cmd: '#gemini订阅 / #gemini帮助', alias: '#gm订阅、#gemini关闭推送', desc: '独立开关 Gemini 推送或查看 Gemini 模块完整指令' },
    ],
  },
  {
    title: 'DeepSeek 官方服务状态与事故播报',
    badge: 'DEEPSEEK',
    items: [
      { cmd: '#ds / #ds历史 / #ds详情', alias: '#deepseek、#ds状态、#ds事故', desc: '查看 7 个官方核心服务组件状态、当前进行中异常及历史故障详情' },
      { cmd: '#ds订阅 / #ds帮助', alias: '#deepseek订阅、#ds关闭推送', desc: '独立开关 DeepSeek 故障与恢复播报，或查看 DeepSeek 模块完整指令' },
    ],
  },
]

function buildAiHelpText() {
  const lines = ['【AI 状态与重置聚合插件 · 统一指令帮助】']
  for (const g of AI_HELP_GROUPS) {
    lines.push(`\n▸ ${g.title}`)
    for (const item of g.items) {
      lines.push(`  ${item.cmd}（${item.alias}）`)
      lines.push(`    ${item.desc}`)
    }
  }
  lines.push('\n语义区分：Codex 与 Gemini 为公开额度重置公告（非个人额度）；DeepSeek 与 OpenAI 为官方服务可用性状态。')
  return lines.join('\n')
}

export default class AiAggregateApp extends plugin {
  constructor() {
    super({
      name: 'AI状态聚合-总览与统一订阅',
      dsc: '聚合查询 Codex / Gemini 公开重置与 OpenAI / DeepSeek 官方服务状态，并统一管理三平台群订阅',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:状态|总览|重置|状态总览|status|overview)|ai状态总览)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showOverview',
        },
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:开启推送|订阅|开启订阅)|(?:开启|订阅)ai推送)(?:\s+(.*))?$/i,
          fnc: 'enableGroupPush',
        },
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:关闭推送|取消订阅|关闭订阅)|(?:关闭|取消)ai推送)(?:\s+(.*))?$/i,
          fnc: 'disableGroupPush',
        },
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:推送状态|订阅状态)|ai订阅列表)$/i,
          fnc: 'showPushStatus',
        },
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:立即检查|检查推送|手动检查|测试推送))(?:\s+(.*))?$/i,
          fnc: 'manualCheck',
          permission: 'master',
        },
        {
          reg: /^#?(?:(?:ai|模型)\s*(?:帮助|菜单|help))$/i,
          fnc: 'showHelp',
        },
      ],
    })
  }

  hasGroupAdminPermission(e) {
    if (e.isMaster) return true
    const role = e.sender?.role
    return role === 'owner' || role === 'admin'
  }

  async showOverview(e) {
    const raw = (e.msg || '').trim()
    const force = /(?:刷新|强制|refresh)$/i.test(raw)
    try {
      const overview = await buildAiOverviewData({ force })
      await replyCard(e, 'ai_overview', overview, buildAiOverviewText(overview))
    } catch (err) {
      await e.reply(`获取 AI 聚合状态失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async enableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在需要接收播报的群聊中发送 #ai订阅（可附加 codex / gemini / deepseek / 全部）。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以管理本群 AI 状态推送订阅。')
      return true
    }

    const match = (e.msg || '').trim().match(/^#?(?:(?:ai|模型)\s*(?:开启推送|订阅|开启订阅)|(?:开启|订阅)ai推送)(?:\s+(.*))?$/i)
    const curCfg = config.get()
    const enabledDefaults = [
      'codex',
      ...(curCfg.gemini?.enabled !== false ? ['gemini'] : []),
      ...(curCfg.deepseek?.enabled !== false ? ['deepseek'] : []),
    ]
    const parsed = parsePlatformArgs(match?.[1] || '', { defaultPlatforms: enabledDefaults })
    if (parsed.invalid.length > 0 || !parsed.platforms.length) {
      await e.reply(
        `未识别的平台参数：${parsed.invalid.join('、') || '空'}。\n可选平台：codex、gemini、deepseek、全部（例如：#ai订阅 codex ds）`
      )
      return true
    }

    const gid = String(e.group_id)
    const patch = {}
    const subscribedNames = []
    const warnings = []

    if (parsed.platforms.includes('codex')) {
      const list = curCfg.push?.groups || []
      patch.push = { groups: list.includes(gid) ? list : [...list, gid] }
      pushStateStore.rememberGroupBot(gid, e.self_id)
      subscribedNames.push(PLATFORM_LABELS.codex)
      if (!curCfg.push?.enabled) {
        warnings.push('⚠ Codex 全局轮询推送（push.enabled）当前已关闭')
      }
    }

    if (parsed.platforms.includes('gemini')) {
      const list = curCfg.gemini?.push?.groups || []
      patch.gemini = { push: { groups: list.includes(gid) ? list : [...list, gid] } }
      geminiPushStateStore.rememberGroupBot(gid, e.self_id)
      subscribedNames.push(PLATFORM_LABELS.gemini)
      if (!curCfg.gemini?.enabled) {
        warnings.push('⚠ Gemini 模块总开关（gemini.enabled）当前已关闭')
      } else if (!curCfg.gemini?.push?.enabled) {
        warnings.push('⚠ Gemini 全局轮询推送（gemini.push.enabled）当前已关闭')
      }
    }

    if (parsed.platforms.includes('deepseek')) {
      const list = curCfg.deepseek?.push?.groups || []
      patch.deepseek = { push: { groups: list.includes(gid) ? list : [...list, gid] } }
      deepSeekPushStateStore.rememberGroupBot(gid, e.self_id)
      subscribedNames.push(PLATFORM_LABELS.deepseek)
      if (!curCfg.deepseek?.enabled) {
        warnings.push('⚠ DeepSeek 模块总开关（deepseek.enabled）当前已关闭')
      } else if (!curCfg.deepseek?.push?.enabled) {
        warnings.push('⚠ DeepSeek 全局轮询推送（deepseek.push.enabled）当前已关闭')
      }
    }

    const savedCfg = config.save(patch)

    // 静默补建尚未初始化平台的基线，避免首次推送补发历史事件
    if (parsed.platforms.includes('codex') && !pushStateStore.get().initialized) {
      pollAndNotifyCodex({ force: false, manual: true }).catch(() => {})
    }
    if (parsed.platforms.includes('gemini') && savedCfg.gemini?.enabled && !geminiPushStateStore.get().initialized) {
      pollAndNotifyGemini({ force: false, manual: true }).catch(() => {})
    }
    if (parsed.platforms.includes('deepseek') && savedCfg.deepseek?.enabled && !deepSeekPushStateStore.get().initialized) {
      pollAndNotifyDeepSeek({ force: false, manual: true }).catch(() => {})
    }

    const lines = [
      `已为本群开启以下平台订阅（已同步写入配置文件，各平台独立存储）：`,
      `• ${subscribedNames.join('、')}`,
      ...warnings,
      '发送 #ai推送状态 查看汇总，发送 #ai关闭推送 [平台] 可按需退订。',
    ]
    await e.reply(lines.join('\n'), Boolean(savedCfg.display.replyQuote))
    return true
  }

  async disableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在群聊中使用 #ai关闭推送 [平台] 关闭本群推送。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以关闭本群 AI 状态推送。')
      return true
    }

    const match = (e.msg || '').trim().match(/^#?(?:(?:ai|模型)\s*(?:关闭推送|取消订阅|关闭订阅)|(?:关闭|取消)ai推送)(?:\s+(.*))?$/i)
    const parsed = parsePlatformArgs(match?.[1] || '', { defaultPlatforms: ALL_PLATFORMS })
    if (parsed.invalid.length > 0 || !parsed.platforms.length) {
      await e.reply(
        `未识别的平台参数：${parsed.invalid.join('、') || '空'}。\n可选平台：codex、gemini、deepseek、全部（不带参数默认关闭全部）`
      )
      return true
    }

    const gid = String(e.group_id)
    const targetKey = `group:${gid}`
    const curCfg = config.get()
    const patch = {}
    const removedNames = []

    if (parsed.platforms.includes('codex')) {
      patch.push = { groups: (curCfg.push?.groups || []).filter(id => String(id) !== gid) }
      pushStateStore.removeTargetFromQueue(targetKey)
      removedNames.push(PLATFORM_LABELS.codex)
    }
    if (parsed.platforms.includes('gemini')) {
      patch.gemini = { push: { groups: (curCfg.gemini?.push?.groups || []).filter(id => String(id) !== gid) } }
      geminiPushStateStore.removeTargetFromQueue(targetKey)
      removedNames.push(PLATFORM_LABELS.gemini)
    }
    if (parsed.platforms.includes('deepseek')) {
      patch.deepseek = { push: { groups: (curCfg.deepseek?.push?.groups || []).filter(id => String(id) !== gid) } }
      deepSeekPushStateStore.removeTargetFromQueue(targetKey)
      removedNames.push(PLATFORM_LABELS.deepseek)
    }

    const savedCfg = config.save(patch)
    await e.reply(
      `已关闭本群以下平台推送并清理待重试队列：${removedNames.join('、')}。`,
      Boolean(savedCfg.display.replyQuote)
    )
    return true
  }

  async showPushStatus(e) {
    const cfg = config.get()
    const gid = e.isGroup ? String(e.group_id) : null

    const codexState = pushStateStore.get()
    const codexTargets = getCodexPushTargets(cfg, pushStateStore)
    const codexPending = countPendingTargets(codexState.pendingDeliveries, cfg.push?.maxRetries || 5)

    const geminiState = geminiPushStateStore.get()
    const geminiTargets = getGeminiPushTargets(cfg, geminiPushStateStore)
    const geminiPending = countPendingTargets(geminiState.pendingDeliveries, cfg.gemini?.push?.maxRetries || 5)

    const dsState = deepSeekPushStateStore.get()
    const dsTargets = getDeepSeekPushTargets(cfg, deepSeekPushStateStore)
    const dsPending = countPendingTargets(dsState.pendingDeliveries, cfg.deepseek?.push?.maxRetries || 5)

    const fmtGroupFlag = groups => (gid ? ` | 本群：${(groups || []).includes(gid) ? '已订阅' : '未订阅'}` : '')

    const lines = [
      '【AI 三平台推送状态汇总】',
      '',
      `1) Codex Reset`,
      `   轮询开关：${cfg.push?.enabled ? '开' : '关'} | Cron：${cfg.push?.cron} | 订阅：${codexTargets.groups.length} 群 / ${codexTargets.privateUsers.length} 私聊${fmtGroupFlag(cfg.push?.groups)}`,
      `   上次检查：${codexState.lastPollAt ? formatTime(codexState.lastPollAt) : '尚未运行'} | 待重试：${codexPending}`,
      '',
      `2) Gemini Reset`,
      `   模块/轮询：${cfg.gemini?.enabled ? '开' : '关'}/${cfg.gemini?.push?.enabled ? '开' : '关'} | Cron：${cfg.gemini?.push?.cron} | 订阅：${geminiTargets.groups.length} 群 / ${geminiTargets.privateUsers.length} 私聊${fmtGroupFlag(cfg.gemini?.push?.groups)}`,
      `   上次检查：${geminiState.lastPollAt ? formatTime(geminiState.lastPollAt) : '尚未运行'} | 待重试：${geminiPending}`,
      '',
      `3) DeepSeek 官方服务状态`,
      `   模块/轮询：${cfg.deepseek?.enabled ? '开' : '关'}/${cfg.deepseek?.push?.enabled ? '开' : '关'} | Cron：${cfg.deepseek?.push?.cron} | 订阅：${dsTargets.groups.length} 群 / ${dsTargets.privateUsers.length} 私聊${fmtGroupFlag(cfg.deepseek?.push?.groups)}`,
      `   上次检查：${dsState.lastPollAt ? formatTime(dsState.lastPollAt) : '尚未运行'} | 待重试：${dsPending}`,
      '',
      '快捷操作：#ai订阅 [codex|gemini|deepseek|全部] · #ai关闭推送 [平台]',
    ]
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async manualCheck(e) {
    if (!e.isMaster) {
      await e.reply('只有机器人主人可以手动触发统一检查。')
      return true
    }
    const match = (e.msg || '').trim().match(/^#?(?:(?:ai|模型)\s*(?:立即检查|检查推送|手动检查|测试推送))(?:\s+(.*))?$/i)
    const cfg = config.get()
    const enabledDefaults = [
      'codex',
      ...(cfg.gemini?.enabled !== false ? ['gemini'] : []),
      ...(cfg.deepseek?.enabled !== false ? ['deepseek'] : []),
    ]
    const parsed = parsePlatformArgs(match?.[1] || '', { defaultPlatforms: enabledDefaults })
    if (parsed.invalid.length > 0 || !parsed.platforms.length) {
      await e.reply(`未识别的平台参数：${parsed.invalid.join('、') || '空'}。可选：codex / gemini / deepseek / 全部`)
      return true
    }

    const lines = ['【AI 统一手动检查结果】']
    const tasks = parsed.platforms.map(async p => {
      try {
        if (p === 'codex') {
          const r = await pollAndNotifyCodex({ force: true, manual: true })
          if (r.skipped) return `• Codex：跳过（${r.reason}）`
          if (r.initializedNow) return '• Codex：已完成首次基线初始化'
          return `• Codex：新增 ${r.notifications.length} 条，发送成功 ${r.succeeded}/${r.attempted}，待重试 ${r.pendingTargets}`
        }
        if (p === 'gemini') {
          const r = await pollAndNotifyGemini({ force: true, manual: true })
          if (r.skipped) return `• Gemini：跳过（${r.reason}）`
          if (r.initializedNow) return '• Gemini：已完成首次基线初始化'
          return `• Gemini：新增 ${r.newEvents.length} 条，发送成功 ${r.succeeded}/${r.attempted}，待重试 ${r.pendingTargets}`
        }
        const r = await pollAndNotifyDeepSeek({ force: true, manual: true })
        if (r.skipped) return `• DeepSeek：跳过（${r.reason}）`
        if (r.initializedNow) return '• DeepSeek：已完成首次基线初始化'
        return `• DeepSeek：新增 ${r.newEvents.length} 条，发送成功 ${r.succeeded}/${r.attempted}，待重试 ${r.pendingTargets}`
      } catch (err) {
        return `• ${PLATFORM_LABELS[p]}：失败（${err.message}）`
      }
    })

    const results = await Promise.all(tasks)
    lines.push(...results)
    await e.reply(lines.join('\n'))
    return true
  }

  async showHelp(e) {
    const cfg = config.get()
    await replyCard(
      e,
      'help',
      {
        title: 'AI 状态与重置聚合 · 指令总览',
        subtitle: 'Codex Reset · Gemini Reset · DeepSeek 官方服务状态 · 统一查询与分平台独立订阅',
        groups: AI_HELP_GROUPS,
        lang: cfg.api.lang,
        cacheSeconds: cfg.api.cacheSeconds,
        cron: `Codex ${cfg.push.cron}`,
        renderedAt: formatTime(new Date().toISOString()),
      },
      buildAiHelpText()
    )
    return true
  }
}
