import config from './config.js'
import { getGeminiFeed, getGeminiHealth, getGeminiStatus } from './gemini-api.js'
import geminiPushStateStore, { MAX_PENDING_DELIVERIES } from './gemini-store.js'
import { formatTime } from './formatter.js'
import {
  buildGeminiPushText,
  evaluateGeminiMonitor,
  getGeminiKindMeta,
  normalizeGeminiResetEvent,
  normalizePendingPromise,
  truncateForCard,
} from './gemini-formatter.js'
import { renderTemplate } from './render.js'
import { PLUGIN_NAME } from './paths.js'

/**
 * 严谨判定各云崽适配器（TRSS / ICQQ / OneBot / Lagrange / QQBot / DingTalk）sendMsg 返回值是否成功
 */
export function isAdapterSendSuccess(raw) {
  if (raw === false || raw === null || raw === undefined) return false
  if (Array.isArray(raw)) {
    return raw.length > 0 && raw.every(item => isAdapterSendSuccess(item))
  }
  if (typeof raw === 'object') {
    if (raw.error) return false
    if (raw.ok === false) return false
    if (raw.status === 'failed' || raw.status === 'error') return false
    if (typeof raw.retcode === 'number' && raw.retcode !== 0) return false
  }
  return true
}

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

  const groups = [...new Set((gPush.groups || []).map(gid => String(gid).trim()).filter(Boolean))].map(groupId => ({
    targetKey: `group:${groupId}`,
    type: 'group',
    id: groupId,
    botId: groupBots[groupId] || null,
  }))

  const privateUsers = [...new Set((gPush.privateUsers || []).map(uid => String(uid).trim()).filter(Boolean))].map(userId => ({
    targetKey: `private:${userId}`,
    type: 'private',
    id: userId,
    botId: null,
  }))

  return { groups, privateUsers, all: [...groups, ...privateUsers] }
}

