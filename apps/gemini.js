import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getGeminiFeed, getGeminiHealth, getGeminiStatus } from '../model/gemini-api.js'
import geminiPushStateStore from '../model/gemini-store.js'
import {
  buildGeminiDetailText,
  buildGeminiHistoryText,
  buildGeminiStatusText,
  buildGeminiStatusView,
  normalizeGeminiRssItemView,
} from '../model/gemini-formatter.js'
import { getGeminiPushTargets, pollAndNotifyGemini } from '../model/gemini-notifier.js'
import { formatTime } from '../model/formatter.js'
import { replyCard } from '../model/render.js'
import { PLUGIN_NAME } from '../model/paths.js'

// 按会话（群或私聊）保存最近一次历史查询的有序快照，确保 #gemini详情 <序号> 与筛选结果 100% 一致
const recentHistoryContext = new Map()
const MAX_HISTORY_CONTEXTS = 100

function getSessionKey(e) {
  return e.isGroup ? `group:${e.group_id}` : `user:${e.user_id}`
}

function saveHistoryContext(e, items) {
  const key = getSessionKey(e)
  if (recentHistoryContext.size >= MAX_HISTORY_CONTEXTS && !recentHistoryContext.has(key)) {
    const oldestKey = recentHistoryContext.keys().next().value
    if (oldestKey) recentHistoryContext.delete(oldestKey)
  }
  recentHistoryContext.set(key, { items, savedAt: Date.now() })
}

function parseGeminiHistoryArgs(rawArgs = '') {
  const tokens = String(rawArgs).trim().split(/\s+/).filter(Boolean)
  let kind = ''
  let filterLabel = '全部分类'
  let page = 1
  let force = false

  for (const tok of tokens) {
    const low = tok.toLowerCase()
    if (/^(?:刷新|强制|refresh)$/.test(low)) {
      force = true
    } else if (/^(?:重置|reset|confirmed)$/.test(low)) {
      kind = 'reset'
      filterLabel = '仅已确认重置'
    } else if (/^(?:预告|promise|promised)$/.test(low)) {
      kind = 'promise'
      filterLabel = '仅重置预告'
    } else if (/^(?:额度|调整|limit|limit_change)$/.test(low)) {
      kind = 'limit_change'
      filterLabel = '仅额度调整'
    } else if (/^(?:全部|all)$/.test(low)) {
      kind = ''
      filterLabel = '全部分类'
    } else if (/^\d+$/.test(low)) {
      page = Math.max(1, Number(low))
    }
  }
  return { kind, filterLabel, page, force }
}

const GEMINI_HELP_GROUPS = [
  {
    title: 'Gemini Reset 状态与事件查询',
    badge: 'GEMINIRESET',
    items: [
      { cmd: '#gemini / #gemini状态', alias: '#gm、#gm状态、#反重力状态、可加「刷新」', desc: '查看最新公开重置公告、待兑现预告、历史间隔统计与数据源监控状态（不代表个人额度，不做概率预测）' },
      { cmd: '#gemini历史 [类型] [页码]', alias: '#gm历史、#反重力历史', desc: '分页查看 RSS 近期事件，支持筛选「重置 / 预告 / 额度 / 全部」，如 #gemini历史 重置 2' },
      { cmd: '#gemini详情 <序号或ID>', alias: '#gm详情、#gemini事件', desc: '查看单条 RSS 事件的完整英文原文、作者与来源链接（序号严格对应最近一次筛选列表）' },
    ],
  },
  {
    title: 'Gemini 独立群推送管理',
    badge: 'PUSH',
    items: [
      { cmd: '#gemini订阅 / #gemini关闭推送', alias: '#gm订阅、#gemini开启推送、#gemini取消订阅', desc: '群主/管理员/主人开关本群 Gemini 自动播报（与 Codex 订阅完全隔离，同步写入配置文件）' },
      { cmd: '#gemini推送状态', alias: '#gm推送状态', desc: '查看 Gemini 总开关、轮询频率、本群订阅状态、待重试队列及最近发送结果' },
      { cmd: '#gemini立即检查', alias: '#gm立即检查（仅机器人主人）', desc: '手动触发一次 Gemini 状态/RSS 轮询与到期失败重试' },
    ],
  },
]

function buildGeminiHelpText() {
  const lines = ['【Gemini Reset 模块指令帮助】']
  for (const g of GEMINI_HELP_GROUPS) {
    lines.push(`\n▸ ${g.title}`)
    for (const item of g.items) {
      lines.push(`  ${item.cmd}（${item.alias}）`)
      lines.push(`    ${item.desc}`)
    }
  }
  lines.push('\n说明：数据来自 https://geminireset.com 公开公告与 RSS，不代表个人账户额度状态，也不提供重置概率预测。')
  lines.push('发送 #codex帮助 可查看 Codex Reset 相关指令。')
  return lines.join('\n')
}

