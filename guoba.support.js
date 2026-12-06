import config from './model/config.js'
import { PLUGIN_NAME } from './model/paths.js'
import { clearApiCache } from './model/api.js'
import { clearGeminiApiCache } from './model/gemini-api.js'
import { clearDeepSeekApiCache } from './model/deepseek-api.js'

function setNestedField(target, pathStr, value) {
  const parts = pathStr.split('.')
  let cur = target
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    if (!cur[key] || typeof cur[key] !== 'object' || Array.isArray(cur[key])) {
      cur[key] = {}
    }
    cur = cur[key]
  }
  cur[parts[parts.length - 1]] = value
}

export function supportGuoba() {
  return {
    pluginInfo: {
      name: PLUGIN_NAME,
      title: 'AI-State-Plugin（AI 状态与重置监控）',
      description: '聚合监控 Codex Reset、Gemini Reset 公开重置公告及 OpenAI / DeepSeek 官方服务可用性，支持三平台分群独立订阅推送、个人 /status 额度倒计时与统一 #ai状态 面板',
      author: 'LiuYunLingNai',
      authorLink: 'https://github.com/LiuYunLingNai',
      link: 'https://github.com/LiuYunLingNai/AI-State-Plugin',
      isV3: true,
      isV2: false,
      showInMenu: 'auto',
      icon: 'mdi:refresh-circle',
      iconColor: '#217451',
    },
    configInfo: {
      schemas: [
        {
          component: 'Divider',
          label: '开放 API 配置',
        },
        {
          field: 'api.baseUrl',
          label: 'API 基础地址',
          bottomHelpMessage: '默认 https://codexreset.dev，末尾不要带斜杠',
          component: 'Input',
        },
        {
          field: 'api.lang',
          label: '接口响应语言',
          bottomHelpMessage: '通过 lang 参数指定官方返回的翻译语言',
          component: 'Select',
          componentProps: {
            options: [
              { label: '简体中文 (zh)', value: 'zh' },
              { label: 'English (en)', value: 'en' },
              { label: '日本語 (ja)', value: 'ja' },
              { label: '한국어 (ko)', value: 'ko' },
              { label: 'Deutsch (de)', value: 'de' },
            ],
          },
        },
        {
          field: 'api.cacheSeconds',
          label: '本地缓存秒数',
          bottomHelpMessage: '官方建议每分钟最多请求一次，最低 30 秒，默认 60 秒',
          component: 'InputNumber',
          componentProps: { min: 30, max: 3600 },
        },
        {
          field: 'api.timeoutMs',
          label: '请求超时（毫秒）',
          component: 'InputNumber',
          componentProps: { min: 3000, max: 60000 },
        },
        {
          field: 'api.proxy',
          label: 'HTTP/HTTPS 代理',
          bottomHelpMessage: '选填，例如 http://127.0.0.1:7890；留空则直连',
          component: 'Input',
          componentProps: { placeholder: 'http://127.0.0.1:7890' },
        },
        {
          component: 'Divider',
          label: '展示与渲染',
        },
        {
          field: 'display.renderImage',
          label: '优先渲染图片卡片',
          bottomHelpMessage: '开启后通过 Puppeteer 渲染卡片，失败自动回退纯文字；关闭则固定纯文字',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'display.theme',
          label: '卡片视觉主题',
          bottomHelpMessage: 'sakura=樱绘晴空二次元日间（默认）；starlight=星夜霓虹二次元夜间；clarity/obsidian=经典报刊风',
          component: 'Select',
          componentProps: {
            options: [
              { label: 'Sakura 樱绘晴空 · 二次元日间（默认）', value: 'sakura' },
              { label: 'Starlight 星夜霓虹 · 二次元夜间', value: 'starlight' },
              { label: 'Clarity 暖纸松绿 · 经典报刊', value: 'clarity' },
              { label: 'Obsidian 深焙暖咖 · 经典夜色', value: 'obsidian' },
            ],
          },
        },
        {
          field: 'display.renderScale',
          label: '高清缩放倍率',
          bottomHelpMessage: '控制截图清晰度（1.0 ~ 2.0，默认 1.4）',
          component: 'InputNumber',
          componentProps: { min: 1, max: 2, step: 0.1 },
        },
        {
          field: 'display.imgType',
          label: '图片格式',
          component: 'Select',
          componentProps: {
            options: [
              { label: 'PNG（清晰无损，推荐）', value: 'png' },
              { label: 'JPEG（体积更小）', value: 'jpeg' },
            ],
          },
        },
        {
          field: 'display.timezone',
          label: '显示时区',
          bottomHelpMessage: '将 API 返回的 ISO 8601 UTC 时间转换为本地时区展示',
          component: 'Input',
          componentProps: { placeholder: 'Asia/Shanghai' },
        },
        {
          field: 'display.historyPageSize',
          label: '历史每页条数',
          component: 'InputNumber',
          componentProps: { min: 3, max: 20 },
        },
        {
          field: 'display.signalsLimit',
          label: '线索默认条数',
          component: 'InputNumber',
          componentProps: { min: 3, max: 20 },
        },
        {
          field: 'display.replyQuote',
          label: '引用原消息回复',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          component: 'Divider',
          label: '定时轮询与自动推送',
        },
        {
          field: 'push.enabled',
          label: '启用定时轮询推送',
          bottomHelpMessage: '关闭后定时任务不会拉取或播报',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'push.cron',
          label: '轮询 Cron 表达式',
          bottomHelpMessage: '官方来源每 15 分钟刷新一次，默认 2 */15 * * * *（修改后重启生效）',
          component: 'Input',
        },
        {
          field: 'push.notifyGlobalReset',
          label: '推送新全局重置',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'push.notifyBankedReset',
          label: '推送新备用重置',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'push.notifyConfirmedUpgrade',
          label: '推送独立核验确认',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'push.notifyServiceChange',
          label: '推送官方服务状态变更',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'push.groups',
          label: 'Codex 推送群列表',
          bottomHelpMessage: '与群内 #codex订阅 / #codex关闭推送 双向同步，统一保存在 config.yaml',
          component: 'GSelectGroup',
        },
        {
          component: 'Divider',
          label: 'Gemini Reset 监控与推送（独立于 Codex）',
        },
        {
          field: 'gemini.enabled',
          label: '启用 Gemini Reset 模块',
          bottomHelpMessage: '关闭后不响应 #gemini 系列指令且不执行 Gemini 轮询',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.api.baseUrl',
          label: 'Gemini 站点基础地址',
          bottomHelpMessage: '默认 https://geminireset.com，末尾不要带斜杠',
          component: 'Input',
        },
        {
          field: 'gemini.api.cacheSeconds',
          label: 'Gemini 缓存秒数',
          bottomHelpMessage: '上游响应头 max-age=60，最低 30 秒，默认 60 秒',
          component: 'InputNumber',
          componentProps: { min: 30, max: 3600 },
        },
        {
          field: 'gemini.api.timeoutMs',
          label: 'Gemini 请求超时（毫秒）',
          component: 'InputNumber',
          componentProps: { min: 3000, max: 60000 },
        },
        {
          field: 'gemini.api.proxy',
          label: 'Gemini 独立代理',
          bottomHelpMessage: '留空且开启“继承全局代理”时，复用上方 api.proxy',
          component: 'Input',
          componentProps: { placeholder: 'http://127.0.0.1:7890' },
        },
        {
          field: 'gemini.api.inheritProxy',
          label: '留空时继承全局代理',
          bottomHelpMessage: '开启后，当 Gemini 独立代理为空时自动使用上方 api.proxy',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.api.staleMinutes',
          label: '数据源监控陈旧阈值（分钟）',
          bottomHelpMessage: '追踪器上次成功巡检超过此分钟数时，界面标记为数据陈旧',
          component: 'InputNumber',
          componentProps: { min: 5, max: 1440 },
        },
        {
          field: 'gemini.push.enabled',
          label: '启用 Gemini 定时轮询推送',
          bottomHelpMessage: '关闭后定时任务不会发送 Gemini 播报（包括既有待重试队列）',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.push.cron',
          label: 'Gemini 轮询 Cron',
          bottomHelpMessage: '建议每 10~15 分钟一次，默认 17 */12 * * * *（修改后需重启）',
          component: 'Input',
        },
        {
          field: 'gemini.push.notifyReset',
          label: '推送 Gemini 已确认重置',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.push.notifyPromise',
          label: '推送 Gemini 重置预告',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.push.notifyLimitChange',
          label: '推送 Gemini 额度调整',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.push.notifyMonitorChange',
          label: '推送数据源监控异常/恢复',
          bottomHelpMessage: '仅反映 GeminiReset 追踪器健康状态，非 Google 官方服务故障',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'gemini.push.groups',
          label: 'Gemini 推送群列表',
          bottomHelpMessage: '与群内 #gemini订阅 / #gemini关闭推送 双向同步，不继承 Codex 群列表',
          component: 'GSelectGroup',
        },
        {
          component: 'Divider',
          label: 'DeepSeek 官方服务状态与事故推送（status.deepseek.com）',
        },
        {
          field: 'deepseek.enabled',
          label: '启用 DeepSeek 状态模块',
          bottomHelpMessage: '关闭后不响应 #ds / #deepseek 指令且不执行 DeepSeek 轮询',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'deepseek.api.baseUrl',
          label: 'DeepSeek 状态页地址',
          bottomHelpMessage: '默认 https://status.deepseek.com，末尾不要带斜杠',
          component: 'Input',
        },
        {
          field: 'deepseek.api.lang',
          label: 'RSS 语言',
          bottomHelpMessage: '官方 RSS 支持中文 (zh) 与英文 (en)',
          component: 'Select',
          componentProps: {
            options: [
              { label: '简体中文 (zh)', value: 'zh' },
              { label: 'English (en)', value: 'en' },
            ],
          },
        },
        {
          field: 'deepseek.api.cacheSeconds',
          label: 'DeepSeek 缓存秒数',
          bottomHelpMessage: '最低 30 秒，默认 60 秒',
          component: 'InputNumber',
          componentProps: { min: 30, max: 3600 },
        },
        {
          field: 'deepseek.api.timeoutMs',
          label: 'DeepSeek 请求超时（毫秒）',
          component: 'InputNumber',
          componentProps: { min: 3000, max: 60000 },
        },
        {
          field: 'deepseek.api.proxy',
          label: 'DeepSeek 独立代理',
          bottomHelpMessage: '留空且开启“继承全局代理”时，复用上方 api.proxy',
          component: 'Input',
          componentProps: { placeholder: 'http://127.0.0.1:7890' },
        },
        {
          field: 'deepseek.api.inheritProxy',
          label: '留空时继承全局代理',
          bottomHelpMessage: '开启后，当 DeepSeek 独立代理为空时自动使用上方 api.proxy',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'deepseek.push.enabled',
          label: '启用 DeepSeek 定时轮询推送',
          bottomHelpMessage: '关闭后定时任务不会发送 DeepSeek 事故/恢复播报',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'deepseek.push.cron',
          label: 'DeepSeek 轮询 Cron',
          bottomHelpMessage: '建议每 5~15 分钟一次，默认 35 */10 * * * *（修改后需重启）',
          component: 'Input',
        },
        {
          field: 'deepseek.push.notifyIncident',
          label: '推送新故障与异常状态',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'deepseek.push.notifyResolved',
          label: '推送故障恢复通知',
          component: 'Switch',
          componentProps: { checkedValue: true, unCheckedValue: false },
        },
        {
          field: 'deepseek.push.groups',
          label: 'DeepSeek 推送群列表',
          bottomHelpMessage: '与群内 #ds订阅 / #ai订阅 deepseek 双向同步，独立于 Codex 与 Gemini',
          component: 'GSelectGroup',
        },
      ],

      getConfigData() {
        return config.get()
      },

      setConfigData(data, { Result }) {
        try {
          const patch = {}
          for (const [key, val] of Object.entries(data || {})) {
            if (key.includes('.')) {
              setNestedField(patch, key, val)
            } else if (['api', 'display', 'push', 'gemini', 'deepseek'].includes(key) && val && typeof val === 'object') {
              patch[key] = val
            }
          }
          config.save(patch)
          clearApiCache()
          clearGeminiApiCache()
          clearDeepSeekApiCache()
          return Result.ok({}, '保存成功，配置已立即生效（修改 Cron 需重启）')
        } catch (err) {
          return Result.error(`保存失败：${err.message}`)
        }
      },
    },
  }
}
