import config from './config.js'
import { getGeminiFeed, getGeminiHealth, getGeminiStatus } from './gemini-api.js'
import geminiPushStateStore from './gemini-store.js'
import { formatTime } from './formatter.js'
import {
  buildGeminiPushText,
  evaluateGeminiMonitor,
  getGeminiKindMeta,
  normalizeGeminiResetEvent,
  normalizePendingPromise,
  truncateForCard,
} from './gemini-formatter.js'
import {
  buildTargetList,
  countPendingTargets,
  isAdapterSendSuccess,
  processDeliveryQueue,
  syncAndEnqueueDeliveries,
} from './delivery.js'
import { renderTemplate } from './render.js'
import { PLUGIN_NAME } from './paths.js'

export { isAdapterSendSuccess }

function buildResetNotification(ev) {
  const fulfillsNote = ev.fulfills ? ` · 对应预告 ${ev.fulfills}` : ''
  return {
    eventKey: ev.eventKey,
    kind: 'reset',
    tone: 'emerald',
    badge: '已确认重置',
    headline: `${ev.number ? `#${ev.number} ` : ''}${ev.title}`,
    detail: `时间：${ev.postedAtText} | 模型：${ev.models} | 方案：${ev.plans} | ${ev.review.short}${fulfillsNote}`,
    author: ev.author,
    quoteCard: ev.quoteCard,
    quoteFull: ev.quoteFull,
    sourceUrl: ev.sourceUrl,
    eventId: ev.id || ev.sourceId,
    publishedAtMs: ev.postedAt ? Date.parse(ev.postedAt) || 0 : 0,
  }
}

function buildPromiseNotification(p) {
  return {
    eventKey: p.eventKey,
    kind: 'promise',
    tone: 'amber',
    badge: '重置预告',
    headline: p.title,
    detail: `发布时间：${p.postedAtText}${p.author ? ` | 来源：${p.author}` : ''}（待兑现预告，非已生效重置）`,
    author: p.author,
    quoteCard: p.quoteCard,
    quoteFull: p.quoteFull,
    sourceUrl: p.sourceUrl,
    eventId: p.id || p.sourceId,
    publishedAtMs: p.postedAt ? Date.parse(p.postedAt) || 0 : 0,
  }
}

function buildRssNotification(item) {
  const km = getGeminiKindMeta(item.kind, item.kindLabel)
  const publishedAtText = item.publishedAt ? formatTime(item.publishedAt) : (item.pubDateRaw || '未知')
  const author = item.author ? `@${String(item.author).replace(/^@/, '')}` : ''
  const quoteFull = String(item.quote || '').trim()
  const detailParts = [`发布时间：${publishedAtText}`]
  if (author) detailParts.push(`来源：${author}`)
  if (item.kind === 'promise') detailParts.push('待兑现预告，非已生效重置')
  else if (item.kind === 'limit_change') detailParts.push('额度/缓存规则调整，不等同于额度重置')

  return {
    eventKey: item.eventKey,
    kind: item.kind,
    tone: km.tone,
    badge: item.kind === 'other' && item.kindLabel ? item.kindLabel : km.label,
    headline: item.title,
    detail: detailParts.join(' | '),
    author,
    quoteCard: truncateForCard(quoteFull || item.summary, 240),
    quoteFull: quoteFull || item.summary,
    sourceUrl: item.sourceUrl || item.link,
    eventId: item.eventId || item.sourceId || item.guid,
    publishedAtMs: item.publishedAtMs > 0 ? item.publishedAtMs : 0,
  }
}

function isKindEnabled(kind, pushCfg) {
  if (kind === 'reset') return pushCfg.notifyReset !== false
  if (kind === 'promise') return pushCfg.notifyPromise !== false
  if (kind === 'limit_change') return pushCfg.notifyLimitChange !== false
  if (kind === 'monitor_change') return Boolean(pushCfg.notifyMonitorChange)
  return false
}

/**
 * 纯函数：合并 /api/v1/status.json 与 /feed.xml 候选事件，按稳定事件键去重并计算增量变更
 */
