import { PLUGIN_NAME } from './paths.js'

export const MAX_PENDING_DELIVERIES = 60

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

export function buildTargetList({ groups = [], privateUsers = [], groupBots = {} } = {}) {
  const groupTargets = [...new Set((groups || []).map(gid => String(gid).trim()).filter(Boolean))].map(groupId => ({
    targetKey: `group:${groupId}`,
    type: 'group',
    id: groupId,
    botId: groupBots[groupId] || null,
  }))
  const privateTargets = [...new Set((privateUsers || []).map(uid => String(uid).trim()).filter(Boolean))].map(userId => ({
    targetKey: `private:${userId}`,
    type: 'private',
    id: userId,
    botId: null,
  }))
  return {
    groups: groupTargets,
    privateUsers: privateTargets,
    all: [...groupTargets, ...privateTargets],
  }
}

export function resolveGroupSender(groupId, preferredBotId, Bot = globalThis.Bot) {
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

export function resolveFriendSender(userId, Bot = globalThis.Bot) {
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

export async function sendToTarget(target, payload, Bot = globalThis.Bot) {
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

export function countPendingTargets(queue, maxRetries = 5) {
  let count = 0
  for (const item of queue || []) {
    for (const st of Object.values(item.targets || {})) {
      if (st && st.status !== 'sent' && (st.attempts || 0) < maxRetries) count += 1
    }
  }
  return count
}

/**
 * 裁剪已退订目标，并将新增事件以 pending 状态入队（不提前标记成功）
 */
export function syncAndEnqueueDeliveries({
  prevQueue = [],
  newEvents = [],
  activeTargets = [],
  nowIso = new Date().toISOString(),
  maxQueueSize = MAX_PENDING_DELIVERIES,
} = {}) {
  const activeTargetMap = new Map(activeTargets.map(t => [t.targetKey, t]))
  let queue = Array.isArray(prevQueue) ? structuredClone(prevQueue) : []

  // 裁剪已退订目标
  for (const item of queue) {
    for (const tk of Object.keys(item.targets || {})) {
      if (!activeTargetMap.has(tk)) delete item.targets[tk]
    }
  }

  // 新事件按活跃目标入队
  if (newEvents.length > 0 && activeTargets.length > 0) {
    const existingKeys = new Set(queue.map(q => q.eventKey))
    for (const ev of newEvents) {
      if (!ev?.eventKey || existingKeys.has(ev.eventKey)) continue
      const targetStates = {}
      for (const t of activeTargets) {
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

  if (queue.length > maxQueueSize) {
    queue = queue.slice(-maxQueueSize)
  }
  return { queue, activeTargetMap }
}

/**
 * 逐事件、逐目标投递并执行指数退避重试，返回更新后的队列与发送统计
 */
export async function processDeliveryQueue({
  queue = [],
  activeTargetMap,
  maxRetries = 5,
  retryBaseSeconds = 180,
  nowMs = Date.now(),
  buildPayload,
  botRuntime = globalThis.Bot,
  logTag = 'Push',
} = {}) {
  const nowIso = new Date(nowMs).toISOString()
  let attempted = 0
  let succeeded = 0
  let failed = 0
  let sentGroups = 0
  let sentUsers = 0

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

    const payload = await buildPayload(item.event)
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
        if (target.type === 'group') sentGroups += 1
        else sentUsers += 1
      } else {
        st.status = 'pending'
        st.lastError = res.error
        const backoffSec = Math.min(3600, retryBaseSeconds * (2 ** (st.attempts - 1)))
        st.nextRetryAt = new Date(nowMs + backoffSec * 1000).toISOString()
        failed += 1
        globalThis.logger?.warn?.(
          `[${PLUGIN_NAME}][${logTag}] 推送目标 ${tk} 失败（第 ${st.attempts}/${maxRetries} 次）：${res.error}`
        )
      }
    }
  }

  const remainingQueue = queue.filter(item =>
    Object.entries(item.targets || {}).some(
      ([tk, st]) => activeTargetMap.has(tk) && st.status !== 'sent' && (st.attempts || 0) < maxRetries
    )
  )

  return {
    remainingQueue,
    attempted,
    succeeded,
    failed,
    sentGroups,
    sentUsers,
    pendingTargets: countPendingTargets(remainingQueue, maxRetries),
  }
}

export function pruneTargetFromQueue(queue, targetKey) {
  let changed = false
  const nextQueue = []
  for (const item of queue || []) {
    if (item?.targets && targetKey in item.targets) {
      delete item.targets[targetKey]
      changed = true
    }
    const hasPending = Object.values(item?.targets || {}).some(t => t?.status !== 'sent')
    if (hasPending) nextQueue.push(item)
    else if (item?.targets) changed = true
  }
  return { nextQueue, changed }
}
