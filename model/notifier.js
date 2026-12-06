import config from './config.js'
import { getStatus } from './api.js'
import { pushStateStore } from './store.js'
import {
  buildPushText,
  formatTime,
  getServiceMeta,
  getStatusMeta,
  normalizeEventView,
} from './formatter.js'
import {
  buildTargetList,
  countPendingTargets,
  processDeliveryQueue,
  syncAndEnqueueDeliveries,
} from './delivery.js'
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

function getPushTargets(cfgOverride = null, stateStore = pushStateStore) {
  const cfg = cfgOverride || config.get()
  const groupBots = stateStore.get().groupBots || {}
  return buildTargetList({
    groups: cfg.push?.groups || [],
    privateUsers: cfg.push?.privateUsers || [],
    groupBots,
  })
}

let pollingLock = false

/**
 * 执行一次 Codex 轮询检查、增量入队与逐目标发送/退避重试（修复发送前提前标成功问题）
 */
export async function pollAndNotify({
  force = false,
  manual = false,
  nowMs = Date.now(),
  cfgOverride = null,
  stateStore = pushStateStore,
  fetchStatus = getStatus,
  renderPushCard = renderTemplate,
  botRuntime = globalThis.Bot,
} = {}) {
  const cfg = cfgOverride || config.get()
  if (!manual && !cfg.push.enabled) {
    return { skipped: true, reason: 'disabled', notifications: [], attempted: 0, succeeded: 0, failed: 0, sentGroups: 0, sentUsers: 0, pendingTargets: 0 }
  }
  if (pollingLock) {
    return { skipped: true, reason: 'busy', notifications: [], attempted: 0, succeeded: 0, failed: 0, sentGroups: 0, sentUsers: 0, pendingTargets: 0 }
  }

  pollingLock = true
  const nowIso = new Date(nowMs).toISOString()
  try {
    let statusRes
    try {
      statusRes = await fetchStatus({ force })
    } catch (err) {
      stateStore.save({ lastPollAt: nowIso, lastPollError: err.message })
      throw err
    }

    const statusData = statusRes.data
    const prevState = stateStore.get()
    const { initializedNow, notifications, nextState } = detectPushNotifications(
      prevState,
      statusData,
      cfg.push
    )

    const enrichedEvents = notifications.map((n, idx) => ({
      ...n,
      eventKey: n.eventId
        ? `${n.kind}:${n.eventId}`
        : `${n.kind}:${statusData?.service?.indicator || statusData?.status || idx}:${Math.floor(nowMs / 60000)}`,
    }))

    const targets = getPushTargets(cfg, stateStore)
    const { queue, activeTargetMap } = syncAndEnqueueDeliveries({
      prevQueue: prevState.pendingDeliveries,
      newEvents: initializedNow ? [] : enrichedEvents,
      activeTargets: targets.all,
      nowIso,
    })

    stateStore.save({
      ...nextState,
      lastPollAt: nowIso,
      lastSuccessPollAt: nowIso,
      lastPollError: null,
      pendingDeliveries: queue,
    })

    const maxRetries = Math.max(1, Number(cfg.push?.maxRetries) || 5)
    if (initializedNow || (!cfg.push.enabled && !manual)) {
      return {
        skipped: false,
        initializedNow,
        notifications: [],
        attempted: 0,
        succeeded: 0,
        failed: 0,
        sentGroups: 0,
        sentUsers: 0,
        pendingTargets: countPendingTargets(queue, maxRetries),
        statusData,
      }
    }

    const retryBaseSeconds = Math.max(10, Number(cfg.push?.retryBaseSeconds) || 180)
    const delivery = await processDeliveryQueue({
      queue,
      activeTargetMap,
      maxRetries,
      retryBaseSeconds,
      nowMs,
      botRuntime,
      logTag: 'Codex',
      buildPayload: async event => {
        const fallbackText = buildPushText([event], statusData)
        try {
          const img = await renderPushCard('push', {
            notifications: [event],
            statusMeta: getStatusMeta(statusData?.status),
            serviceMeta: getServiceMeta(statusData?.service),
            checkedAt: formatTime(statusData?.lastChecked),
            generatedAt: formatTime(nowIso),
          })
          if (img) return img
        } catch {}
        return fallbackText
      },
    })

    const deliverySummary = delivery.attempted > 0
      ? {
          at: nowIso,
          attempted: delivery.attempted,
          succeeded: delivery.succeeded,
          failed: delivery.failed,
          pendingTargets: delivery.pendingTargets,
        }
      : prevState.lastDeliverySummary

    stateStore.save({
      pendingDeliveries: delivery.remainingQueue,
      lastDeliverySummary: deliverySummary,
    })

    if (delivery.attempted > 0) {
      globalThis.logger?.info?.(
        `[${PLUGIN_NAME}] Codex 推送完成：尝试 ${delivery.attempted}，成功 ${delivery.succeeded}，失败 ${delivery.failed}`
      )
    }

    return {
      skipped: false,
      initializedNow: false,
      notifications: enrichedEvents,
      attempted: delivery.attempted,
      succeeded: delivery.succeeded,
      failed: delivery.failed,
      sentGroups: delivery.sentGroups,
      sentUsers: delivery.sentUsers,
      pendingTargets: delivery.pendingTargets,
      statusData,
    }
  } finally {
    pollingLock = false
  }
}

export { getPushTargets }
