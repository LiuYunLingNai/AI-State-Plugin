import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { pushStateStore } from '../model/store.js'
import { getPushTargets, pollAndNotify } from '../model/notifier.js'
import { formatTime } from '../model/formatter.js'
import { PLUGIN_NAME } from '../model/paths.js'

export default class CodexSubscribe extends plugin {
  constructor() {
    const cfg = config.get()
    super({
      name: 'CodexReset-订阅与定时推送',
      dsc: '群聊订阅管理与定时轮询 Codex 重置播报',
      event: 'message',
      priority: 500,
      task: {
        name: 'CodexReset定时轮询推送',
        cron: cfg.push.cron || '2 */15 * * * *',
        fnc: () => this.runScheduledPoll(),
        log: false,
      },
      rule: [
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:开启推送|订阅|开启订阅)|开启(?:codex|cx)推送|订阅(?:codex|cx))$/i,
          fnc: 'enableGroupPush',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:关闭推送|取消订阅|关闭订阅)|关闭(?:codex|cx)推送|取消订阅(?:codex|cx))$/i,
          fnc: 'disableGroupPush',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:推送状态|订阅状态)|(?:codex|cx)订阅列表)$/i,
          fnc: 'showPushStatus',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:立即检查|检查推送|手动检查|测试推送))$/i,
          fnc: 'manualCheck',
          permission: 'master',
        },
      ],
    })
  }

  hasGroupAdminPermission(e) {
    if (e.isMaster) return true
    const role = e.sender?.role
    return role === 'owner' || role === 'admin'
  }

  async runScheduledPoll() {
    try {
      const res = await pollAndNotify({ force: false, manual: false })
      if (res.initializedNow) {
        globalThis.logger?.info?.(`[${PLUGIN_NAME}] 定时轮询已建立初始基线状态，后续变更将自动播报`)
      }
    } catch (err) {
      globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 定时轮询失败：${err.message}`)
    }
  }

  async enableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在需要接收播报的群聊中发送 #codex订阅；私聊推送可在配置文件或锅巴面板设置。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以开启本群 Codex 重置推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentGroups = config.get().push.groups || []
    const nextGroups = currentGroups.includes(gid) ? currentGroups : [...currentGroups, gid]
    const cfg = config.save({ push: { groups: nextGroups } })
    pushStateStore.rememberGroupBot(gid, e.self_id)

    // 若尚未初始化基线，趁此静默建一次基线避免下次误推旧事件
    const state = pushStateStore.get()
    if (!state.initialized) {
      pollAndNotify({ force: false, manual: true }).catch(() => {})
    }

    await e.reply(
      `已开启本群 Codex Reset 自动推送（已同步写入配置文件）！\n轮询规则：${cfg.push.cron}\n检测到新全局重置、备用重置或官方服务异常时将自动播报。\n发送 #codex关闭推送 可随时关闭。`,
      Boolean(cfg.display.replyQuote)
    )
    return true
  }

  async disableGroupPush(e) {
    if (!e.isGroup) {
      await e.reply('请在群聊中使用该指令关闭群推送。')
      return true
    }
    if (!this.hasGroupAdminPermission(e)) {
      await e.reply('只有群主、群管理员或机器人主人可以关闭本群 Codex 重置推送。')
      return true
    }

    const gid = String(e.group_id)
    const currentGroups = config.get().push.groups || []
    const nextGroups = currentGroups.filter(id => String(id) !== gid)
    const cfg = config.save({ push: { groups: nextGroups } })
    pushStateStore.removeTargetFromQueue(`group:${gid}`)
    await e.reply('已关闭本群 Codex Reset 自动推送（已从配置文件移除并清理待重试队列）。', Boolean(cfg.display.replyQuote))
    return true
  }

  async showPushStatus(e) {
    const cfg = config.get()
    const state = pushStateStore.get()
    const targets = getPushTargets()
    const lines = [
      '【Codex Reset 推送状态】',
      `全局轮询开关：${cfg.push.enabled ? '已开启' : '已关闭'}`,
      `轮询频率：${cfg.push.cron}`,
      `已订阅群数：${targets.groups.length} 个`,
    ]
    if (e.isGroup) {
      const enabled = (cfg.push.groups || []).includes(String(e.group_id))
      lines.push(`本群状态：${enabled ? '已订阅' : '未订阅'}`)
    }
    lines.push(
      `推送项：全局重置(${cfg.push.notifyGlobalReset ? '开' : '关'}) / 备用重置(${cfg.push.notifyBankedReset ? '开' : '关'}) / 核验确认(${cfg.push.notifyConfirmedUpgrade ? '开' : '关'}) / 服务异常(${cfg.push.notifyServiceChange ? '开' : '关'})`
    )
    lines.push(`上次检查：${state.lastPollAt ? formatTime(state.lastPollAt) : '尚未运行'}`)
    if (state.lastGlobalResetId) lines.push(`最新基线全局 ID：${state.lastGlobalResetId}`)
    await e.reply(lines.join('\n'), Boolean(cfg.display.replyQuote))
    return true
  }

  async manualCheck(e) {
    try {
      const res = await pollAndNotify({ force: true, manual: true })
      if (res.skipped) {
        await e.reply(`本次检查已跳过（原因：${res.reason}）。`)
        return true
      }
      if (res.initializedNow) {
        await e.reply('已完成首次基线初始化（当前最新状态已记录，未补推历史事件）。')
        return true
      }
      if (!res.notifications.length) {
        await e.reply('检查完成：暂未发现新的重置事件或服务状态变更。')
        return true
      }
      await e.reply(
        `检查完成：发现 ${res.notifications.length} 条变更，已向 ${res.sentGroups} 个群和 ${res.sentUsers} 位私聊用户播报。`
      )
    } catch (err) {
      await e.reply(`手动检查失败：${err.message}`)
    }
    return true
  }
}
