import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './paths.js'

const MAX_SEEN_EVENT_KEYS = 300
const MAX_PENDING_DELIVERIES = 60

export const DEFAULT_GEMINI_PUSH_STATE = {
  initialized: false,
  lastPollAt: null,
  lastSuccessPollAt: null,
  lastPollError: null,
  lastMonitorState: null,
  seenEventKeys: [],
  activePromiseKeys: [],
  /** @type {Array<{ eventKey: string, event: object, createdAt: string, targets: Record<string, object> }>} */
  pendingDeliveries: [],
  /** @type {Record<string, string>} 仅记录多 Bot 场景下各群最近触发的 botId */
  groupBots: {},
  lastDeliverySummary: null,
}

function normalizeState(raw) {
  const base = structuredClone(DEFAULT_GEMINI_PUSH_STATE)
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    seenEventKeys: Array.isArray(raw.seenEventKeys)
      ? [...new Set(raw.seenEventKeys.map(String))].slice(-MAX_SEEN_EVENT_KEYS)
      : [],
    activePromiseKeys: Array.isArray(raw.activePromiseKeys)
      ? [...new Set(raw.activePromiseKeys.map(String))]
      : [],
    pendingDeliveries: Array.isArray(raw.pendingDeliveries)
      ? raw.pendingDeliveries.slice(-MAX_PENDING_DELIVERIES)
      : [],
    groupBots: raw.groupBots && typeof raw.groupBots === 'object' ? { ...raw.groupBots } : {},
  }
}

export function createGeminiPushStateStore(dataDir = DATA_DIR, filename = 'gemini_push_state.json') {
  const resolvePath = () => path.join(dataDir, filename)

  function ensureDir() {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true })
    }
  }

  return {
    filePath: resolvePath(),

    get() {
      const fp = resolvePath()
      if (!fs.existsSync(fp)) return normalizeState(null)
      try {
        const raw = JSON.parse(fs.readFileSync(fp, 'utf8'))
        return normalizeState(raw)
      } catch {
        return normalizeState(null)
      }
    },

    save(nextState) {
      ensureDir()
      const current = this.get()
      const merged = normalizeState({ ...current, ...nextState })
      const fp = resolvePath()
      const tmp = `${fp}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8')
      fs.renameSync(tmp, fp)
      return merged
    },

    rememberGroupBot(groupId, botId) {
      if (groupId == null || botId == null) return
      const current = this.get()
      current.groupBots[String(groupId)] = String(botId)
      this.save({ groupBots: current.groupBots })
    },

    /**
     * 群取消订阅后立即清理其在待重试队列中的目标记录
     */
    removeTargetFromQueue(targetKey) {
      const current = this.get()
      let changed = false
      const nextQueue = []
      for (const item of current.pendingDeliveries) {
        if (item?.targets && targetKey in item.targets) {
          delete item.targets[targetKey]
          changed = true
        }
        const hasPending = Object.values(item?.targets || {}).some(t => t?.status !== 'sent')
        if (hasPending) nextQueue.push(item)
        else if (item?.targets) changed = true
      }
      if (changed) {
        this.save({ pendingDeliveries: nextQueue })
      }
      return changed
    },
  }
}

const geminiPushStateStore = createGeminiPushStateStore()
export { MAX_SEEN_EVENT_KEYS, MAX_PENDING_DELIVERIES }
export default geminiPushStateStore
