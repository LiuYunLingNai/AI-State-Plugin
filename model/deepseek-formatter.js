import { formatRelativeAge, formatTime } from './formatter.js'
import { truncateForCard } from './gemini-formatter.js'

const COMPONENT_STATUS_META = {
  operational: { label: '运行正常', tone: 'emerald' },
  degraded: { label: '性能下降', tone: 'amber' },
  partial_outage: { label: '部分中断', tone: 'red' },
  full_outage: { label: '服务中断', tone: 'red' },
  maintenance: { label: '维护中', tone: 'blue' },
}

const INCIDENT_STATE_META = {
  resolved: { label: '已恢复', tone: 'emerald' },
  monitoring: { label: '监控中', tone: 'blue' },
  identified: { label: '已定位', tone: 'amber' },
  investigating: { label: '调查中', tone: 'red' },
  maintenance: { label: '维护中', tone: 'blue' },
  active: { label: '异常中', tone: 'red' },
  unknown: { label: '状态未知', tone: 'slate' },
}

export function getComponentStatusMeta(status) {
  return COMPONENT_STATUS_META[status] || { label: status || '未知', tone: 'slate' }
}

export function getIncidentStateMeta(state, fallbackLabel = '') {
  if (INCIDENT_STATE_META[state]) return INCIDENT_STATE_META[state]
  return { label: fallbackLabel || state || '未知', tone: 'slate' }
}

export function normalizeDeepSeekIncidentView(inc, index = null, { nowMs = Date.now() } = {}) {
  const sm = getIncidentStateMeta(inc.state, inc.statusText)
  return {
    index,
    incidentId: inc.incidentId || '',
    eventKey: inc.eventKey || '',
    title: inc.title || 'DeepSeek 服务事件',
    link: inc.link || '',
    state: inc.state || 'unknown',
    isResolved: Boolean(inc.isResolved),
    statusLabel: inc.statusText || sm.label,
    statusTone: sm.tone,
    components: Array.isArray(inc.components) ? inc.components : [],
    componentsText: Array.isArray(inc.components) && inc.components.length ? inc.components.join('、') : '未注明具体组件',
    summaryFull: inc.summary || '',
    summaryCard: truncateForCard(inc.summary || '', 200),
    publishedAtText: inc.publishedAt ? formatTime(inc.publishedAt) : (inc.pubDateRaw || '未知'),
    publishedAtRel: inc.publishedAt ? formatRelativeAge(inc.publishedAt, nowMs) : '',
  }
}

export function buildDeepSeekStatusView(feedData, homeData = null, { fromCache = false, nowMs = Date.now() } = {}) {
  const rawIncidents = Array.isArray(feedData?.incidents) ? feedData.incidents : []
  const incidents = rawIncidents.map((inc, i) => normalizeDeepSeekIncidentView(inc, i + 1, { nowMs }))
  const activeIncidents = incidents.filter(inc => !inc.isResolved)

  const rawComponents = Array.isArray(homeData?.components) ? homeData.components : []
  const components = rawComponents.map(c => {
    const m = getComponentStatusMeta(c.status)
    return {
      id: c.id,
      name: c.shortName || c.name,
      fullName: c.name,
      status: c.status,
      statusLabel: m.label,
      tone: m.tone,
    }
  })

  const degradedComponents = components.filter(c => c.status !== 'operational')
  let overallLabel = '全部服务运行正常'
  let overallTone = 'emerald'
  let overallDesc = '近期 RSS 无未恢复事故，各核心组件处于正常运行状态。'

  if (activeIncidents.length > 0 || degradedComponents.length > 0) {
    const hasOutage =
      degradedComponents.some(c => c.status === 'full_outage' || c.status === 'partial_outage') ||
      activeIncidents.some(i => i.state === 'investigating' || i.state === 'active')
    overallTone = hasOutage ? 'red' : 'amber'
    overallLabel = activeIncidents.length > 0
      ? `当前有 ${activeIncidents.length} 起进行中异常`
      : `部分组件状态异常（${degradedComponents.length}/${components.length}）`
    overallDesc = activeIncidents.length > 0
      ? `最新异常：${activeIncidents[0].title}（${activeIncidents[0].statusLabel}）`
      : `受影响组件：${degradedComponents.map(c => `${c.name}[${c.statusLabel}]`).join('、')}`
  } else if (!components.length && !incidents.length) {
    overallLabel = '暂无可用状态数据'
    overallTone = 'slate'
    overallDesc = '未获取到组件清单或事故列表。'
  }

  return {
    overallLabel,
    overallTone,
    overallDesc,
    components,
    componentOnlineCount: components.filter(c => c.status === 'operational').length,
    componentTotalCount: components.length,
    activeIncidents,
    latestIncident: incidents[0] || null,
    recentIncidents: incidents.slice(0, 5),
    totalIncidents: incidents.length,
    lastBuildDateText: feedData?.lastBuildDate ? formatTime(feedData.lastBuildDate) : '未知',
    fromCache,
    renderedAt: formatTime(new Date(nowMs).toISOString()),
  }
}

