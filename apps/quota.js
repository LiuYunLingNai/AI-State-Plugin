import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { quotaStore } from '../model/store.js'
import { formatTime } from '../model/formatter.js'
import {
  buildQuotaReport,
  buildQuotaText,
  calculateBudget,
  parseCodexStatusText,
} from '../model/quota.js'
import { replyCard } from '../model/render.js'

const USAGE_GUIDE = [
  '【个人 Codex 额度解析与计算说明】',
  '1) 在本地 Codex CLI 输入 /status，复制含 5h limit 和 Weekly limit 的两行，直接发送：',
  '   #codex额度 5h limit: 78% left (resets 18:45)',
  '   Weekly limit: 42% left (resets Dec 7 09:00)',
  '2) 也支持简写，例如：',
  '   #codex额度 5h 78% 18:45 周 42% 3天14小时',
  '3) 保存后可随时发送 #codex我的额度 查看实时恢复倒计时；',
  '4) 发送 #codex计算 17.5（每日消耗%）或 #codex计算 42 3.5 17.5（周剩余% 剩余天数 日消耗%）测算每日预算。',
  '提示：数据仅保存在机器人本机，不会上传到任何外部服务。',
].join('\n')

function parseDurationHours(token) {
  const s = String(token || '').trim()
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s) * 24 // 纯数字按天算
  let hours = 0
  let matched = false
  const d = s.match(/(\d+(?:\.\d+)?)\s*(?:d|day|days|天)/i)
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)/i)
  if (d) { hours += Number(d[1]) * 24; matched = true }
  if (h) { hours += Number(h[1]); matched = true }
  return matched && hours > 0 ? hours : null
}

function buildQuotaCardData(report, userName, title = '我的 Codex 个人额度') {
  return {
    title,
    userName: userName || '当前用户',
    fiveHour: report.fiveHour
      ? {
          ...report.fiveHour,
          resetAtText: report.fiveHour.resetAt ? formatTime(report.fiveHour.resetAt) : '未解析到时间',
        }
      : null,
    weekly: report.weekly
      ? {
          ...report.weekly,
          resetAtText: report.weekly.resetAt ? formatTime(report.weekly.resetAt) : '未解析到时间',
        }
      : null,
    budget: report.budget,
    savedAtText: formatTime(report.savedAt),
    renderedAt: formatTime(new Date().toISOString()),
  }
}