export default class GeminiResetApp extends plugin {
  constructor() {
    const cfg = config.get()
    super({
      name: 'GeminiReset-重置追踪',
      dsc: '查询 Google Antigravity Gemini 公开重置公告、RSS 近期事件与独立群订阅推送',
      event: 'message',
      priority: 500,
      task: {
        name: 'GeminiReset定时轮询推送',
        cron: cfg.gemini?.push?.cron || '17 */12 * * * *',
        fnc: () => this.runScheduledPoll(),
        log: false,
      },
      rule: [
        {
          reg: /^#(?:gemini|gm)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:状态|今日|重置|总览|status|today|latest)|反重力(?:重置)?状态)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:历史|事件列表|history|feed)|反重力(?:重置)?历史)(?:\s+(.*))?$/i,
          fnc: 'showHistory',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:详情|事件|证据|detail|event)|反重力详情)\s+(\S+)$/i,
          fnc: 'showDetail',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:开启推送|订阅|开启订阅)|开启(?:gemini|gm)推送|订阅(?:gemini|gm))$/i,
          fnc: 'enableGroupPush',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:关闭推送|取消订阅|关闭订阅)|关闭(?:gemini|gm)推送|取消订阅(?:gemini|gm))$/i,
          fnc: 'disableGroupPush',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:推送状态|订阅状态)|(?:gemini|gm)订阅列表)$/i,
          fnc: 'showPushStatus',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:立即检查|检查推送|手动检查|测试推送))$/i,
          fnc: 'manualCheck',
          permission: 'master',
        },
        {
          reg: /^#?(?:(?:gemini|gm)\s*(?:帮助|菜单|help)|反重力帮助)$/i,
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

  ensureGeminiEnabled(e) {
    const cfg = config.get()
    if (!cfg.gemini?.enabled) {
      e.reply('Gemini Reset 模块当前已在配置中关闭，可在锅巴面板或 config.yaml 中开启。', Boolean(cfg.display.replyQuote))
      return false
    }
    return true
  }

  async runScheduledPoll() {
    try {
      const res = await pollAndNotifyGemini({ force: false, manual: false })
      if (res.initializedNow) {
        globalThis.logger?.info?.(`[${PLUGIN_NAME}] Gemini 定时轮询已建立初始基线，后续新公告将自动播报`)
      }
    } catch (err) {
      globalThis.logger?.warn?.(`[${PLUGIN_NAME}] Gemini 定时轮询失败：${err.message}`)
    }
  }

  async showStatus(e) {
    if (!this.ensureGeminiEnabled(e)) return true
    const raw = (e.msg || '').trim()
    const force = /(?:刷新|强制|refresh)$/i.test(raw)
    try {
      const [statusRes, healthRes] = await Promise.all([
        getGeminiStatus({ force }),
        getGeminiHealth({ force: false }).catch(() => ({ data: null })),
      ])
      const cfg = config.get()
      const view = buildGeminiStatusView(statusRes.data, healthRes?.data || null, {
        fromCache: statusRes.fromCache,
        staleMinutes: cfg.gemini?.api?.staleMinutes,
      })
      await replyCard(e, 'gemini_status', view, buildGeminiStatusText(view))
    } catch (err) {
      await e.reply(`获取 Gemini Reset 状态失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showHistory(e) {
    if (!this.ensureGeminiEnabled(e)) return true
    const match = (e.msg || '').trim().match(/^#?(?:(?:gemini|gm)\s*(?:历史|事件列表|history|feed)|反重力(?:重置)?历史)(?:\s+(.*))?$/i)
    const { kind, filterLabel, page, force } = parseGeminiHistoryArgs(match?.[1] || '')
    try {
      const cfg = config.get()
      const { data: feed, fromCache } = await getGeminiFeed({ force })
      const allItems = Array.isArray(feed?.items) ? feed.items : []
      const filtered = kind ? allItems.filter(it => it.kind === kind) : allItems

      // 保存本次筛选后的有序列表，保证后续 #gemini详情 <序号> 与展示一致
      saveHistoryContext(e, filtered)

      const pageSize = cfg.display.historyPageSize || 8
      const totalCount = filtered.length
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
      const safePage = Math.min(page, totalPages)
      const start = (safePage - 1) * pageSize
      const pageItems = filtered
        .slice(start, start + pageSize)
        .map((it, idx) => normalizeGeminiRssItemView(it, start + idx + 1))

      const viewData = {
        items: pageItems,
        page: safePage,
        totalPages,
        totalCount,
        rssTotalCount: allItems.length,
        filterLabel,
        filterKind: kind || 'all',
        lastBuildDateText: feed?.lastBuildDate ? formatTime(feed.lastBuildDate) : '未知',
        fromCache,
        generatedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'gemini_history', viewData, buildGeminiHistoryText(viewData))
    } catch (err) {
      await e.reply(`获取 Gemini Reset 近期事件失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showDetail(e) {
    if (!this.ensureGeminiEnabled(e)) return true
    const match = (e.msg || '').trim().match(/^#?(?:(?:gemini|gm)\s*(?:详情|事件|证据|detail|event)|反重力详情)\s+(\S+)$/i)
    const target = (match?.[1] || '').trim()
    if (!target) {
      await e.reply('请提供事件序号或标识，例如：#gemini详情 1 或 #gemini详情 2026-12-05')
      return true
    }

    try {
      let matchedRaw = null
      if (/^\d{1,3}$/.test(target)) {
        const idx = Number(target)
        const ctx = recentHistoryContext.get(getSessionKey(e))
        let list = ctx?.items
        if (!Array.isArray(list) || !list.length) {
          const { data: feed } = await getGeminiFeed()
          list = Array.isArray(feed?.items) ? feed.items : []
        }
        if (idx < 1 || idx > list.length) {
          await e.reply(`未找到第 #${idx} 条事件（当前列表共 ${list.length} 条）。`)
          return true
        }
        matchedRaw = list[idx - 1]
      } else {
        const { data: feed } = await getGeminiFeed()
        const list = Array.isArray(feed?.items) ? feed.items : []
        const low = target.toLowerCase()
        matchedRaw = list.find(
          it =>
            String(it.eventId || '').toLowerCase() === low ||
            String(it.sourceId || '').toLowerCase() === low ||
            String(it.guid || '').toLowerCase() === low ||
            String(it.eventKey || '').toLowerCase() === low
        )
      }

      if (!matchedRaw) {
        await e.reply(`未在当前 RSS 事件列表中找到标识为 ${target} 的记录。`)
        return true
      }

      const itemView = normalizeGeminiRssItemView(matchedRaw)
      // 完整原文详情直接以纯文字清晰返回，避免长原帖在图片中被截断
      await e.reply(buildGeminiDetailText(itemView), Boolean(config.get().display.replyQuote))
    } catch (err) {
      await e.reply(`获取 Gemini 事件详情失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async enableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在需要接收播报的群聊中发送 #gemini订阅；私聊推送可在配置文件或锅巴面板设置。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以开启本群 Gemini Reset 推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentCfg = config.get()
    const currentGroups = currentCfg.gemini?.push?.groups || []
    const nextGroups = currentGroups.includes(gid) ? currentGroups : [...currentGroups, gid]
    const cfg = config.save({ gemini: { push: { groups: nextGroups } } })
    geminiPushStateStore.rememberGroupBot(gid, e.self_id)

    // 首次建基线静默初始化，避免下次推送补发历史事件
    const state = geminiPushStateStore.get()
    if (!state.initialized && cfg.gemini?.enabled) {
      pollAndNotifyGemini({ force: false, manual: true }).catch(() => {})
    }

    const warnings = []
    if (!cfg.gemini?.enabled) {
      warnings.push('⚠ 注意：当前 Gemini 模块总开关（gemini.enabled）已关闭，本群暂不会收到推送。')
    } else if (!cfg.gemini?.push?.enabled) {
      warnings.push('⚠ 注意：本群已加入订阅列表，但全局 Gemini 轮询推送（gemini.push.enabled）当前已关闭，需在锅巴面板或配置文件开启后才会自动播报。')
    }

    const lines = [
      '已开启本群 Gemini Reset 订阅（已同步写入配置文件，与 Codex 订阅独立）。',
      `轮询规则：${cfg.gemini.push.cron}`,
      ...warnings,
      '发送 #gemini关闭推送 可随时取消订阅。',
    ]
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async disableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在群聊中使用该指令关闭本群 Gemini 推送。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以关闭本群 Gemini Reset 推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentGroups = config.get().gemini?.push?.groups || []
    const nextGroups = currentGroups.filter(id => String(id) !== gid)
    const cfg = config.save({ gemini: { push: { groups: nextGroups } } })
    geminiPushStateStore.removeTargetFromQueue(`group:${gid}`)

    await e.reply(
      '已关闭本群 Gemini Reset 自动推送（已从配置文件移除并清理本群待发送队列）。',
      Boolean(cfg.display.replyQuote)
    )
    return true
  }

  async showPushStatus(e) {
    const cfg = config.get()
    const gCfg = cfg.gemini || {}
    const gPush = gCfg.push || {}
    const state = geminiPushStateStore.get()
    const targets = getGeminiPushTargets(cfg, geminiPushStateStore)
    const pendingCount = (state.pendingDeliveries || []).reduce((acc, item) => {
      return acc + Object.values(item.targets || {}).filter(t => t?.status !== 'sent').length
    }, 0)

    const lines = [
      '【Gemini Reset 推送状态】',
      `模块开关：${gCfg.enabled ? '已开启' : '已关闭'} | 轮询推送开关：${gPush.enabled ? '已开启' : '已关闭'}`,
      `轮询频率：${gPush.cron}`,
      `已订阅群数：${targets.groups.length} 个 | 私聊目标：${targets.privateUsers.length} 个`,
    ]
    if (e.isGroup) {
      const enabled = (gPush.groups || []).includes(String(e.group_id))
      lines.push(`本群状态：${enabled ? '已订阅' : '未订阅'}${enabled && (!gCfg.enabled || !gPush.enabled) ? '（全局开关未开启）' : ''}`)
    }
    lines.push(
      `推送项：重置(${gPush.notifyReset ? '开' : '关'}) / 预告(${gPush.notifyPromise ? '开' : '关'}) / 额度调整(${gPush.notifyLimitChange ? '开' : '关'}) / 数据源监控(${gPush.notifyMonitorChange ? '开' : '关'})`
    )
    lines.push(`上次检查：${state.lastPollAt ? formatTime(state.lastPollAt) : '尚未运行'}${state.lastSuccessPollAt ? `（上次成功：${formatTime(state.lastSuccessPollAt)}）` : ''}`)
    if (state.lastPollError) {
      lines.push(`最近错误：${state.lastPollError}`)
    }
    lines.push(`待重试目标数：${pendingCount}`)
    if (state.lastDeliverySummary) {
      const s = state.lastDeliverySummary
      lines.push(
        `最近发送（${formatTime(s.at)}）：尝试 ${s.attempted}，成功 ${s.succeeded}，失败 ${s.failed}`
      )
    }
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async manualCheck(e) {
    if (!e.isMaster) {
      await e.reply('只有机器人主人可以手动触发 Gemini 检查。')
      return true
    }
    const cfg = config.get()
    if (!cfg.gemini?.enabled) {
      await e.reply('Gemini Reset 模块已关闭，请先开启 gemini.enabled。')
      return true
    }
    try {
      const res = await pollAndNotifyGemini({ force: true, manual: true })
      if (res.skipped) {
        await e.reply(`本次 Gemini 检查已跳过（原因：${res.reason}）。`)
        return true
      }
      if (res.initializedNow) {
        await e.reply('已完成 Gemini 首次基线初始化（当前状态与近期 RSS 已记录，未补发历史消息）。')
        return true
      }
      const lines = [
        `Gemini 检查完成：新增事件 ${res.newEvents.length} 条，数据源状态：${res.monitor?.label || '未知'}。`,
      ]
      if (res.attempted > 0) {
        lines.push(`发送结果：尝试 ${res.attempted} 个目标，成功 ${res.succeeded}，失败 ${res.failed}。`)
      } else if (res.newEvents.length > 0) {
        lines.push('当前未配置任何 Gemini 推送目标（或处于重试退避期）。')
      } else {
        lines.push('暂未发现新的重置、预告或额度调整公告。')
      }
      if (res.pendingTargets > 0) {
        lines.push(`队列中仍有 ${res.pendingTargets} 个失败目标待按退避时间重试。`)
      }
      await e.reply(lines.join('\n'))
    } catch (err) {
      await e.reply(`Gemini 手动检查失败：${err.message}`)
    }
    return true
  }

  async showHelp(e) {
    const cfg = config.get()
    await replyCard(
      e,
      'help',
      {
        title: 'Gemini Reset 指令说明',
        subtitle: '数据来源 geminireset.com · 与 Codex 订阅独立 · 不代表个人账户额度',
        groups: GEMINI_HELP_GROUPS,
        lang: 'en/zh',
        cacheSeconds: cfg.gemini?.api?.cacheSeconds || 60,
        cron: cfg.gemini?.push?.cron || '17 */12 * * * *',
        renderedAt: formatTime(new Date().toISOString()),
      },
      buildGeminiHelpText()
    )
    return true
  }
}

export { recentHistoryContext, parseGeminiHistoryArgs }
