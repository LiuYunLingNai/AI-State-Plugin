import fs from 'node:fs'
import path from 'node:path'
import { APPS_DIR, PLUGIN_NAME } from './model/paths.js'

const files = fs
  .readdirSync(APPS_DIR)
  .filter(file => file.endsWith('.js'))
  .sort()

const apps = {}
const results = await Promise.allSettled(files.map(file => import(`./apps/${file}`)))

for (let i = 0; i < files.length; i++) {
  const name = files[i].replace(/\.js$/, '')
  const res = results[i]
  if (res.status !== 'fulfilled') {
    globalThis.logger?.error?.(`[${PLUGIN_NAME}] 载入 apps/${files[i]} 失败：${res.reason?.stack || res.reason}`)
    continue
  }
  const mod = res.value
  if (mod?.default) {
    apps[name] = mod.default
  }
}

globalThis.logger?.info?.(`[${PLUGIN_NAME}] 载入完成，共 ${Object.keys(apps).length} 个功能模块`)

export { apps }
