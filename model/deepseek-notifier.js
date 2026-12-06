import config from './config.js'
import { getDeepSeekFeed } from './deepseek-api.js'
import deepSeekPushStateStore from './deepseek-store.js'
import { formatTime } from './formatter.js'
import {
  buildDeepSeekPushText,
  normalizeDeepSeekIncidentView,
} from './deepseek-formatter.js'
import {
  buildTargetList,
  countPendingTargets,
  processDeliveryQueue,
  syncAndEnqueueDeliveries,
} from './delivery.js'
import { renderTemplate } from './render.js'

export function detectDeepSeekUpdates(prevState, feedData, pushCfg = {}, { nowMs = Date.now() } = {}) {
  const incidents = Array.isArray(feedData?.incidents) ? feedData.incidents : []
  const seenSet = new Set(Array.isArray(prevState?.seenEventKeys) ? prevState.seenEventKeys : [])

  if (!prevState?.initialized) {
    for (const inc of incidents) {
      if (inc?.eventKey) seenSet.add(inc.eventKey)
    }
    return {
      initializedNow: true,
      newEvents: [],
      nextSeenEventKeys: [...seenSet],
    }
  }

  const newEvents = []
  for (const inc of incidents) {
    if (!inc?.eventKey || seenSet.has(inc.eventKey)) continue
    seenSet.add(inc.eventKey)
    const allow = inc.isResolved
      ? pushCfg.notifyResolved !== false
      : pushCfg.notifyIncident !== false
    if (!allow) continue

    const v = normalizeDeepSeekIncidentView(inc, null, { nowMs })
    newEvents.push({
      eventKey: inc.eventKey,
      kind: inc.isResolved ? 'resolved' : 'incident',
      tone: v.statusTone,
      badge: v.statusLabel,
      headline: v.title,
      detail: `时间：${v.publishedAtText} | 受影响组件：${v.componentsText}`,
      summaryCard: v.summaryCard,
      summaryFull: v.summaryFull,
      sourceUrl: v.link,
      eventId: v.incidentId,
      publishedAtMs: inc.publishedAtMs > 0 ? inc.publishedAtMs : 0,
    })
  }

  newEvents.sort((a, b) => (a.publishedAtMs || 0) - (b.publishedAtMs || 0))
  return {
    initializedNow: false,
    newEvents,
    nextSeenEventKeys: [...seenSet],
  }
}

export function getDeepSeekPushTargets(cfgOverride = null, store = deepSeekPushStateStore) {
  const cfg = cfgOverride || config.get()
  const dsPush = cfg.deepseek?.push || {}
  return buildTargetList({
    groups: dsPush.groups || [],
    privateUsers: dsPush.privateUsers || [],
    groupBots: store.get().groupBots || {},
  })
}

let dsPollingLock = false

export async function pollAndNotifyDeepSeek({
  force = false,
  manual = false,
  nowMs = Date.now(),
  cfgOverride = null,
  stateStore = deepSeekPushStateStore,
  fetchFeed = getDeepSeekFeed,
  renderPushCard = renderTemplate,
  botRuntime = globalThis.Bot,
} = {}) {
  const cfg = cfgOverride || config.get()
  const dsCfg = cfg.deepseek || {}
  const dsPush = dsCfg.push || {}

  if (!dsCfg.enabled) {
    return { skipped: true, reason: 'deepseek_disabled', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }
  if (!manual && !dsPush.enabled) {
    return { skipped: true, reason: 'push_disabled', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }
  if (dsPollingLock) {
    return { skipped: true, reason: 'busy', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }

  dsPollingLock = true
  const nowIso = new Date(nowMs).toISOString()

  try {
    const prevState = stateStore.get()
    let feedRes
    try {
      feedRes = await fetchFeed({ force, cfgOverride: cfg })
    } catch (err) {
      stateStore.save({ lastPollAt: nowIso, lastPollError: `DeepSeek RSS 拉取失败：${err.message}` })
      throw err
    }

    const diff = detectDeepSeekUpdates(prevState, feedRes.data, dsPush, { nowMs })
    const targets = getDeepSeekPushTargets(cfg, stateStore)
    const { queue, activeTargetMap } = syncAndEnqueueDeliveries({
      prevQueue: prevState.pendingDeliveries,
      newEvents: diff.initializedNow ? [] : diff.newEvents,
      activeTargets: targets.all,
      nowIso,
    })

    stateStore.save({
      initialized: true,
      lastPollAt: nowIso,
      lastSuccessPollAt: nowIso,
      lastPollError: null,
      seenEventKeys: diff.nextSeenEventKeys,
      pendingDeliveries: queue,
    })

    const maxRetries = Math.max(1, Number(dsPush.maxRetries) || 5)
    if (diff.initializedNow || (!dsPush.enabled && !manual)) {
      return {
        skipped: false,
        initializedNow: diff.initializedNow,
        newEvents: diff.newEvents,
        attempted: 0,
        succeeded: 0,
        failed: 0,
        pendingTargets: countPendingTargets(queue, maxRetries),
      }
    }

    const retryBaseSeconds = Math.max(10, Number(dsPush.retryBaseSeconds) || 180)
    const delivery = await processDeliveryQueue({
      queue,
      activeTargetMap,
      maxRetries,
      retryBaseSeconds,
      nowMs,
      botRuntime,
      logTag: 'DeepSeek',
      buildPayload: async event => {
        const fallbackText = buildDeepSeekPushText([event])
        try {
          const img = await renderPushCard('deepseek_push', {
            notifications: [event],
            checkedAt: formatTime(nowIso),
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

    return {
      skipped: false,
      initializedNow: false,
      newEvents: diff.newEvents,
      attempted: delivery.attempted,
      succeeded: delivery.succeeded,
      failed: delivery.failed,
      pendingTargets: delivery.pendingTargets,
    }
  } finally {
    dsPollingLock = false
  }
}
