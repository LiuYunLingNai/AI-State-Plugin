import path from 'node:path'
import { pathToFileURL } from 'node:url'
import config from './config.js'
import { CSS_DIR, HTML_DIR, IMAGES_DIR, PLUGIN_NAME } from './paths.js'

let puppeteerPromise = null
async function getPuppeteer() {
  if (!puppeteerPromise) {
    puppeteerPromise = import('../../../lib/puppeteer/puppeteer.js')
      .then(m => m.default || m)
      .catch(err => {
        globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 加载 Puppeteer 渲染器失败：${err.message}`)
        return null
      })
  }
  return puppeteerPromise
}

/**
 * 渲染插件卡片模板，失败自动回退纯文字
 * @param {string} templateName resources/html/<templateName>.html
 * @param {object} data 模板数据
 * @returns {Promise<any|null>} segment.image 或 null
 */
export async function renderTemplate(templateName, data = {}) {
  const cfg = config.get()
  if (!cfg.display.renderImage) return null

  const puppeteer = await getPuppeteer()
  if (!puppeteer || typeof puppeteer.screenshot !== 'function') return null

  const tplFile = path.join(HTML_DIR, `${templateName}.html`)
  const cssHref = pathToFileURL(path.join(CSS_DIR, 'common.css')).href
  const assets = {
    codexChibi: pathToFileURL(path.join(IMAGES_DIR, 'codex-chibi.webp')).href,
    geminiChibi: pathToFileURL(path.join(IMAGES_DIR, 'gemini-chibi.webp')).href,
    deepseekChibi: pathToFileURL(path.join(IMAGES_DIR, 'deepseek-chibi.webp')).href,
    openaiLogo: pathToFileURL(path.join(IMAGES_DIR, 'logo-openai.svg')).href,
    geminiLogo: pathToFileURL(path.join(IMAGES_DIR, 'logo-gemini.svg')).href,
    deepseekLogo: pathToFileURL(path.join(IMAGES_DIR, 'logo-deepseek.svg')).href,
  }
  const saveId = `${templateName}_${Date.now()}_${Math.floor(Math.random() * 1000)}`

  try {
    const img = await puppeteer.screenshot(`${PLUGIN_NAME}/${templateName}`, {
      tplFile,
      saveId,
      imgType: cfg.display.imgType || 'png',
      quality: cfg.display.quality || 92,
      cssHref,
      assets,
      theme: cfg.display.theme || 'sakura',
      renderScale: cfg.display.renderScale || 1.4,
      pluginName: PLUGIN_NAME,
      timezone: cfg.display.timezone,
      pageGotoParams: { waitUntil: 'load' },
      ...data,
    })
    return img || null
  } catch (err) {
    globalThis.logger?.warn?.(`[${PLUGIN_NAME}] 卡片 ${templateName} 渲染失败，将回退纯文字：${err.message}`)
    return null
  }
}

/**
 * 渲染并回复：图片优先，失败自动回退纯文字
 */
export async function replyCard(e, templateName, data, fallbackText) {
  const cfg = config.get()
  const quote = Boolean(cfg.display.replyQuote)
  const img = await renderTemplate(templateName, data)
  if (img) {
    return e.reply(img, quote)
  }
  return e.reply(fallbackText, quote)
}
