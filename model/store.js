import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './paths.js'
import { MAX_PENDING_DELIVERIES, pruneTargetFromQueue } from './delivery.js'

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
  }
}

function readJson(filename, fallback) {
  ensureDataDir()
  const fp = path.join(DATA_DIR, filename)
  if (!fs.existsSync(fp)) return structuredClone(fallback)
  try {
    const raw = fs.readFileSync(fp, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : structuredClone(fallback)
  } catch {
    return structuredClone(fallback)
  }
}

function writeJson(filename, data) {
  ensureDataDir()
  const fp = path.join(DATA_DIR, filename)
  const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, fp)
  return data
}

const DEFAULT_PUSH_STATE = {
  initialized: false,
  lastPollAt: null,
  lastSuccessPollAt: null,
  lastPollError: null,
  lastStatus: null,
  lastGlobalResetId: null,
  lastBankedResetId: null,
  lastVerifiedResetId: null,
  lastServiceIndicator: null,
  lastServiceLabel: null,
  pushedEventIds: [],
  pendingDeliveries: [],
  lastDeliverySummary: null,
  /** @type {Record<string, string>} 仅记录多 Bot 场景下各群最近触发的 botId，用于优先选 Bot 发送 */
  groupBots: {},
}

const DEFAULT_QUOTAS = {
  /** @type {Record<string, object>} */
  users: {},
}

export function createCodexPushStateStore(dataDir = DATA_DIR, filename = 'push_state.json') {
  const readState = () => {
    const fp = path.join(dataDir, filename)
    if (!fs.existsSync(fp)) return structuredClone(DEFAULT_PUSH_STATE)
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : structuredClone(DEFAULT_PUSH_STATE)
    } catch {
      return structuredClone(DEFAULT_PUSH_STATE)
    }
  }

  const writeState = data => {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })
    const fp = path.join(dataDir, filename)
    const tmp = `${fp}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    fs.renameSync(tmp, fp)
    return data
  }

  return {
    get() {
      const raw = readState()
      return {
        ...DEFAULT_PUSH_STATE,
        ...raw,
        pendingDeliveries: Array.isArray(raw?.pendingDeliveries)
          ? raw.pendingDeliveries.slice(-MAX_PENDING_DELIVERIES)
          : [],
        groupBots: raw?.groupBots && typeof raw.groupBots === 'object' ? { ...raw.groupBots } : {},
      }
    },

    save(nextState) {
      const current = this.get()
      const merged = { ...current, ...nextState }
      if (Array.isArray(merged.pushedEventIds) && merged.pushedEventIds.length > 200) {
        merged.pushedEventIds = merged.pushedEventIds.slice(-200)
      }
      if (Array.isArray(merged.pendingDeliveries) && merged.pendingDeliveries.length > MAX_PENDING_DELIVERIES) {
        merged.pendingDeliveries = merged.pendingDeliveries.slice(-MAX_PENDING_DELIVERIES)
      }
      return writeState(merged)
    },

    rememberGroupBot(groupId, botId) {
      if (groupId == null || botId == null) return
      const current = this.get()
      current.groupBots[String(groupId)] = String(botId)
      writeState(current)
    },

    removeTargetFromQueue(targetKey) {
      const current = this.get()
      const { nextQueue, changed } = pruneTargetFromQueue(current.pendingDeliveries, targetKey)
      if (changed) this.save({ pendingDeliveries: nextQueue })
      return changed
    },
  }
}

export const pushStateStore = createCodexPushStateStore()

export const quotaStore = {
  getAll() {
    return readJson('user_quotas.json', DEFAULT_QUOTAS)
  },

  getUser(userId) {
    const data = this.getAll()
    return data.users[String(userId)] || null
  },

  setUser(userId, record) {
    const data = this.getAll()
    data.users[String(userId)] = {
      ...record,
      savedAt: new Date().toISOString(),
    }
    writeJson('user_quotas.json', data)
    return data.users[String(userId)]
  },

  clearUser(userId) {
    const data = this.getAll()
    const key = String(userId)
    const existed = key in data.users
    delete data.users[key]
    if (existed) writeJson('user_quotas.json', data)
    return existed
  },
}