export default class CodexQuota extends plugin {
  constructor() {
    super({
      name: 'CodexReset-个人额度',
      dsc: '本地解析 Codex CLI /status 额度、查看恢复倒计时与计算每日可持续用量',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:我的额度|额度|quota)|我的(?:codex|cx)额度)$/i,
          fnc: 'showMyQuota',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:额度|解析|quota)|解析(?:codex|cx)?额度)\s+([\s\S]+)$/i,
          fnc: 'parseAndSaveQuota',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:计算|预算|用量|calc)|codex用量计算)(?:\s+([\s\S]+))?$/i,
          fnc: 'calcDailyBudget',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:清除额度|删除额度|重置个人额度)|清除codex额度)$/i,
          fnc: 'clearMyQuota',
        },
      ],
    })
  }

  getUserName(e) {
    return e.sender?.card || e.sender?.nickname || String(e.user_id || '')
  }

  async showMyQuota(e) {
    const saved = quotaStore.getUser(e.user_id)
    if (!saved) {
      await e.reply(USAGE_GUIDE, Boolean(config.get().display.replyQuote))
      return true
    }
    const report = buildQuotaReport(saved)
    await replyCard(
      e,
      'quota',
      buildQuotaCardData(report, this.getUserName(e)),
      buildQuotaText(report, formatTime)
    )
    return true
  }

  async parseAndSaveQuota(e) {
    const match = (e.msg || '').match(/^#?(?:(?:codex|cx)\s*(?:额度|解析|quota)|解析(?:codex|cx)?额度)\s+([\s\S]+)$/i)
    const content = (match?.[1] || '').trim()
    const parsed = parseCodexStatusText(content)
    if (!parsed) {
      await e.reply(`未能从文本中识别出 5 小时或每周额度信息。\n\n${USAGE_GUIDE}`, Boolean(config.get().display.replyQuote))
      return true
    }

    const prev = quotaStore.getUser(e.user_id) || {}
    const merged = {
      fiveHour: parsed.fiveHour || prev.fiveHour || null,
      weekly: parsed.weekly || prev.weekly || null,
      dailyUsagePct: prev.dailyUsagePct ?? null,
      parsedAt: parsed.parsedAt,
    }
    const saved = quotaStore.setUser(e.user_id, merged)
    const report = buildQuotaReport(saved)

    await replyCard(
      e,
      'quota',
      buildQuotaCardData(report, this.getUserName(e), '个人额度已解析并保存'),
      buildQuotaText(report, formatTime)
    )
    return true
  }

  async calcDailyBudget(e) {
    const match = (e.msg || '').match(/^#?(?:(?:codex|cx)\s*(?:计算|预算|用量|calc)|codex用量计算)(?:\s+([\s\S]+))?$/i)
    const argStr = (match?.[1] || '').trim()
    const tokens = argStr.split(/\s+/).filter(Boolean)

    // 情况 1：传入 3 个参数：<周剩余%> <剩余天数或X天Y小时> <每日消耗%>
    if (tokens.length >= 2) {
      const remPct = Number(tokens[0].replace(/%$/, ''))
      const remHours = parseDurationHours(tokens[1])
      const dailyUsage = tokens[2] ? Number(tokens[2].replace(/%$/, '')) : null
      if (!Number.isFinite(remPct) || remPct < 0 || remPct > 100 || !remHours) {
        await e.reply(
          '参数格式不正确。\n示例：\n- #codex计算 42 3.5 17.5（周剩余42%，距恢复3.5天，每天用17.5%）\n- #codex计算 42 3天14小时 17.5\n- 若已保存个人额度，可直接发：#codex计算 17.5',
          Boolean(config.get().display.replyQuote)
        )
        return true
      }

      const budget = calculateBudget({
        remainingPct: remPct,
        remainingHours: remHours,
        dailyUsagePct: Number.isFinite(dailyUsage) && dailyUsage > 0 ? dailyUsage : null,
      })
      const report = {
        fiveHour: null,
        weekly: {
          remainingPct: budget.remainingPct,
          usedPct: Number((100 - budget.remainingPct).toFixed(1)),
          resetAt: new Date(Date.now() + remHours * 3600000).toISOString(),
          expired: false,
          diffMs: remHours * 3600000,
          countdownText: budget.remainingText,
          inferredDate: false,
        },
        budget,
        savedAt: new Date().toISOString(),
      }
      await replyCard(
        e,
        'quota',
        buildQuotaCardData(report, this.getUserName(e), 'Codex 每日可用额度测算'),
        buildQuotaText(report, formatTime)
      )
      return true
    }

    // 情况 2：传入 1 个参数（每日消耗%）或无参数 -> 使用已保存的个人周额度
    const saved = quotaStore.getUser(e.user_id)
    if (!saved?.weekly) {
      await e.reply(
        '你还没有保存个人周额度记录。\n请先发送 #codex额度 粘贴 /status 内容，或直接指定参数：\n#codex计算 <周剩余%> <距恢复天数> [每日消耗%]\n例如：#codex计算 42 3.5 17.5',
        Boolean(config.get().display.replyQuote)
      )
      return true
    }

    let dailyUsagePct = saved.dailyUsagePct ?? null
    if (tokens.length === 1) {
      const parsedUsage = Number(tokens[0].replace(/%$/, ''))
      if (!Number.isFinite(parsedUsage) || parsedUsage <= 0 || parsedUsage > 100) {
        await e.reply('每日消耗百分比请输入 0~100 之间的数字，例如：#codex计算 17.5')
        return true
      }
      dailyUsagePct = parsedUsage
      quotaStore.setUser(e.user_id, { ...saved, dailyUsagePct })
    }

    const report = buildQuotaReport(saved, { dailyUsagePct })
    if (!report.budget) {
      await e.reply('已保存的周额度已过期或缺少恢复时间，请重新粘贴 /status 或手动传入参数计算。')
      return true
    }

    await replyCard(
      e,
      'quota',
      buildQuotaCardData(report, this.getUserName(e), 'Codex 每日可用额度测算'),
      buildQuotaText(report, formatTime)
    )
    return true
  }

  async clearMyQuota(e) {
    const removed = quotaStore.clearUser(e.user_id)
    await e.reply(
      removed ? '已清除你的本地 Codex 个人额度记录。' : '你当前没有已保存的个人额度记录。',
      Boolean(config.get().display.replyQuote)
    )
    return true
  }
}