export function buildDeepSeekStatusText(view) {
  const lines = [
    '【DeepSeek 官方服务状态】',
    `当前状态：${view.overallLabel}`,
    `说明：${view.overallDesc}`,
  ]
  if (view.components.length) {
    lines.push(`核心组件（${view.componentOnlineCount}/${view.componentTotalCount} 正常）：`)
    for (const c of view.components) {
      lines.push(`- ${c.name}：${c.statusLabel}`)
    }
  }
  if (view.latestIncident) {
    const inc = view.latestIncident
    lines.push('--- 最近事故记录 ---')
    lines.push(`[${inc.statusLabel}] ${inc.title}`)
    lines.push(`时间：${inc.publishedAtText}${inc.publishedAtRel ? `（${inc.publishedAtRel}）` : ''}`)
    lines.push(`影响组件：${inc.componentsText}`)
    if (inc.link) lines.push(`详情：${inc.link}`)
  }
  lines.push(`数据源：status.deepseek.com（发 #ds历史 查看更多事故记录）`)
  return lines.join('\n')
}

export function buildDeepSeekHistoryText({ items, page, totalPages, totalCount }) {
  const lines = [`【DeepSeek 官方事故历史】第 ${page}/${totalPages} 页（RSS 共 ${totalCount} 条）`]
  if (!items.length) {
    lines.push('暂无事故记录。')
    return lines.join('\n')
  }
  for (const it of items) {
    lines.push(`#${it.index} [${it.statusLabel}] ${it.publishedAtText} | ${it.title}`)
    lines.push(`   组件：${it.componentsText} | ID: ${it.incidentId}`)
  }
  lines.push('发送 #ds详情 <序号或ID> 查看完整事故说明与链接')
  return lines.join('\n')
}

export function buildDeepSeekDetailText(it) {
  const lines = [
    '【DeepSeek 事故详情】',
    `标题：${it.title}`,
    `状态：${it.statusLabel}`,
    `更新时间：${it.publishedAtText}${it.publishedAtRel ? `（${it.publishedAtRel}）` : ''}`,
    `事件 ID：${it.incidentId}`,
    `受影响组件：${it.componentsText}`,
  ]
  if (it.summaryFull) lines.push(`详情说明：\n${it.summaryFull}`)
  if (it.link) lines.push(`官方页面：${it.link}`)
  return lines.join('\n')
}

export function buildDeepSeekPushText(events) {
  const lines = ['【DeepSeek 官方服务状态播报】']
  for (const ev of events) {
    lines.push(`▸ [${ev.badge}] ${ev.headline}`)
    if (ev.detail) lines.push(`  ${ev.detail}`)
    if (ev.summaryFull) lines.push(`  说明：${ev.summaryFull}`)
    if (ev.sourceUrl) lines.push(`  链接：${ev.sourceUrl}`)
  }
  return lines.join('\n')
}
