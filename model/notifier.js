import config from './config.js'
import { getStatus } from './api.js'
import { pushStateStore, subscriptionStore } from './store.js'
import {
  buildPushText,
  formatTime,
  getServiceMeta,
  getStatusMeta,
  normalizeEventView,
} from './formatter.js'
import { renderTemplate } from './render.js'
import { PLUGIN_NAME } from './paths.js'

/**
 * 纯函数：对比上次状态快照与最新 /api/status 响应，得出需要推送的通知列表与新快照
 */
export function detectPushNotifications(prevState, statusData, pushCfg = {}) {
  const nowIso = new Date().toISOString()
  const globalEv = statusData?.latestGlobalReset || null
  const bankedEv = statusData?.latestBankedReset || null
  const verifiedEv = statusData?.latestVerifiedReset || null
  const serviceIndicator = statusData?.service?.indicator || null
  const serviceLabel = statusData?.service?.label || null
  const currentStatus = statusData?.status || 'unknown'

  const pushedSet = new Set(Array.isArray(prevState?.pushedEventIds) ? prevState.pushedEventIds : [])
  const notifications = []

  // 首次运行仅建立基线，不补推历史旧事件
  if (!prevState?.initialized) {
    if (globalEv?.id) pushedSet.add(globalEv.id)
    if (bankedEv?.id) pushedSet.add(bankedEv.id)
    if (verifiedEv?.id) pushedSet.add(`verified:${verifiedEv.id}`)
    return {
      initializedNow: true,
      notifications: [],
      nextState: {
        initialized: true,
        lastPollAt: nowIso,
        lastStatus: currentStatus,
        lastGlobalResetId: globalEv?.id || null,
        lastBankedResetId: bankedEv?.id || null,
        lastVerifiedResetId: verifiedEv?.id || null,
        lastServiceIndicator: serviceIndicator,
        lastServiceLabel: serviceLabel,
        pushedEventIds: [...pushedSet],
      },
    }
  }

  // 1) 新全局重置事件
  if (
    pushCfg.notifyGlobalReset !== false &&
    globalEv?.id &&
    globalEv.id !== prevState.lastGlobalResetId &&
    !pushedSet.has(globalEv.id)
  ) {
    const view = normalizeEventView(globalEv)
    pushedSet.add(globalEv.id)
    notifications.push({
      kind: 'global_reset',
      tone: 'emerald',
      badge: '新全局重置',
      headline: `${view.title}（${view.statusLabel}）`,
      detail: `时间：${view.timeText}（${view.timeBasis}） | 来源：${view.sourceAuthor || view.origin || '公开收录'}`,
      evidence: view.evidenceText,
      sourceUrl: view.sourceUrl,
      eventId: view.id,
    })
  }

  // 2) 新备用重置事件
  if (
    pushCfg.notifyBankedReset !== false &&
    bankedEv?.id &&
    bankedEv.id !== prevState.lastBankedResetId &&
    !pushedSet.has(bankedEv.id)
  ) {
    const view = normalizeEventView(bankedEv)
    pushedSet.add(bankedEv.id)
    notifications.push({
      kind: 'banked_reset',
      tone: 'blue',
      badge: '新备用重置',
      headline: `${view.title}（${view.statusLabel}）`,
      detail: `时间：${view.timeText}（${view.timeBasis}） | 适用范围：${view.scope || '见原始公告'}`,
      evidence: view.evidenceText,
      sourceUrl: view.sourceUrl,
      eventId: view.id,
    })
  }

  // 3) 独立核验升级通知
  if (
    pushCfg.notifyConfirmedUpgrade !== false &&
    ((verifiedEv?.id && verifiedEv.id !== prevState.lastVerifiedResetId && !pushedSet.has(`verified:${verifiedEv.id}`)) ||
      (currentStatus === 'confirmed_today' && prevState.lastStatus !== 'confirmed_today'))
  ) {
    if (verifiedEv?.id) pushedSet.add(`verified:${verifiedEv.id}`)
    const view = normalizeEventView(verifiedEv || globalEv)
    notifications.push({
      kind: 'confirmed_upgrade',
      tone: 'emerald',
      badge: '独立核验确认',
      headline: '今日全局重置已通过本站独立核验',
      detail: view ? `记录 ${view.id} · ${view.timeText}` : getStatusMeta(currentStatus).desc,
      evidence: view?.evidenceText || '',
      sourceUrl: view?.sourceUrl || '',
      eventId: view?.id || '',
    })
  }

  // 4) OpenAI 官方服务状态变更
  if (
    pushCfg.notifyServiceChange !== false &&
    serviceIndicator &&
    prevState.lastServiceIndicator &&
    serviceIndicator !== prevState.lastServiceIndicator
  ) {
    const prevSvc = getServiceMeta({ indicator: prevState.lastServiceIndicator, label: prevState.lastServiceLabel })
    const curSvc = getServiceMeta(statusData.service)
    notifications.push({
      kind: 'service_change',
      tone: curSvc.tone,
      badge: curSvc.tone === 'emerald' ? '服务恢复' : '服务告警',
      headline: `OpenAI 服务状态变更：${prevSvc.label} → ${curSvc.label}`,
      detail: `上游原文：${curSvc.rawLabel}（更新时间：${formatTime(statusData.service?.updatedAt)}）`,
      evidence: '',
      sourceUrl: 'https://status.openai.com',
      eventId: '',
    })
  }

  return {
    initializedNow: false,
    notifications,
    nextState: {
      initialized: true,
      lastPollAt: nowIso,
      lastStatus: currentStatus,
      lastGlobalResetId: globalEv?.id || prevState.lastGlobalResetId || null,
      lastBankedResetId: bankedEv?.id || prevState.lastBankedResetId || null,
      lastVerifiedResetId: verifiedEv?.id || prevState.lastVerifiedResetId || null,
      lastServiceIndicator: serviceIndicator || prevState.lastServiceIndicator || null,
      lastServiceLabel: serviceLabel || prevState.lastServiceLabel || null,
      pushedEventIds: [...pushedSet],
    },
  }
}

