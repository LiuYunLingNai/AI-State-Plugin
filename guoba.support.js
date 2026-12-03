import config from './model/config.js'
import { clearApiCache } from './model/api.js'

export function supportGuoba() {
  return {
    pluginInfo: {
      name: 'codex-reset-plugin',
      title: 'Codex Reset 监控助手',
      description: '接入 codexreset.dev 开放 API：查询今日重置、历史与原始证据、24/48h 预测、待核验线索、自动群推送与个人 /status 额度倒计时',
      author: 'LiuYunLingNai',
      authorLink: 'https://github.com/LiuYunLingNai',
      link: 'https://github.com/LiuYunLingNai/codex-reset-plugin',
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
          bottomHelpMessage: 'clarity=暖纸松绿杂志风（默认）；obsidian=深焙暖咖夜色风',
          component: 'Select',
          componentProps: {
            options: [
              { label: 'Clarity 暖纸松绿风（默认）', value: 'clarity' },
              { label: 'Obsidian 深焙暖咖风', value: 'obsidian' },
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
          label: '推送群列表',
          bottomHelpMessage: '与群内 #codex订阅 / #codex关闭推送 双向同步，统一保存在 config.yaml',
          component: 'GSelectGroup',
        },
      ],

      getConfigData() {
        return config.get()
      },

      setConfigData(data, { Result }) {
        try {
          const patch = { api: {}, display: {}, push: {} }
          for (const [key, val] of Object.entries(data || {})) {
            if (key.includes('.')) {
              const [section, field] = key.split('.')
              if (patch[section]) patch[section][field] = val
            } else if (patch[key] && val && typeof val === 'object') {
              patch[key] = val
            }
          }
          config.save(patch)
          clearApiCache()
          return Result.ok({}, '保存成功，配置已立即生效（修改 Cron 需重启）')
        } catch (err) {
          return Result.error(`保存失败：${err.message}`)
        }
      },
    },
  }
}
