import config from './config.js'

const STATUS_META = {
  confirmed_today: {
    label: '今日已确认全局重置',
    short: '已确认重置',
    tone: 'emerald',
    desc: '已收录当日具备可核验证据的全局重置记录。',
  },
  recorded_today: {
    label: '今日已有第三方重置记录',
    short: '已收录（待独立核验）',
    tone: 'amber',
    desc: '第三方历史库收录了当日重置公告，尚未经本站独立核验。',
  },
  no_verified_reset: {
    label: '今日暂无已核验重置',
    short: '暂无已核验重置',
    tone: 'slate',
    desc: '近期来源检查成功，但当前未收录当日已核验的全局重置。',
  },
  unknown: {
    label: '今日状态未知',
    short: '状态未知',
    tone: 'red',
    desc: '来源尚未检查、请求失败或超过 30 分钟未更新，不可等同于无重置。',
  },
}

const EVENT_TYPE_META = {
  global_reset: { label: '全局重置', short: '全局', tone: 'emerald' },
  banked_reset: { label: '备用重置', short: '备用', tone: 'blue' },
  partial_reset: { label: '部分重置', short: '部分', tone: 'amber' },
}

const EVENT_STATUS_META = {
  confirmed: { label: '已独立核验', tone: 'emerald' },
  verified: { label: '已独立核验', tone: 'emerald' },
  recorded: { label: '第三方已收录', tone: 'amber' },
  unverified: { label: '待核验', tone: 'slate' },
}

const TIME_BASIS_LABEL = {
  announcement: '公告时间',
  observation: '观察时间',
  effective: '生效时间',
}

const SERVICE_INDICATOR_META = {
  none: { label: '服务运行正常', tone: 'emerald' },
  minor: { label: '轻微异常', tone: 'amber' },
  major: { label: '较大故障', tone: 'red' },
  critical: { label: '严重故障', tone: 'red' },
  maintenance: { label: '维护中', tone: 'blue' },
}

const CONFIDENCE_LABEL = {
  high: '高置信度',
  medium: '中置信度',
  low: '低置信度',
  insufficient: '样本不足（暂不发布概率）',
}

export function getStatusMeta(status) {
  return STATUS_META[status] || STATUS_META.unknown
}

export function getEventTypeMeta(type) {
  return EVENT_TYPE_META[type] || { label: type || '未知类型', short: type || '其他', tone: 'slate' }
}

export function getEventStatusMeta(status) {
  return EVENT_STATUS_META[status] || { label: status || '未知', tone: 'slate' }
}

export function getTimeBasisLabel(basis) {
  return TIME_BASIS_LABEL[basis] || basis || '未注明'
}

export function getServiceMeta(service) {
  if (!service || !service.indicator) {
    return { label: service?.label || '未知', tone: 'slate', rawLabel: service?.label || '未知' }
  }
  const m = SERVICE_INDICATOR_META[service.indicator] || { label: service.indicator, tone: 'slate' }
  return { ...m, rawLabel: service.label || m.label }
}

export function getConfidenceLabel(confidence) {
  return CONFIDENCE_LABEL[confidence] || confidence || '未知'
}

export function formatTime(iso, { precision = 'minute', timezone } = {}) {
  if (!iso) return '未知'
  const str = String(iso).trim()
  if (precision === 'day' || /^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return `${str.slice(0, 10)} (按日记录)`
  }
  const d = new Date(str)
  if (Number.isNaN(d.getTime())) return str

  const tz = timezone || config.get().display.timezone || 'Asia/Shanghai'
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d)
    const get = type => parts.find(p => p.type === type)?.value || '00'
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
  } catch {
    return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
  }
}

