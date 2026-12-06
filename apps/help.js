import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { formatTime } from '../model/formatter.js'
import { replyCard } from '../model/render.js'

const HELP_GROUPS = [
  {
    title: '状态与历史查询',
    badge: 'OPEN API',
    items: [
      { cmd: '#codex / #codex状态', alias: '#cx、#今日重置、可加「刷新」', desc: '综合总览：今日状态、最新全局/备用重置、24/48h 预测、官方服务与监控来源' },
      { cmd: '#codex历史 [类型] [页码]', alias: '#cx历史、#重置历史', desc: '分页查看历史记录，支持筛选「全局 / 备用」与翻页，如 #codex历史 全局 2' },
      { cmd: '#codex详情 <序号或ID>', alias: '#cx事件、#重置详情', desc: '查看单条重置的完整原始证据、公告原文与来源链接，如 #codex详情 1' },
    ],
  },
  {
    title: '预测、准确度与线索',
    badge: 'FORECAST',
    items: [
      { cmd: '#codex预测', alias: '#cx预测、#重置预测、#codex准确度', desc: '查看 24h / 48h 重置概率、置信度、样本量及近 30 天 Brier 回测分数' },
      { cmd: '#codex线索 [数量]', alias: '#cx线索、#重置线索', desc: '查看最近待核验的公开社区/GitHub 线索（未经第一方确认）' },
    ],
  },
  {
    title: '个人 /status 额度与预算',
    badge: 'LOCAL ONLY',
    items: [
      { cmd: '#codex额度 <粘贴/status>', alias: '#cx解析、支持简写', desc: '解析 5h 与周额度百分比及恢复时间并仅保存在本机，如：#codex额度 5h 78% 18:45 周 42% 3天14小时' },
      { cmd: '#codex我的额度', alias: '#cx我的额度', desc: '查看自己已保存的 5h / 周额度实时恢复倒计时与每日建议预算' },
      { cmd: '#codex计算 <参数>', alias: '#cx计算、#codex预算', desc: '测算耗尽时间与降幅建议：#codex计算 17.5 或 #codex计算 42 3.5 17.5' },
      { cmd: '#codex清除额度', alias: '#cx清除额度', desc: '删除本机保存的个人额度记录' },
    ],
  },
  {
    title: '群推送与管理',
    badge: 'PUSH',
    items: [
      { cmd: '#codex订阅 / #codex关闭推送', alias: '#codex开启推送、#codex取消订阅', desc: '群主/管理员/主人开关本群自动播报（新全局/备用重置与官方服务变更）' },
      { cmd: '#codex推送状态', alias: '#cx推送状态', desc: '查看轮询开关、频率、本群订阅状态与基线检查时间' },
      { cmd: '#codex立即检查', alias: '仅机器人主人', desc: '手动触发一次轮询比对并推送最新变更' },
      { cmd: '#ai更新 / #codex更新', alias: '#ai强制更新、#ai更新日志、#cx更新', desc: '主人拉取 AI-State-Plugin 最新代码或查看近期提交更新日志' },
    ],
  },
  {
    title: '多平台聚合与独立追踪（Gemini / DeepSeek）',
    badge: 'UNIFIED',
    items: [
      { cmd: '#ai状态 / #ai帮助', alias: '#模型状态、#ai总览、#ai订阅 [平台]', desc: '一图总览 Codex + Gemini 公开重置与 OpenAI + DeepSeek 官方服务状态，并统一管理三平台群订阅' },
      { cmd: '#gemini / #gemini历史', alias: '#gm、#反重力状态、#gemini订阅、#gemini帮助', desc: '查询 Google Antigravity (Gemini) 公开重置公告、待兑现预告与 RSS 事件' },
      { cmd: '#ds / #ds历史 / #ds详情', alias: '#deepseek、#ds状态、#ds订阅、#ds帮助', desc: '查询 DeepSeek 官方 7 个服务组件状态、故障与恢复记录及独立推送管理' },
    ],
  },
]

function buildHelpText() {
  const lines = ['【Codex Reset 插件指令帮助】']
  for (const g of HELP_GROUPS) {
    lines.push(`\n▸ ${g.title}`)
    for (const item of g.items) {
      lines.push(`  ${item.cmd}（${item.alias}）`)
      lines.push(`    ${item.desc}`)
    }
  }
  lines.push('\n数据源：https://codexreset.dev/zh/api/（支持锅巴面板可视化配置）')
  return lines.join('\n')
}

export default class CodexHelp extends plugin {
  constructor() {
    super({
      name: 'CodexReset-帮助',
      dsc: '显示 Codex Reset 插件全部指令与使用说明',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:帮助|菜单|help)|重置帮助)$/i,
          fnc: 'showHelp',
        },
      ],
    })
  }

  async showHelp(e) {
    const cfg = config.get()
    await replyCard(
      e,
      'help',
      {
        groups: HELP_GROUPS,
        lang: cfg.api.lang,
        cacheSeconds: cfg.api.cacheSeconds,
        cron: cfg.push.cron,
        renderedAt: formatTime(new Date().toISOString()),
      },
      buildHelpText()
    )
    return true
  }
}
