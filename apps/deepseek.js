import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getDeepSeekComponents, getDeepSeekFeed } from '../model/deepseek-api.js'
import deepSeekPushStateStore from '../model/deepseek-store.js'
import {
  buildDeepSeekDetailText,
  buildDeepSeekHistoryText,
  buildDeepSeekStatusText,
  buildDeepSeekStatusView,
  normalizeDeepSeekIncidentView,
} from '../model/deepseek-formatter.js'
import { getDeepSeekPushTargets, pollAndNotifyDeepSeek } from '../model/deepseek-notifier.js'
import { countPendingTargets } from '../model/delivery.js'
import { formatTime } from '../model/formatter.js'
import { replyCard } from '../model/render.js'
import { PLUGIN_NAME } from '../model/paths.js'

// 按会话保存最近一次事故历史查询快照，确保 #ds详情 <序号> 与当前列表一致
const recentDeepSeekHistoryContext = new Map()
const MAX_HISTORY_CONTEXTS = 100

function getSessionKey(e) {
  return e.isGroup ? `group:${e.group_id}` : `user:${e.user_id}`
}

function saveHistoryContext(e, items) {
  const key = getSessionKey(e)
  if (recentDeepSeekHistoryContext.size >= MAX_HISTORY_CONTEXTS && !recentDeepSeekHistoryContext.has(key)) {
    const oldestKey = recentDeepSeekHistoryContext.keys().next().value
    if (oldestKey) recentDeepSeekHistoryContext.delete(oldestKey)
  }
  recentDeepSeekHistoryContext.set(key, { items, savedAt: Date.now() })
}

export function parseDeepSeekHistoryArgs(rawArgs = '') {
  const tokens = String(rawArgs).trim().split(/\s+/).filter(Boolean)
  let filter = 'all'
  let filterLabel = '全部事故'
  let page = 1
  let force = false

  for (const tok of tokens) {
    const low = tok.toLowerCase()
    if (/^(?:刷新|强制|refresh)$/.test(low)) {
      force = true
    } else if (/^(?:异常|进行中|未恢复|active|open)$/.test(low)) {
      filter = 'active'
      filterLabel = '仅进行中异常'
    } else if (/^(?:恢复|已恢复|resolved)$/.test(low)) {
      filter = 'resolved'
      filterLabel = '仅已恢复事故'
    } else if (/^(?:全部|all)$/.test(low)) {
      filter = 'all'
      filterLabel = '全部事故'
    } else if (/^\d+$/.test(low)) {
      page = Math.max(1, Number(low))
    }
  }
  return { filter, filterLabel, page, force }
}

const DEEPSEEK_HELP_GROUPS = [
  {
    title: 'DeepSeek 官方服务状态与事故查询',
    badge: 'STATUS',
    items: [
      { cmd: '#ds / #ds状态', alias: '#deepseek、#deepseek状态、可加「刷新」', desc: '查看 DeepSeek 官方 7 个核心服务组件运行状态、进行中异常与最近事故记录' },
      { cmd: '#ds历史 [状态] [页码]', alias: '#deepseek历史、#ds事故', desc: '分页查看官方 RSS 事故历史，支持筛选「异常 / 已恢复 / 全部」，如 #ds历史 2' },
      { cmd: '#ds详情 <序号或ID>', alias: '#deepseek详情、#ds事件', desc: '查看单条事故的完整中英文说明、受影响组件及官方链接' },
    ],
  },
  {
    title: 'DeepSeek 独立群推送管理',
    badge: 'PUSH',
    items: [
      { cmd: '#ds订阅 / #ds关闭推送', alias: '#deepseek订阅、#ds取消订阅', desc: '群主/管理员/主人开关本群 DeepSeek 故障与恢复自动播报（写入配置文件，与 Codex/Gemini 独立）' },
      { cmd: '#ds推送状态', alias: '#deepseek推送状态', desc: '查看 DeepSeek 开关、轮询频率、本群订阅状态、待重试队列及最近发送结果' },
      { cmd: '#ds立即检查', alias: '#deepseek立即检查（仅机器人主人）', desc: '手动触发一次 DeepSeek 官方 RSS 轮询与到期失败重试' },
    ],
  },
]