export function formatRelativeAge(iso, nowMs = Date.now()) {
  if (!iso) return ''
  const ms = Date.parse(String(iso))
  if (Number.isNaN(ms)) return ''
  const diffSec = Math.floor((nowMs - ms) / 1000)
  if (diffSec < 0) return '即将到来'
  if (diffSec < 60) return '刚刚'
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时 ${min % 60} 分钟前`
  const day = Math.floor(hour / 24)
  return `${day} 天 ${hour % 24} 小时前`
}

export function formatProbability(val) {
  const ringCircumference = 226.19 // 2 * PI * 36
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return {
      text: '暂无可靠概率',
      shortText: 'N/A',
      pct: null,
      available: false,
      ringCirc: ringCircumference,
      ringOffset: ringCircumference,
    }
  }
  const num = Number(val)
  const pct = num <= 1 ? num * 100 : num
  const clamped = Math.max(0, Math.min(100, pct))
  return {
    text: `${clamped.toFixed(1)}%`,
    shortText: `${clamped.toFixed(0)}%`,
    pct: clamped,
    available: true,
    ringCirc: ringCircumference,
    ringOffset: Number((ringCircumference * (1 - clamped / 100)).toFixed(2)),
  }
}

export function formatBrier(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '暂无数据'
  return Number(val).toFixed(4)
}

export function normalizeEventView(ev, index = null) {
  if (!ev) return null
  const typeMeta = getEventTypeMeta(ev.type)
  const statusMeta = getEventStatusMeta(ev.status)
  const timeIso = ev.announced_at || ev.effective_at || ev.retrieved_at
  return {
    index,
    id: ev.id || '',
    type: ev.type || '',
    typeLabel: typeMeta.label,
    typeShort: typeMeta.short,
    typeTone: typeMeta.tone,
    status: ev.status || '',
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    title: ev.title || 'Codex 重置记录',
    summary: ev.summary || '',
    scope: ev.scope || '',
    plan: ev.plan || '',
    timeText: formatTime(timeIso, { precision: ev.time_precision }),
    timeRelative: ev.time_precision === 'day' ? '' : formatRelativeAge(timeIso),
    timeBasis: getTimeBasisLabel(ev.time_basis),
    timePrecision: ev.time_precision || 'minute',
    effectiveText: formatTime(ev.effective_at, { precision: ev.time_precision }),
    sourceAuthor: ev.source_author || '',
    sourceUrl: ev.source_url || '',
    sourceType: ev.source_type || '',
    evidenceText: ev.evidence_text || '',
    notes: ev.notes || '',
    origin: ev.origin || '',
    verifiedAtText: ev.verified_at ? formatTime(ev.verified_at) : '未独立核验',
    archiveUrl: ev.archive_url || '',
  }
}

export function buildStatusText(statusData) {
  const sm = getStatusMeta(statusData?.status)
  const svc = getServiceMeta(statusData?.service)
  const p24 = formatProbability(statusData?.forecast?.probability_24h)
  const p48 = formatProbability(statusData?.forecast?.probability_48h)
  const globalEv = normalizeEventView(statusData?.latestGlobalReset)
  const bankedEv = normalizeEventView(statusData?.latestBankedReset)

  const lines = [
    `【Codex Reset 综合状态】`,
    `今日状态：${sm.label}`,
    `说明：${sm.desc}`,
    `官方服务：${svc.label}（${svc.rawLabel}）`,
  ]
  if (globalEv) {
    lines.push(`最近全局重置：${globalEv.timeText}（${globalEv.timeRelative || globalEv.statusLabel}）`)
    lines.push(`  ID: ${globalEv.id} | ${globalEv.statusLabel}`)
    if (globalEv.evidenceText) lines.push(`  原文：${globalEv.evidenceText}`)
  } else {
    lines.push(`最近全局重置：暂无记录`)
  }
  if (bankedEv) {
    lines.push(`最近备用重置：${bankedEv.timeText}（${bankedEv.timeRelative || bankedEv.statusLabel}）`)
  }
  lines.push(`未来预测：24h ${p24.text} | 48h ${p48.text}`)
  lines.push(`最近检查：${formatTime(statusData?.lastChecked)}`)
  if (Array.isArray(statusData?.sources) && statusData.sources.length) {
    const okCount = statusData.sources.filter(s => s.status === 'online').length
    lines.push(`监控来源：${okCount}/${statusData.sources.length} 在线`)
  }
  lines.push(`提示：发送 #codex历史 / #codex预测 / #codex帮助 查看更多`)
  return lines.join('\n')
}