export function detectGeminiUpdates(prevState, statusData, feedData = null, pushCfg = {}, { healthData = null, nowMs = Date.now(), staleMinutes } = {}) {
  const monitor = evaluateGeminiMonitor(statusData, healthData, { nowMs, staleMinutes })
  const candidatesByKey = new Map()

  // 1) 先收录 RSS 中的全部近期事件（防止两次轮询之间出现多条事件漏报）
  const rssItems = Array.isArray(feedData?.items) ? feedData.items : []
  for (const item of rssItems) {
    if (!item?.eventKey) continue
    candidatesByKey.set(item.eventKey, buildRssNotification(item))
  }

  // 2) 再用 status.json 的结构化事件覆盖/补充同 eventKey 条目（同来源去重，保留更丰富的 models/plans/review 信息）
  const lastReset = normalizeGeminiResetEvent(statusData?.last_reset, { nowMs })
  if (lastReset?.eventKey) {
    candidatesByKey.set(lastReset.eventKey, buildResetNotification(lastReset))
  }

  const pendingPromises = Array.isArray(statusData?.pending_promises)
    ? statusData.pending_promises.map(p => normalizePendingPromise(p, { nowMs })).filter(Boolean)
    : []
  const activePromiseKeys = []
  for (const p of pendingPromises) {
    if (!p.eventKey) continue
    activePromiseKeys.push(p.eventKey)
    if (!candidatesByKey.has(p.eventKey)) {
      candidatesByKey.set(p.eventKey, buildPromiseNotification(p))
    }
  }

  const seenSet = new Set(Array.isArray(prevState?.seenEventKeys) ? prevState.seenEventKeys : [])

  // 首次运行：只建立基线，绝不补发历史事件
  if (!prevState?.initialized) {
    for (const key of candidatesByKey.keys()) seenSet.add(key)
    return {
      initializedNow: true,
      monitor,
      newEvents: [],
      nextSeenEventKeys: [...seenSet],
      nextActivePromiseKeys: activePromiseKeys,
      nextMonitorState: monitor.state,
    }
  }

  const newEvents = []
  for (const [key, ev] of candidatesByKey.entries()) {
    if (seenSet.has(key)) continue
    seenSet.add(key)
    if (isKindEnabled(ev.kind, pushCfg)) {
      newEvents.push(ev)
    }
  }

  // 按时间正序推送多条新事件
  newEvents.sort((a, b) => (a.publishedAtMs || 0) - (b.publishedAtMs || 0))

  // 可选：数据源监控状态变更（明确标为数据源监控，非 Google 官方服务状态）
  if (
    pushCfg.notifyMonitorChange &&
    prevState.lastMonitorState &&
    monitor.state !== prevState.lastMonitorState &&
    monitor.state !== 'unknown'
  ) {
    const isRecovered = monitor.state === 'ok'
    const monKey = `monitor:${monitor.state}:${Math.floor(nowMs / 60000)}`
    newEvents.push({
      eventKey: monKey,
      kind: 'monitor_change',
      tone: isRecovered ? 'emerald' : monitor.tone,
      badge: isRecovered ? '数据源恢复' : '数据源监控提示',
      headline: `GeminiReset 追踪器状态变更：${monitor.label}`,
      detail: monitor.detail,
      author: '',
      quoteCard: '',
      quoteFull: '',
      sourceUrl: 'https://geminireset.com/api/v1/health.json',
      eventId: '',
      publishedAtMs: nowMs,
    })
  }

  return {
    initializedNow: false,
    monitor,
    newEvents,
    nextSeenEventKeys: [...seenSet],
    nextActivePromiseKeys: activePromiseKeys,
    nextMonitorState: monitor.state,
  }
}

export function getGeminiPushTargets(cfgOverride, store = geminiPushStateStore) {
  const cfg = cfgOverride || config.get()
  const gPush = cfg.gemini?.push || {}
  const groupBots = store.get().groupBots || {}
  return buildTargetList({
    groups: gPush.groups || [],
    privateUsers: gPush.privateUsers || [],
    groupBots,
  })
}

let geminiPollingLock = false

