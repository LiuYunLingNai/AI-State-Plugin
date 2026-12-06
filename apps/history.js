import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getEventById, getHistory } from '../model/api.js'
import {
  buildEventText,
  buildHistoryText,
  formatTime,
  normalizeEventView,
} from '../model/formatter.js'
import { replyCard } from '../model/render.js'

const recentCodexHistoryContext = new Map()
const MAX_CODEX_HISTORY_CONTEXTS = 100

function getSessionKey(e) {
  return e.isGroup ? `group:${e.group_id}` : `user:${e.user_id}`
}

function saveCodexHistoryContext(e, events) {
  const key = getSessionKey(e)
  if (recentCodexHistoryContext.size >= MAX_CODEX_HISTORY_CONTEXTS && !recentCodexHistoryContext.has(key)) {
    const oldest = recentCodexHistoryContext.keys().next().value
    if (oldest) recentCodexHistoryContext.delete(oldest)
  }
  recentCodexHistoryContext.set(key, { events, savedAt: Date.now() })
}

function parseHistoryArgs(rawArgs = '') {
  const tokens = String(rawArgs).trim().split(/\s+/).filter(Boolean)
  let type = ''
  let filterLabel = '全部类型'
  let page = 1
  let force = false

  for (const tok of tokens) {
    const low = tok.toLowerCase()
    if (/^(?:刷新|强制|refresh)$/.test(low)) {
      force = true
    } else if (/^(?:全局|global|global_reset)$/.test(low)) {
      type = 'global_reset'
      filterLabel = '仅全局重置'
    } else if (/^(?:备用|banked|banked_reset)$/.test(low)) {
      type = 'banked_reset'
      filterLabel = '仅备用重置'
    } else if (/^(?:全部|all)$/.test(low)) {
      type = ''
      filterLabel = '全部类型'
    } else if (/^\d+$/.test(low)) {
      page = Math.max(1, Number(low))
    }
  }
  return { type, filterLabel, page, force }
}

export default class CodexHistory extends plugin {
  constructor() {
    super({
      name: 'CodexReset-历史与证据',
      dsc: '查看 Codex 重置历史列表与单条事件原始证据',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:历史|history)|重置历史)(?:\s+(.*))?$/i,
          fnc: 'showHistory',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:事件|详情|证据|event)|重置详情)\s+(\S+)$/i,
          fnc: 'showEventDetail',
        },
      ],
    })
  }

  async showHistory(e) {
    const match = (e.msg || '').trim().match(/^#?(?:(?:codex|cx)\s*(?:历史|history)|重置历史)(?:\s+(.*))?$/i)
    const { type, filterLabel, page, force } = parseHistoryArgs(match?.[1] || '')
    try {
      const cfg = config.get()
      const { data, fromCache } = await getHistory({ type, force })
      const allEvents = Array.isArray(data?.events) ? data.events : []
      saveCodexHistoryContext(e, allEvents)
      const pageSize = cfg.display.historyPageSize || 8
      const totalCount = allEvents.length
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
      const safePage = Math.min(page, totalPages)
      const start = (safePage - 1) * pageSize
      const pageEvents = allEvents
        .slice(start, start + pageSize)
        .map((ev, idx) => normalizeEventView(ev, start + idx + 1))

      const viewData = {
        events: pageEvents,
        page: safePage,
        totalPages,
        totalCount,
        filterLabel,
        filterType: type || 'all',
        coverage: data?.coverage || 'partial',
        fromCache,
        generatedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'history', viewData, buildHistoryText(viewData))
    } catch (err) {
      await e.reply(`获取 Codex 重置历史失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showEventDetail(e) {
    const match = (e.msg || '').trim().match(/^#?(?:(?:codex|cx)\s*(?:事件|详情|证据|event)|重置详情)\s+(\S+)$/i)
    let targetId = (match?.[1] || '').trim()
    if (!targetId) {
      await e.reply('请提供事件 ID 或历史序号，例如：#codex详情 1 或 #codex详情 cr-2128395632465576043')
      return true
    }

    try {
      // 支持按本会话最近一次（含筛选）历史列表序号定位事件 ID
      if (/^\d{1,3}$/.test(targetId)) {
        const idx = Number(targetId)
        const ctx = recentCodexHistoryContext.get(getSessionKey(e))
        let events = ctx?.events
        if (!Array.isArray(events) || !events.length) {
          const { data: hist } = await getHistory()
          events = Array.isArray(hist?.events) ? hist.events : []
        }
        if (idx < 1 || idx > events.length) {
          await e.reply(`未找到第 #${idx} 条记录（当前列表共 ${events.length} 条）。`)
          return true
        }
        targetId = events[idx - 1].id
      }

      const { data: rawEvent, fromCache } = await getEventById(targetId)
      const ev = normalizeEventView(rawEvent)
      const viewData = {
        ev,
        fromCache,
        generatedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'event', viewData, buildEventText(ev))
    } catch (err) {
      await e.reply(`查询事件 ${targetId} 失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }
}

export { recentCodexHistoryContext }