function resolveGroupSender(groupId, preferredBotId, Bot = globalThis.Bot) {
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

function resolveFriendSender(userId, Bot = globalThis.Bot) {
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

async function sendToTarget(target, payload, Bot = globalThis.Bot) {
  const sender = target.type === 'group'
    ? resolveGroupSender(target.id, target.botId, Bot)
    : resolveFriendSender(target.id, Bot)

  if (!sender) {
    return { ok: false, error: `未找到可用 Bot 实例（${target.targetKey}）` }
  }
  try {
    const raw = await sender.sendMsg(payload)
    if (!isAdapterSendSuccess(raw)) {
      return { ok: false, error: `适配器返回发送失败：${typeof raw === 'object' ? JSON.stringify(raw) : String(raw)}` }
    }
    return { ok: true, error: null }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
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

    // 1) 拉取 status.json（必需）；首次建立基线时同时要求 feed.xml 成功，避免后续补推历史 RSS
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

    // 2) 检测增量事件
    const diff = detectGeminiUpdates(prevState, statusRes.data, feedRes?.data || null, gPush, {
      healthData: healthRes?.data || null,
      nowMs,
      staleMinutes: gCfg.api?.staleMinutes,
    })

    // 3) 同步当前活跃目标，裁剪已退订目标的待发送任务
    const targetsInfo = getGeminiPushTargets(cfg, stateStore)
    const activeTargetMap = new Map(targetsInfo.all.map(t => [t.targetKey, t]))

    let queue = Array.isArray(prevState.pendingDeliveries)
      ? structuredClone(prevState.pendingDeliveries)
      : []

    for (const item of queue) {
      for (const tk of Object.keys(item.targets || {})) {
        if (!activeTargetMap.has(tk)) delete item.targets[tk]
      }
    }

    // 4) 若非首次建基线，将新观察到的事件按当前活跃目标加入待发送队列（每个目标初始均为 pending，绝不提前标记成功）
    if (!diff.initializedNow && diff.newEvents.length > 0 && targetsInfo.all.length > 0) {
      const existingKeys = new Set(queue.map(q => q.eventKey))
      for (const ev of diff.newEvents) {
        if (existingKeys.has(ev.eventKey)) continue
        const targetStates = {}
        for (const t of targetsInfo.all) {
          targetStates[t.targetKey] = {
            status: 'pending',
            attempts: 0,
            lastAttemptAt: null,
            nextRetryAt: null,
            lastError: null,
            sentAt: null,
          }
        }
        queue.push({
          eventKey: ev.eventKey,
          event: ev,
          createdAt: nowIso,
          targets: targetStates,
        })
        existingKeys.add(ev.eventKey)
      }
    }

    // 限制队列长度避免无限增长
    if (queue.length > MAX_PENDING_DELIVERIES) {
      queue = queue.slice(-MAX_PENDING_DELIVERIES)
    }

    // 先保存“已观察到的事件”与“待发送队列”（注意：所有新目标状态为 pending，不是 sent）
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

    // 5) 若推送总开关关闭（即便 manual 检查）或首次建基线，不发送消息
    if (diff.initializedNow || (!gPush.enabled && !manual)) {
      return {
        skipped: false,
        initializedNow: diff.initializedNow,
        newEvents: diff.newEvents,
        attempted: 0,
        succeeded: 0,
        failed: 0,
        pendingTargets: countPendingTargets(queue, gPush.maxRetries || 5),
        monitor: diff.monitor,
      }
    }

    // 6) 逐事件、逐目标发送（遵守退避与最大重试次数；成功目标标记 sent，失败目标留待下次重试）
    const maxRetries = Math.max(1, Number(gPush.maxRetries) || 5)
    const retryBaseSeconds = Math.max(10, Number(gPush.retryBaseSeconds) || 180)
    let attempted = 0
    let succeeded = 0
    let failed = 0

    for (const item of queue) {
      const dueEntries = Object.entries(item.targets || {}).filter(([tk, st]) => {
        if (!activeTargetMap.has(tk)) return false
        if (!st || st.status === 'sent') return false
        if ((st.attempts || 0) >= maxRetries) return false
        if (st.nextRetryAt) {
          const retryAtMs = Date.parse(st.nextRetryAt)
          if (!Number.isNaN(retryAtMs) && nowMs < retryAtMs) return false
        }
        return true
      })

      if (!dueEntries.length) continue

      const fallbackText = buildGeminiPushText([item.event], diff.monitor)
      let payload = fallbackText
      try {
        const img = await renderPushCard('gemini_push', {
          notifications: [item.event],
          monitor: diff.monitor,
          checkedAt: formatTime(nowIso),
        })
        if (img) payload = img
      } catch {}

      for (const [tk, st] of dueEntries) {
        const target = activeTargetMap.get(tk)
        attempted += 1
        const res = await sendToTarget(target, payload, botRuntime)
        st.attempts = (st.attempts || 0) + 1
        st.lastAttemptAt = nowIso
        if (res.ok) {
          st.status = 'sent'
          st.sentAt = nowIso
          st.nextRetryAt = null
          st.lastError = null
          succeeded += 1
        } else {
          st.status = 'pending'
          st.lastError = res.error
          const backoffSec = Math.min(3600, retryBaseSeconds * (2 ** (st.attempts - 1)))
          st.nextRetryAt = new Date(nowMs + backoffSec * 1000).toISOString()
          failed += 1
          globalThis.logger?.warn?.(`[${PLUGIN_NAME}] Gemini 推送目标 ${tk} 失败（第 ${st.attempts}/${maxRetries} 次）：${res.error}`)
        }
      }
    }

    // 清理已完成或所有剩余目标均达上限的条目
    const remainingQueue = queue.filter(item =>
      Object.entries(item.targets || {}).some(
        ([tk, st]) => activeTargetMap.has(tk) && st.status !== 'sent' && (st.attempts || 0) < maxRetries
      )
    )

    const pendingTargets = countPendingTargets(remainingQueue, maxRetries)
    const deliverySummary = attempted > 0
      ? {
          at: nowIso,
          attempted,
          succeeded,
          failed,
          pendingTargets,
        }
      : prevState.lastDeliverySummary

    stateStore.save({
      pendingDeliveries: remainingQueue,
      lastDeliverySummary: deliverySummary,
    })

    return {
      skipped: false,
      initializedNow: false,
      newEvents: diff.newEvents,
      attempted,
      succeeded,
      failed,
      pendingTargets,
      monitor: diff.monitor,
    }
  } finally {
    geminiPollingLock = false
  }
}

function countPendingTargets(queue, maxRetries) {
  let count = 0
  for (const item of queue || []) {
    for (const st of Object.values(item.targets || {})) {
      if (st && st.status !== 'sent' && (st.attempts || 0) < maxRetries) count += 1
    }
  }
  return count
}