/**
 * 执行一次 Gemini 轮询检测、增量入队与逐目标发送/重试
 */
export async function pollAndNotifyGemini({
  force = false,
  manual = false,
  nowMs = Date.now(),
  cfgOverride = null,
  stateStore = geminiPushStateStore,
  fetchStatus = getGeminiStatus,
  fetchFeed = getGeminiFeed,
  fetchHealth = getGeminiHealth,
  renderPushCard = renderTemplate,
  botRuntime = globalThis.Bot,
} = {}) {
  const cfg = cfgOverride || config.get()
  const gCfg = cfg.gemini || {}
  const gPush = gCfg.push || {}

  if (!gCfg.enabled) {
    return { skipped: true, reason: 'gemini_disabled', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }
  if (!manual && !gPush.enabled) {
    return { skipped: true, reason: 'push_disabled', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }
  if (geminiPollingLock) {
    return { skipped: true, reason: 'busy', newEvents: [], attempted: 0, succeeded: 0, failed: 0, pendingTargets: 0 }
  }

  geminiPollingLock = true
  const nowIso = new Date(nowMs).toISOString()

  try {
    const prevState = stateStore.get()

    let statusRes
    try {
      statusRes = await fetchStatus({ force, cfgOverride: cfg })
    } catch (err) {
      stateStore.save({ lastPollAt: nowIso, lastPollError: `status.json 拉取失败：${err.message}` })
      throw err
    }

    let feedRes = null
    try {
      feedRes = await fetchFeed({ force, cfgOverride: cfg })
    } catch (err) {
      if (!prevState.initialized) {
        stateStore.save({ lastPollAt: nowIso, lastPollError: `首次建基线时 feed.xml 拉取失败：${err.message}` })
        throw err
      }
      globalThis.logger?.warn?.(`[${PLUGIN_NAME}] Gemini feed.xml 拉取失败，本次仅使用 status.json：${err.message}`)
    }

    let healthRes = null
    try {
      healthRes = await fetchHealth({ force: false, cfgOverride: cfg })
    } catch {}

    const diff = detectGeminiUpdates(prevState, statusRes.data, feedRes?.data || null, gPush, {
      healthData: healthRes?.data || null,
      nowMs,
      staleMinutes: gCfg.api?.staleMinutes,
    })

    const targetsInfo = getGeminiPushTargets(cfg, stateStore)
    const { queue, activeTargetMap } = syncAndEnqueueDeliveries({
      prevQueue: prevState.pendingDeliveries,
      newEvents: diff.initializedNow ? [] : diff.newEvents,
      activeTargets: targetsInfo.all,
      nowIso,
    })

    stateStore.save({
      initialized: true,
      lastPollAt: nowIso,
      lastSuccessPollAt: nowIso,
      lastPollError: null,
      lastMonitorState: diff.nextMonitorState,
      seenEventKeys: diff.nextSeenEventKeys,
      activePromiseKeys: diff.nextActivePromiseKeys,
      pendingDeliveries: queue,
    })

    const maxRetries = Math.max(1, Number(gPush.maxRetries) || 5)
    if (diff.initializedNow || (!gPush.enabled && !manual)) {
      return {
        skipped: false,
        initializedNow: diff.initializedNow,
        newEvents: diff.newEvents,
        attempted: 0,
        succeeded: 0,
        failed: 0,
        pendingTargets: countPendingTargets(queue, maxRetries),
        monitor: diff.monitor,
      }
    }

    const retryBaseSeconds = Math.max(10, Number(gPush.retryBaseSeconds) || 180)
    const delivery = await processDeliveryQueue({
      queue,
      activeTargetMap,
      maxRetries,
      retryBaseSeconds,
      nowMs,
      botRuntime,
      logTag: 'Gemini',
      buildPayload: async event => {
        const fallbackText = buildGeminiPushText([event], diff.monitor)
        try {
          const img = await renderPushCard('gemini_push', {
            notifications: [event],
            monitor: diff.monitor,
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
      monitor: diff.monitor,
    }
  } finally {
    geminiPollingLock = false
  }
}