function getPushTargets() {
  const cfg = config.get()
  const groupMap = new Map()

  for (const item of subscriptionStore.getEnabledGroups()) {
    groupMap.set(String(item.groupId), item.botId || null)
  }
  for (const gid of cfg.push.groups || []) {
    const key = String(gid)
    if (!groupMap.has(key)) groupMap.set(key, null)
  }

  const groups = [...groupMap.entries()].map(([groupId, botId]) => ({ groupId, botId }))
  const privateUsers = (cfg.push.privateUsers || []).map(uid => String(uid))
  return { groups, privateUsers }
}

function resolveGroupSender(groupId, preferredBotId) {
  const Bot = globalThis.Bot
  if (!Bot) return null

  const tryPick = bot => {
    if (!bot || typeof bot.pickGroup !== 'function') return null
    const idCandidates = /^\d+$/.test(groupId) ? [Number(groupId), groupId] : [groupId]
    for (const id of idCandidates) {
      try {
        if (bot.gl instanceof Map && !bot.gl.has(id) && !bot.gl.has(String(id))) continue
        const group = bot.pickGroup(id)
        if (group && typeof group.sendMsg === 'function') return group
      } catch {}
    }
    return null
  }

  if (preferredBotId && Bot[preferredBotId]) {
    const g = tryPick(Bot[preferredBotId])
    if (g) return g
  }

  if (Array.isArray(Bot.uin)) {
    for (const uin of Bot.uin) {
      const g = tryPick(Bot[uin])
      if (g) return g
    }
  }

  try {
    const id = /^\d+$/.test(groupId) ? Number(groupId) : groupId
    const fallback = Bot.pickGroup?.(id)
    if (fallback && typeof fallback.sendMsg === 'function') return fallback
  } catch {}
  return null
}

function resolveFriendSender(userId) {
  const Bot = globalThis.Bot
  if (!Bot) return null
  const id = /^\d+$/.test(userId) ? Number(userId) : userId
  if (Array.isArray(Bot.uin)) {
    for (const uin of Bot.uin) {
      const bot = Bot[uin]
      if (!bot || typeof bot.pickFriend !== 'function') continue
      try {
        if (bot.fl instanceof Map && !bot.fl.has(id) && !bot.fl.has(String(id))) continue
        const f = bot.pickFriend(id)
        if (f && typeof f.sendMsg === 'function') return f
      } catch {}
    }
  }
  try {
    const fallback = Bot.pickFriend?.(id)
    if (fallback && typeof fallback.sendMsg === 'function') return fallback
  } catch {}
  return null
}

let pollingLock = false

/**
 * 执行一次轮询检查并向订阅目标播报
 */
export async function pollAndNotify({ force = false, manual = false } = {}) {
  const cfg = config.get()
  if (!manual && !cfg.push.enabled) {
    return { skipped: true, reason: 'disabled', notifications: [] }
  }
  if (pollingLock) {
    return { skipped: true, reason: 'busy', notifications: [] }
  }

  pollingLock = true
  try {
    const { data: statusData } = await getStatus({ force })
    const prevState = pushStateStore.get()
    const { initializedNow, notifications, nextState } = detectPushNotifications(
      prevState,
      statusData,
      cfg.push
    )
    pushStateStore.save(nextState)

    if (initializedNow || !notifications.length) {
      return {
        skipped: false,
        initializedNow,
        notifications: [],
        sentGroups: 0,
        sentUsers: 0,
        statusData,
      }
    }

    const { groups, privateUsers } = getPushTargets()
    if (!groups.length && !privateUsers.length) {
      return {
        skipped: false,
        initializedNow: false,
        notifications,
        sentGroups: 0,
        sentUsers: 0,
        statusData,
      }
    }

    const fallbackText = buildPushText(notifications, statusData)
    const img = await renderTemplate('push', {
      notifications,
      statusMeta: getStatusMeta(statusData?.status),
      serviceMeta: getServiceMeta(statusData?.service),
      checkedAt: formatTime(statusData?.lastChecked),
      generatedAt: formatTime(new Date().toISOString()),
    })
    const payload = img || fallbackText

    let sentGroups = 0
    for (const { groupId, botId } of groups) {
      const sender = resolveGroupSender(groupId, botId)
      if (!sender) {
        globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 推送跳过群 ${groupId}：未找到可用 Bot 实例`)
        continue
      }
      try {
        await sender.sendMsg(payload)
        sentGroups += 1
      } catch (err) {
        globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 推送到群 ${groupId} 失败：${err.message}`)
      }
    }

    let sentUsers = 0
    for (const uid of privateUsers) {
      const sender = resolveFriendSender(uid)
      if (!sender) continue
      try {
        await sender.sendMsg(payload)
        sentUsers += 1
      } catch (err) {
        globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 私聊推送 ${uid} 失败：${err.message}`)
      }
    }

    globalThis.logger?.info?.(
      `[${PLUGIN_NAME}] 检测到 ${notifications.length} 条变更，已推送 ${sentGroups} 个群、${sentUsers} 位私聊用户`
    )
    return {
      skipped: false,
      initializedNow: false,
      notifications,
      sentGroups,
      sentUsers,
      statusData,
    }
  } finally {
    pollingLock = false
  }
}

export { getPushTargets }