function buildDeepSeekHelpText() {
  const lines = ['【DeepSeek 官方服务状态模块指令帮助】']
  for (const g of DEEPSEEK_HELP_GROUPS) {
    lines.push(`\n▸ ${g.title}`)
    for (const item of g.items) {
      lines.push(`  ${item.cmd}（${item.alias}）`)
      lines.push(`    ${item.desc}`)
    }
  }
  lines.push('\n说明：数据来自 https://status.deepseek.com 官方状态页与 RSS，追踪服务可用性与故障恢复（非个人账户额度）。')
  lines.push('发送 #ai状态 可一次性查看 Codex + Gemini + DeepSeek 聚合总览，发送 #ai帮助 查看全部指令。')
  return lines.join('\n')
}

export default class DeepSeekStatusApp extends plugin {
  constructor() {
    const cfg = config.get()
    super({
      name: 'DeepSeekStatus-服务状态追踪',
      dsc: '查询 DeepSeek 官方服务组件状态、事故历史与故障恢复自动推送',
      event: 'message',
      priority: 500,
      task: {
        name: 'DeepSeek状态定时轮询推送',
        cron: cfg.deepseek?.push?.cron || '35 */10 * * * *',
        fnc: () => this.runScheduledPoll(),
        log: false,
      },
      rule: [
        {
          reg: /^#(?:deepseek|ds)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:状态|服务|服务状态|总览|status)|deepseek服务状态)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:历史|事故|事故历史|history|incidents)|deepseek事故历史)(?:\s+(.*))?$/i,
          fnc: 'showHistory',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:详情|事件|detail|incident)|deepseek事故详情)\s+(\S+)$/i,
          fnc: 'showDetail',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:开启推送|订阅|开启订阅)|开启(?:deepseek|ds)推送|订阅(?:deepseek|ds))$/i,
          fnc: 'enableGroupPush',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:关闭推送|取消订阅|关闭订阅)|关闭(?:deepseek|ds)推送|取消订阅(?:deepseek|ds))$/i,
          fnc: 'disableGroupPush',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:推送状态|订阅状态)|(?:deepseek|ds)订阅列表)$/i,
          fnc: 'showPushStatus',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:立即检查|检查推送|手动检查|测试推送))$/i,
          fnc: 'manualCheck',
          permission: 'master',
        },
        {
          reg: /^#?(?:(?:deepseek|ds)\s*(?:帮助|菜单|help))$/i,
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

  ensureDeepSeekEnabled(e) {
    const cfg = config.get()
    if (!cfg.deepseek?.enabled) {
      e.reply('DeepSeek 状态追踪模块当前已在配置中关闭，可在锅巴面板或 config.yaml 中开启。', Boolean(cfg.display.replyQuote))
      return false
    }
    return true
  }

  async runScheduledPoll() {
    try {
      const res = await pollAndNotifyDeepSeek({ force: false, manual: false })
      if (res.initializedNow) {
        globalThis.logger?.info?.(`[${PLUGIN_NAME}] DeepSeek 定时轮询已建立初始基线，后续新事故/恢复将自动播报`)
      }
    } catch (err) {
      globalThis.logger?.warn?.(`[${PLUGIN_NAME}] DeepSeek 定时轮询失败：${err.message}`)
    }
  }

  async showStatus(e) {
    if (!this.ensureDeepSeekEnabled(e)) return true
    const raw = (e.msg || '').trim()
    const force = /(?:刷新|强制|refresh)$/i.test(raw)
    try {
      const [feedRes, compRes] = await Promise.all([
        getDeepSeekFeed({ force }),
        getDeepSeekComponents({ force }).catch(() => ({ data: null })),
      ])
      const view = buildDeepSeekStatusView(feedRes.data, compRes?.data || null, {
        fromCache: feedRes.fromCache,
      })
      await replyCard(e, 'deepseek_status', view, buildDeepSeekStatusText(view))
    } catch (err) {
      await e.reply(`获取 DeepSeek 服务状态失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showHistory(e) {
    if (!this.ensureDeepSeekEnabled(e)) return true
    const match = (e.msg || '').trim().match(/^#?(?:(?:deepseek|ds)\s*(?:历史|事故|事故历史|history|incidents)|deepseek事故历史)(?:\s+(.*))?$/i)
    const { filter, filterLabel, page, force } = parseDeepSeekHistoryArgs(match?.[1] || '')
    try {
      const cfg = config.get()
      const { data: feed, fromCache } = await getDeepSeekFeed({ force })
      const allItems = Array.isArray(feed?.incidents) ? feed.incidents : []
      const filtered = filter === 'active'
        ? allItems.filter(it => !it.isResolved)
        : filter === 'resolved'
          ? allItems.filter(it => it.isResolved)
          : allItems

      saveHistoryContext(e, filtered)

      const pageSize = cfg.display.historyPageSize || 8
      const totalCount = filtered.length
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
      const safePage = Math.min(page, totalPages)
      const start = (safePage - 1) * pageSize
      const pageItems = filtered
        .slice(start, start + pageSize)
        .map((it, idx) => normalizeDeepSeekIncidentView(it, start + idx + 1))

      const viewData = {
        items: pageItems,
        page: safePage,
        totalPages,
        totalCount,
        rssTotalCount: allItems.length,
        filterLabel,
        filterKind: filter,
        lastBuildDateText: feed?.lastBuildDate ? formatTime(feed.lastBuildDate) : '未知',
        fromCache,
        generatedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'deepseek_history', viewData, buildDeepSeekHistoryText(viewData))
    } catch (err) {
      await e.reply(`获取 DeepSeek 事故历史失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showDetail(e) {
    if (!this.ensureDeepSeekEnabled(e)) return true
    const match = (e.msg || '').trim().match(/^#?(?:(?:deepseek|ds)\s*(?:详情|事件|detail|incident)|deepseek事故详情)\s+(\S+)$/i)
    const target = (match?.[1] || '').trim()
    if (!target) {
      await e.reply('请提供事故序号或事件 ID，例如：#ds详情 1')
      return true
    }

    try {
      let matchedRaw = null
      if (/^\d{1,3}$/.test(target)) {
        const idx = Number(target)
        const ctx = recentDeepSeekHistoryContext.get(getSessionKey(e))
        let list = ctx?.items
        if (!Array.isArray(list) || !list.length) {
          const { data: feed } = await getDeepSeekFeed()
          list = Array.isArray(feed?.incidents) ? feed.incidents : []
        }
        if (idx < 1 || idx > list.length) {
          await e.reply(`未找到第 #${idx} 条事故记录（当前列表共 ${list.length} 条）。`)
          return true
        }
        matchedRaw = list[idx - 1]
      } else {
        const { data: feed } = await getDeepSeekFeed()
        const list = Array.isArray(feed?.incidents) ? feed.incidents : []
        const low = target.toLowerCase()
        matchedRaw = list.find(
          it =>
            String(it.incidentId || '').toLowerCase() === low ||
            String(it.guid || '').toLowerCase() === low ||
            String(it.eventKey || '').toLowerCase() === low
        )
      }

      if (!matchedRaw) {
        await e.reply(`未在当前 DeepSeek RSS 事故列表中找到标识为 ${target} 的记录。`)
        return true
      }

      const itemView = normalizeDeepSeekIncidentView(matchedRaw)
      await e.reply(buildDeepSeekDetailText(itemView), Boolean(config.get().display.replyQuote))
    } catch (err) {
      await e.reply(`获取 DeepSeek 事故详情失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async enableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在需要接收播报的群聊中发送 #ds订阅；私聊推送可在配置文件或锅巴面板设置。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以开启本群 DeepSeek 状态推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentCfg = config.get()
    const currentGroups = currentCfg.deepseek?.push?.groups || []
    const nextGroups = currentGroups.includes(gid) ? currentGroups : [...currentGroups, gid]
    const cfg = config.save({ deepseek: { push: { groups: nextGroups } } })
    deepSeekPushStateStore.rememberGroupBot(gid, e.self_id)

    const state = deepSeekPushStateStore.get()
    if (!state.initialized && cfg.deepseek?.enabled) {
      pollAndNotifyDeepSeek({ force: false, manual: true }).catch(() => {})
    }

    const warnings = []
    if (!cfg.deepseek?.enabled) {
      warnings.push('⚠ 注意：当前 DeepSeek 模块总开关（deepseek.enabled）已关闭，本群暂不会收到推送。')
    } else if (!cfg.deepseek?.push?.enabled) {
      warnings.push('⚠ 注意：本群已加入订阅列表，但全局 DeepSeek 轮询推送（deepseek.push.enabled）当前已关闭，需开启后才会自动播报。')
    }

    const lines = [
      '已开启本群 DeepSeek 官方服务状态订阅（已同步写入配置文件，与 Codex/Gemini 订阅独立）。',
      `轮询规则：${cfg.deepseek.push.cron}`,
      ...warnings,
      '发送 #ds关闭推送 可随时取消订阅，发送 #ai订阅 可统一管理三平台推送。',
    ]
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async disableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在群聊中使用该指令关闭本群 DeepSeek 推送。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以关闭本群 DeepSeek 状态推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentGroups = config.get().deepseek?.push?.groups || []
    const nextGroups = currentGroups.filter(id => String(id) !== gid)
    const cfg = config.save({ deepseek: { push: { groups: nextGroups } } })
    deepSeekPushStateStore.removeTargetFromQueue(`group:${gid}`)

    await e.reply(
      '已关闭本群 DeepSeek 官方服务状态推送（已从配置文件移除并清理本群待发送队列）。',
      Boolean(cfg.display.replyQuote)
    )
    return true
  }

  async showPushStatus(e) {
    const cfg = config.get()
    const dsCfg = cfg.deepseek || {}
    const dsPush = dsCfg.push || {}
    const state = deepSeekPushStateStore.get()
    const targets = getDeepSeekPushTargets(cfg, deepSeekPushStateStore)
    const pendingCount = countPendingTargets(state.pendingDeliveries, dsPush.maxRetries || 5)

    const lines = [
      '【DeepSeek 官方服务状态推送】',
      `模块开关：${dsCfg.enabled ? '已开启' : '已关闭'} | 轮询推送开关：${dsPush.enabled ? '已开启' : '已关闭'}`,
      `轮询频率：${dsPush.cron}`,
      `已订阅群数：${targets.groups.length} 个 | 私聊目标：${targets.privateUsers.length} 个`,
    ]
    if (e.isGroup) {
      const enabled = (dsPush.groups || []).includes(String(e.group_id))
      lines.push(`本群状态：${enabled ? '已订阅' : '未订阅'}${enabled && (!dsCfg.enabled || !dsPush.enabled) ? '（全局开关未开启）' : ''}`)
    }
    lines.push(`推送项：新故障/异常(${dsPush.notifyIncident ? '开' : '关'}) / 故障恢复(${dsPush.notifyResolved ? '开' : '关'})`)
    lines.push(`上次检查：${state.lastPollAt ? formatTime(state.lastPollAt) : '尚未运行'}${state.lastSuccessPollAt ? `（上次成功：${formatTime(state.lastSuccessPollAt)}）` : ''}`)
    if (state.lastPollError) lines.push(`最近错误：${state.lastPollError}`)
    lines.push(`待重试目标数：${pendingCount}`)
    if (state.lastDeliverySummary) {
      const s = state.lastDeliverySummary
      lines.push(`最近发送（${formatTime(s.at)}）：尝试 ${s.attempted}，成功 ${s.succeeded}，失败 ${s.failed}`)
    }
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async manualCheck(e) {
    if (!e.isMaster) {
      await e.reply('只有机器人主人可以手动触发 DeepSeek 检查。')
      return true
    }
    const cfg = config.get()
    if (!cfg.deepseek?.enabled) {
      await e.reply('DeepSeek 状态追踪模块已关闭，请先开启 deepseek.enabled。')
      return true
    }
    try {
      const res = await pollAndNotifyDeepSeek({ force: true, manual: true })
      if (res.skipped) {
        await e.reply(`本次 DeepSeek 检查已跳过（原因：${res.reason}）。`)
        return true
      }
      if (res.initializedNow) {
        await e.reply('已完成 DeepSeek 首次基线初始化（当前历史事故已记录，未补发旧消息）。')
        return true
      }
      const lines = [`DeepSeek 检查完成：新增事故/恢复动态 ${res.newEvents.length} 条。`]
      if (res.attempted > 0) {
        lines.push(`发送结果：尝试 ${res.attempted} 个目标，成功 ${res.succeeded}，失败 ${res.failed}。`)
      } else if (res.newEvents.length > 0) {
        lines.push('当前未配置任何 DeepSeek 推送目标（或处于重试退避期）。')
      } else {
        lines.push('暂未发现新的服务异常或恢复记录。')
      }
      if (res.pendingTargets > 0) {
        lines.push(`队列中仍有 ${res.pendingTargets} 个失败目标待按退避时间重试。`)
      }
      await e.reply(lines.join('\n'))
    } catch (err) {
      await e.reply(`DeepSeek 手动检查失败：${err.message}`)
    }
    return true
  }

  async showHelp(e) {
    const cfg = config.get()
    await replyCard(
      e,
      'help',
      {
        title: 'DeepSeek 官方服务状态指令说明',
        subtitle: '数据来源 status.deepseek.com · 官方组件可用性与事故恢复播报',
        groups: DEEPSEEK_HELP_GROUPS,
        lang: cfg.deepseek?.api?.lang || 'zh',
        cacheSeconds: cfg.deepseek?.api?.cacheSeconds || 60,
        cron: cfg.deepseek?.push?.cron || '35 */10 * * * *',
        renderedAt: formatTime(new Date().toISOString()),
      },
      buildDeepSeekHelpText()
    )
    return true
  }
}

export { recentDeepSeekHistoryContext }
