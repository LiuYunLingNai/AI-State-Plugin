import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import chokidar from 'chokidar'
import { DEFAULT_CONFIG_FILE, USER_CONFIG_DIR, USER_CONFIG_FILE, PLUGIN_NAME } from './paths.js'

const SUPPORTED_LANGS = new Set(['en', 'zh', 'ko', 'ja', 'de'])
const SUPPORTED_THEMES = new Set(['sakura', 'starlight', 'clarity', 'obsidian'])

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
  cfg.display.theme = SUPPORTED_THEMES.has(cfg.display.theme) ? cfg.display.theme : 'sakura'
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

  cfg.gemini = cfg.gemini || {}
  cfg.gemini.enabled = cfg.gemini.enabled !== false

  cfg.gemini.api = cfg.gemini.api || {}
  cfg.gemini.api.baseUrl = String(cfg.gemini.api.baseUrl || 'https://geminireset.com').replace(/\/+$/, '')
  cfg.gemini.api.timeoutMs = Math.max(3000, Math.min(60000, Number(cfg.gemini.api.timeoutMs) || 12000))
  cfg.gemini.api.cacheSeconds = Math.max(30, Math.min(3600, Number(cfg.gemini.api.cacheSeconds) || 60))
  cfg.gemini.api.proxy = String(cfg.gemini.api.proxy || '').trim()
  cfg.gemini.api.inheritProxy = cfg.gemini.api.inheritProxy !== false
  cfg.gemini.api.staleMinutes = Math.max(5, Math.min(1440, Number(cfg.gemini.api.staleMinutes) || 30))

  cfg.gemini.push = cfg.gemini.push || {}
  cfg.gemini.push.enabled = cfg.gemini.push.enabled !== false
  cfg.gemini.push.cron = String(cfg.gemini.push.cron || '17 */12 * * * *').trim() || '17 */12 * * * *'
  cfg.gemini.push.notifyReset = cfg.gemini.push.notifyReset !== false
  cfg.gemini.push.notifyPromise = cfg.gemini.push.notifyPromise !== false
  cfg.gemini.push.notifyLimitChange = cfg.gemini.push.notifyLimitChange !== false
  cfg.gemini.push.notifyMonitorChange = Boolean(cfg.gemini.push.notifyMonitorChange)
  cfg.gemini.push.groups = Array.isArray(cfg.gemini.push.groups)
    ? [...new Set(cfg.gemini.push.groups.map(v => String(v).trim()).filter(Boolean))]
    : []
  cfg.gemini.push.privateUsers = Array.isArray(cfg.gemini.push.privateUsers)
    ? [...new Set(cfg.gemini.push.privateUsers.map(v => String(v).trim()).filter(Boolean))]
    : []
  cfg.gemini.push.retryBaseSeconds = Math.max(10, Math.min(3600, Number(cfg.gemini.push.retryBaseSeconds) || 180))
  cfg.gemini.push.maxRetries = Math.max(1, Math.min(20, Number(cfg.gemini.push.maxRetries) || 5))

  cfg.deepseek = cfg.deepseek || {}
  cfg.deepseek.enabled = cfg.deepseek.enabled !== false

  cfg.deepseek.api = cfg.deepseek.api || {}
  cfg.deepseek.api.baseUrl = String(cfg.deepseek.api.baseUrl || 'https://status.deepseek.com').replace(/\/+$/, '')
  cfg.deepseek.api.lang = cfg.deepseek.api.lang === 'en' ? 'en' : 'zh'
  cfg.deepseek.api.timeoutMs = Math.max(3000, Math.min(60000, Number(cfg.deepseek.api.timeoutMs) || 12000))
  cfg.deepseek.api.cacheSeconds = Math.max(30, Math.min(3600, Number(cfg.deepseek.api.cacheSeconds) || 60))
  cfg.deepseek.api.proxy = String(cfg.deepseek.api.proxy || '').trim()
  cfg.deepseek.api.inheritProxy = cfg.deepseek.api.inheritProxy !== false

  cfg.deepseek.push = cfg.deepseek.push || {}
  cfg.deepseek.push.enabled = cfg.deepseek.push.enabled !== false
  cfg.deepseek.push.cron = String(cfg.deepseek.push.cron || '35 */10 * * * *').trim() || '35 */10 * * * *'
  cfg.deepseek.push.notifyIncident = cfg.deepseek.push.notifyIncident !== false
  cfg.deepseek.push.notifyResolved = cfg.deepseek.push.notifyResolved !== false
  cfg.deepseek.push.groups = Array.isArray(cfg.deepseek.push.groups)
    ? [...new Set(cfg.deepseek.push.groups.map(v => String(v).trim()).filter(Boolean))]
    : []
  cfg.deepseek.push.privateUsers = Array.isArray(cfg.deepseek.push.privateUsers)
    ? [...new Set(cfg.deepseek.push.privateUsers.map(v => String(v).trim()).filter(Boolean))]
    : []
  cfg.deepseek.push.retryBaseSeconds = Math.max(10, Math.min(3600, Number(cfg.deepseek.push.retryBaseSeconds) || 180))
  cfg.deepseek.push.maxRetries = Math.max(1, Math.min(20, Number(cfg.deepseek.push.maxRetries) || 5))

  return cfg
}

export class ConfigManager {
  constructor({
    defaultConfigFile = DEFAULT_CONFIG_FILE,
    userConfigDir = USER_CONFIG_DIR,
    userConfigFile = USER_CONFIG_FILE,
    enableWatch = true,
  } = {}) {
    this.defaultConfigFile = defaultConfigFile
    this.userConfigDir = userConfigDir
    this.userConfigFile = userConfigFile
    this.enableWatch = enableWatch
    this.cache = null
    this.watcher = null
    this.ensureUserConfig()
  }

  ensureUserConfig() {
    try {
      if (!fs.existsSync(this.userConfigDir)) {
        fs.mkdirSync(this.userConfigDir, { recursive: true })
      }
      if (!fs.existsSync(this.userConfigFile) && fs.existsSync(this.defaultConfigFile)) {
        fs.copyFileSync(this.defaultConfigFile, this.userConfigFile)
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
    const def = this.readYaml(this.defaultConfigFile)
    const user = this.readYaml(this.userConfigFile)
    this.cache = normalizeConfig(deepMerge(def, user))
    if (this.enableWatch) this.startWatch()
    return this.cache
  }

  get() {
    return this.cache || this.load()
  }

  save(nextPatch) {
    const current = this.get()
    const merged = normalizeConfig(deepMerge(current, nextPatch))
    if (!fs.existsSync(this.userConfigDir)) {
      fs.mkdirSync(this.userConfigDir, { recursive: true })
    }
    const content = YAML.stringify(merged)
    const tmpFile = `${this.userConfigFile}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpFile, content, 'utf8')
    fs.renameSync(tmpFile, this.userConfigFile)
    this.cache = merged
    return merged
  }

  startWatch() {
    if (this.watcher || !fs.existsSync(this.userConfigFile)) return
    try {
      this.watcher = chokidar.watch(this.userConfigFile, { ignoreInitial: true })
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
export { SUPPORTED_LANGS, SUPPORTED_THEMES, normalizeConfig, deepMerge }
export default config