export function buildHistoryText({ events, page, totalPages, totalCount, filterLabel }) {
  const lines = [`【Codex 重置历史 · ${filterLabel}】第 ${page}/${totalPages} 页（共 ${totalCount} 条）`]
  if (!events.length) {
    lines.push('当前条件下暂无记录。')
    return lines.join('\n')
  }
  for (const ev of events) {
    lines.push(
      `#${ev.index} [${ev.typeShort}][${ev.statusLabel}] ${ev.timeText} | ${ev.title}`
    )
    lines.push(`   ID: ${ev.id}${ev.evidenceText ? ` | 原文: ${ev.evidenceText.slice(0, 60)}` : ''}`)
  }
  lines.push(`发送 #codex详情 <序号或ID> 查看完整原始证据`)
  return lines.join('\n')
}

export function buildEventText(ev) {
  const lines = [
    `【Codex 重置事件详情】`,
    `标题：${ev.title}`,
    `ID：${ev.id}`,
    `类型：${ev.typeLabel} | 状态：${ev.statusLabel}`,
    `公告时间：${ev.timeText}（${ev.timeBasis}）`,
    `核验时间：${ev.verifiedAtText}`,
    `适用范围：${ev.scope || '见原始公告'}`,
    `来源作者：${ev.sourceAuthor || '未知'}`,
  ]
  if (ev.summary) lines.push(`摘要：${ev.summary}`)
  if (ev.evidenceText) lines.push(`原始证据：${ev.evidenceText}`)
  if (ev.notes) lines.push(`说明：${ev.notes}`)
  if (ev.sourceUrl) lines.push(`原始链接：${ev.sourceUrl}`)
  return lines.join('\n')
}

export function buildForecastText(forecast, accuracy) {
  const p24 = formatProbability(forecast?.probability_24h)
  const p48 = formatProbability(forecast?.probability_48h)
  const lines = [
    `【Codex 重置概率预测 & 准确度】`,
    `24 小时概率：${p24.text}`,
    `48 小时概率：${p48.text}`,
    `置信等级：${getConfidenceLabel(forecast?.confidence)}`,
    `样本量：${forecast?.sample_size ?? 0} | 模型版本：${forecast?.model_version || '未知'}`,
  ]
  if (Array.isArray(forecast?.explanation) && forecast.explanation.length) {
    lines.push(`模型说明：`)
    for (const item of forecast.explanation) lines.push(`- ${item}`)
  }
  if (accuracy) {
    lines.push(`--- 最近 ${accuracy.window_days ?? 30} 天回测准确度 ---`)
    lines.push(`24h：样本 ${accuracy['24h']?.samples ?? 0}，Brier 分数 ${formatBrier(accuracy['24h']?.brier_score)}`)
    lines.push(`48h：样本 ${accuracy['48h']?.samples ?? 0}，Brier 分数 ${formatBrier(accuracy['48h']?.brier_score)}`)
  }
  return lines.join('\n')
}

export function buildSignalsText(signals, total) {
  const lines = [`【Codex 待核验公开线索】显示最近 ${signals.length}/${total} 条（未经第一方确认）`]
  if (!signals.length) {
    lines.push('暂无公开线索。')
    return lines.join('\n')
  }
  signals.forEach((s, idx) => {
    lines.push(`${idx + 1}. [${s.kind || 'signal'}] ${s.title}`)
    lines.push(`   发现时间：${formatTime(s.detected_at)} | ${s.url || ''}`)
  })
  return lines.join('\n')
}

export function buildPushText(notifications, statusData) {
  const lines = [`【Codex Reset 监控播报】`]
  for (const item of notifications) {
    lines.push(`▸ ${item.headline}`)
    if (item.detail) lines.push(`  ${item.detail}`)
    if (item.evidence) lines.push(`  原文：${item.evidence}`)
    if (item.sourceUrl) lines.push(`  来源：${item.sourceUrl}`)
  }
  lines.push(`检查时间：${formatTime(statusData?.lastChecked)}`)
  return lines.join('\n')
}
