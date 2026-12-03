import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import chokidar from 'chokidar'
import { DEFAULT_CONFIG_FILE, USER_CONFIG_DIR, USER_CONFIG_FILE, PLUGIN_NAME } from './paths.js'

const SUPPORTED_LANGS = new Set(['en', 'zh', 'ko', 'ja', 'de'])

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
}

function deepMerge(target, source) {
  const out = { ...target }
  if (!isPlainObject(source)) return out
  for (const [k, v] of Object.entries(source)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else if (v !== undefined) {
      out[k] = Array.isArray(v) ? [...v] : v
    }
  }
  return out
}

function normalizeConfig(raw) {
  const cfg = deepMerge({}, raw)
  cfg.api = cfg.api || {}
  cfg.api.baseUrl = String(cfg.api.baseUrl || 'https://codexreset.dev').replace(/\/+$/, '')
  cfg.api.lang = SUPPORTED_LANGS.has(cfg.api.lang) ? cfg.api.lang : 'zh'
  cfg.api.timeoutMs = Math.max(3000, Math.min(60000, Number(cfg.api.timeoutMs) || 12000))
  cfg.api.cacheSeconds = Math.max(30, Math.min(3600, Number(cfg.api.cacheSeconds) || 60))
  cfg.api.proxy = String(cfg.api.proxy || '').trim()

  cfg.display = cfg.display || {}
  cfg.display.renderImage = cfg.display.renderImage !== false
  cfg.display.theme = cfg.display.theme === 'obsidian' ? 'obsidian' : 'clarity'
  const scaleNum = Number(cfg.display.renderScale)
  cfg.display.renderScale = Number.isFinite(scaleNum) ? Math.max(1, Math.min(2, scaleNum)) : 1.4
  cfg.display.imgType = cfg.display.imgType === 'jpeg' ? 'jpeg' : 'png'
  cfg.display.quality = Math.max(50, Math.min(100, Number(cfg.display.quality) || 92))
  cfg.display.timezone = String(cfg.display.timezone || 'Asia/Shanghai').trim() || 'Asia/Shanghai'
  cfg.display.historyPageSize = Math.max(3, Math.min(20, Number(cfg.display.historyPageSize) || 8))
  cfg.display.signalsLimit = Math.max(3, Math.min(20, Number(cfg.display.signalsLimit) || 8))
  cfg.display.replyQuote = Boolean(cfg.display.replyQuote)

  cfg.push = cfg.push || {}
  cfg.push.enabled = cfg.push.enabled !== false
  cfg.push.cron = String(cfg.push.cron || '2 */15 * * * *').trim() || '2 */15 * * * *'
  cfg.push.notifyGlobalReset = cfg.push.notifyGlobalReset !== false
  cfg.push.notifyBankedReset = cfg.push.notifyBankedReset !== false
  cfg.push.notifyServiceChange = cfg.push.notifyServiceChange !== false
  cfg.push.notifyConfirmedUpgrade = cfg.push.notifyConfirmedUpgrade !== false
  cfg.push.groups = Array.isArray(cfg.push.groups)
    ? [...new Set(cfg.push.groups.map(v => String(v).trim()).filter(Boolean))]
    : []
  cfg.push.privateUsers = Array.isArray(cfg.push.privateUsers)
    ? [...new Set(cfg.push.privateUsers.map(v => String(v).trim()).filter(Boolean))]
    : []

  return cfg
}

class ConfigManager {
  constructor() {
    this.cache = null
    this.watcher = null
    this.ensureUserConfig()
  }

  ensureUserConfig() {
    try {
      if (!fs.existsSync(USER_CONFIG_DIR)) {
        fs.mkdirSync(USER_CONFIG_DIR, { recursive: true })
      }
      if (!fs.existsSync(USER_CONFIG_FILE) && fs.existsSync(DEFAULT_CONFIG_FILE)) {
        fs.copyFileSync(DEFAULT_CONFIG_FILE, USER_CONFIG_FILE)
      }
    } catch (err) {
      globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 初始化用户配置失败：${err.message}`)
    }
  }

  readYaml(filePath) {
    if (!fs.existsSync(filePath)) return {}
    const text = fs.readFileSync(filePath, 'utf8')
    const parsed = YAML.parse(text)
    return isPlainObject(parsed) ? parsed : {}
  }

  load() {
    const def = this.readYaml(DEFAULT_CONFIG_FILE)
    const user = this.readYaml(USER_CONFIG_FILE)
    this.cache = normalizeConfig(deepMerge(def, user))
    this.startWatch()
    return this.cache
  }

  get() {
    return this.cache || this.load()
  }

  save(nextPatch) {
    const current = this.get()
    const merged = normalizeConfig(deepMerge(current, nextPatch))
    if (!fs.existsSync(USER_CONFIG_DIR)) {
      fs.mkdirSync(USER_CONFIG_DIR, { recursive: true })
    }
    const content = YAML.stringify(merged)
    const tmpFile = `${USER_CONFIG_FILE}.tmp`
    fs.writeFileSync(tmpFile, content, 'utf8')
    fs.renameSync(tmpFile, USER_CONFIG_FILE)
    this.cache = merged
    return merged
  }

  startWatch() {
    if (this.watcher || !fs.existsSync(USER_CONFIG_FILE)) return
    try {
      this.watcher = chokidar.watch(USER_CONFIG_FILE, { ignoreInitial: true })
      this.watcher.on('change', () => {
        try {
          this.cache = null
          this.load()
          globalThis.logger?.mark?.(`[${PLUGIN_NAME}] 配置文件已热重载`)
        } catch (err) {
          globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 重载配置失败：${err.message}`)
        }
      })
    } catch {}
  }

  close() {
    if (this.watcher) {
      this.watcher.close().catch(() => {})
      this.watcher = null
    }
  }
}

const config = new ConfigManager()
export { SUPPORTED_LANGS, normalizeConfig }
export default config
