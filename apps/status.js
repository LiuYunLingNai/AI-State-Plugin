import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getStatus } from '../model/api.js'
import {
  buildStatusText,
  formatProbability,
  formatRelativeAge,
  formatTime,
  getConfidenceLabel,
  getServiceMeta,
  getStatusMeta,
  normalizeEventView,
} from '../model/formatter.js'
import { replyCard } from '../model/render.js'

export default class CodexStatus extends plugin {
  constructor() {
    super({
      name: 'CodexReset-状态总览',
      dsc: '查询 Codex 今日全局重置状态、最近记录、官方服务与来源健康度',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#(?:codex|cx)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:状态|今日|重置|总览|status|today|latest)|今日重置|重置状态|codex今日重置)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showStatus',
        },
      ],
    })
  }

  async showStatus(e) {
    const raw = (e.msg || '').trim()
    const force = /(?:刷新|强制|refresh)$/i.test(raw)
    try {
      const { data, fromCache, fetchedAt } = await getStatus({ force })
      const cfg = config.get()
      const statusMeta = getStatusMeta(data?.status)
      const serviceMeta = getServiceMeta(data?.service)
      const p24 = formatProbability(data?.forecast?.probability_24h)
      const p48 = formatProbability(data?.forecast?.probability_48h)

      const globalEv = normalizeEventView(data?.latestGlobalReset)
      const bankedEv = normalizeEventView(data?.latestBankedReset)
      const verifiedEv = normalizeEventView(data?.latestVerifiedReset)

      const sources = (Array.isArray(data?.sources) ? data.sources : []).map(s => ({
        id: s.id,
        name: s.name || s.id,
        status: s.status || 'unknown',
        statusText: s.status === 'online' ? '在线' : s.status === 'error' ? '异常' : s.status || '未知',
        tone: s.status === 'online' ? 'emerald' : s.status === 'error' ? 'red' : 'slate',
        checkedAt: formatTime(s.checked_at),
        detail: s.detail || '',
      }))

      const recentEvents = (Array.isArray(data?.events) ? data.events.slice(0, 4) : []).map((ev, i) =>
        normalizeEventView(ev, i + 1)
      )

      const viewData = {
        statusCode: data?.status || 'unknown',
        statusMeta,
        serviceMeta,
        serviceUpdatedAt: formatTime(data?.service?.updatedAt),
        globalEv,
        bankedEv,
        verifiedEv,
        forecast: {
          p24,
          p48,
          confidenceLabel: getConfidenceLabel(data?.forecast?.confidence),
          sampleSize: data?.forecast?.sample_size ?? 0,
          modelVersion: data?.forecast?.model_version || '',
          explanation: Array.isArray(data?.forecast?.explanation) ? data.forecast.explanation : [],
        },
        sources,
        recentEvents,
        totalEvents: Array.isArray(data?.events) ? data.events.length : 0,
        lastChecked: formatTime(data?.lastChecked),
        lastCheckedRel: formatRelativeAge(data?.lastChecked),
        archiveSyncedAt: formatTime(data?.resetArchiveSyncedAt),
        fromCache,
        cacheSeconds: cfg.api.cacheSeconds,
        fetchedAtText: formatTime(new Date(fetchedAt).toISOString()),
      }

      await replyCard(e, 'status', viewData, buildStatusText(data))
    } catch (err) {
      await e.reply(`获取 Codex 状态失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }
}
