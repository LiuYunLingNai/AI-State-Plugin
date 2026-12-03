import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './paths.js'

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

const DEFAULT_SUBSCRIPTIONS = {
  /** @type {Record<string, { enabled: boolean, botId?: string, updatedAt: string, updatedBy?: string }>} */
  groups: {},
}

const DEFAULT_PUSH_STATE = {
  initialized: false,
  lastPollAt: null,
  lastStatus: null,
  lastGlobalResetId: null,
  lastBankedResetId: null,
  lastVerifiedResetId: null,
  lastServiceIndicator: null,
  lastServiceLabel: null,
  pushedEventIds: [],
}

const DEFAULT_QUOTAS = {
  /** @type {Record<string, object>} */
  users: {},
}

export const subscriptionStore = {
  getAll() {
    return readJson('subscriptions.json', DEFAULT_SUBSCRIPTIONS)
  },

  setGroup(groupId, { enabled, botId, updatedBy } = {}) {
    const gid = String(groupId)
    const data = this.getAll()
    data.groups[gid] = {
      enabled: Boolean(enabled),
      botId: botId != null ? String(botId) : data.groups[gid]?.botId,
      updatedAt: new Date().toISOString(),
      updatedBy: updatedBy != null ? String(updatedBy) : undefined,
    }
    return writeJson('subscriptions.json', data).groups[gid]
  },

  isGroupEnabled(groupId) {
    const data = this.getAll()
    return Boolean(data.groups[String(groupId)]?.enabled)
  },

  getEnabledGroups() {
    const data = this.getAll()
    return Object.entries(data.groups)
      .filter(([, meta]) => meta?.enabled)
      .map(([groupId, meta]) => ({ groupId, botId: meta.botId }))
  },
}

export const pushStateStore = {
  get() {
    return { ...DEFAULT_PUSH_STATE, ...readJson('push_state.json', DEFAULT_PUSH_STATE) }
  },

  save(nextState) {
    const current = this.get()
    const merged = { ...current, ...nextState }
    if (Array.isArray(merged.pushedEventIds) && merged.pushedEventIds.length > 200) {
      merged.pushedEventIds = merged.pushedEventIds.slice(-200)
    }
    return writeJson('push_state.json', merged)
  },
}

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
