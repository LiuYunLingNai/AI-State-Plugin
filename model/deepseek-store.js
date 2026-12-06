import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './paths.js'
import { MAX_PENDING_DELIVERIES, pruneTargetFromQueue } from './delivery.js'

const MAX_SEEN_EVENT_KEYS = 300

export const DEFAULT_DEEPSEEK_PUSH_STATE = {
  initialized: false,
  lastPollAt: null,
  lastSuccessPollAt: null,
  lastPollError: null,
  seenEventKeys: [],
  pendingDeliveries: [],
  groupBots: {},
  lastDeliverySummary: null,
}

function normalizeState(raw) {
  const base = structuredClone(DEFAULT_DEEPSEEK_PUSH_STATE)
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    ...raw,
    seenEventKeys: Array.isArray(raw.seenEventKeys)
      ? [...new Set(raw.seenEventKeys.map(String))].slice(-MAX_SEEN_EVENT_KEYS)
      : [],
    pendingDeliveries: Array.isArray(raw.pendingDeliveries)
      ? raw.pendingDeliveries.slice(-MAX_PENDING_DELIVERIES)
      : [],
    groupBots: raw.groupBots && typeof raw.groupBots === 'object' ? { ...raw.groupBots } : {},
  }
}

export function createDeepSeekPushStateStore(dataDir = DATA_DIR, filename = 'deepseek_push_state.json') {
  const resolvePath = () => path.join(dataDir, filename)

  return {
    filePath: resolvePath(),

    get() {
      const fp = resolvePath()
      if (!fs.existsSync(fp)) return normalizeState(null)
      try {
        return normalizeState(JSON.parse(fs.readFileSync(fp, 'utf8')))
      } catch {
        return normalizeState(null)
      }
    },

    save(nextState) {
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
      const merged = normalizeState({ ...this.get(), ...nextState })
      const fp = resolvePath()
      const tmp = `${fp}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8')
      fs.renameSync(tmp, fp)
      return merged
    },

    rememberGroupBot(groupId, botId) {
      if (groupId == null || botId == null) return
      const cur = this.get()
      cur.groupBots[String(groupId)] = String(botId)
      this.save({ groupBots: cur.groupBots })
    },

    removeTargetFromQueue(targetKey) {
      const cur = this.get()
      const { nextQueue, changed } = pruneTargetFromQueue(cur.pendingDeliveries, targetKey)
      if (changed) this.save({ pendingDeliveries: nextQueue })
      return changed
    },
  }
}

const deepSeekPushStateStore = createDeepSeekPushStateStore()
export default deepSeekPushStateStore
