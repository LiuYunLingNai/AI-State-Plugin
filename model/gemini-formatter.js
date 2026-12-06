import config from './config.js'
import { formatRelativeAge, formatTime } from './formatter.js'
import { buildCanonicalEventKey, extractSourceId } from './gemini-rss.js'

const KIND_META = {
  reset: { label: '已确认重置', short: '重置', tone: 'emerald' },
  promise: { label: '重置预告', short: '预告', tone: 'amber' },
  limit_change: { label: '额度调整', short: '额度调整', tone: 'blue' },
  other: { label: '其他动态', short: '动态', tone: 'slate' },
}

export function getGeminiKindMeta(kind, fallbackLabel = '') {
  if (KIND_META[kind]) return KIND_META[kind]
  return { label: fallbackLabel || kind || '未知类型', short: fallbackLabel || '其他', tone: 'slate' }
}

export function formatReviewStatus(review) {
  if (!review) return { label: '审核状态未知', short: '审核未知', tone: 'slate', raw: '' }
  const val = String(review).trim()
  const low = val.toLowerCase()
  if (low === 'auto') {
    return { label: '自动收录（尚未人工审核）', short: '自动收录', tone: 'amber', raw: val }
  }
  if (low === 'manual' || low === 'reviewed' || low === 'verified' || low === 'editor') {
    return { label: '人工已审核', short: '人工审核', tone: 'emerald', raw: val }
  }
  return { label: `审核状态：${val}`, short: val, tone: 'slate', raw: val }
}

export function truncateForCard(text, maxChars = 260) {
  const s = String(text || '').trim()
  if (!s) return ''
  if (s.length <= maxChars) return s
  return `${s.slice(0, maxChars).trimEnd()}…`
}

export function formatGapDays(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—'
  const num = Number(val)
  return `${num.toFixed(num >= 10 ? 1 : 2)} 天`
}

/**
 * 评估 GeminiReset 追踪器的数据源监控健康度（严格区分于 Google 官方服务状态）
 */
export function evaluateGeminiMonitor(statusData, healthData = null, { nowMs = Date.now(), staleMinutes } = {}) {
  const cfgStale = staleMinutes ?? config.get().gemini?.api?.staleMinutes ?? 30
  const monitor = statusData?.monitor || null
  const health = healthData && typeof healthData === 'object' ? healthData : null

  const lastSuccessIso = health?.last_success || monitor?.last_success || null
  const lastRunIso = health?.finished || monitor?.last_run || null
  const lastSuccessMs = lastSuccessIso ? Date.parse(String(lastSuccessIso)) : Number.NaN

  let ageMinutes = null
  if (health && typeof health.run_age_minutes === 'number' && Number.isFinite(health.run_age_minutes)) {
    ageMinutes = Number(health.run_age_minutes.toFixed(1))
  } else if (!Number.isNaN(lastSuccessMs)) {
    ageMinutes = Number(Math.max(0, (nowMs - lastSuccessMs) / 60000).toFixed(1))
  }

  const monitorOk = monitor?.ok !== false
  const healthOk = health ? (health.healthy !== false && health.ok !== false) : true
  const problems = Array.isArray(health?.problems) ? health.problems.filter(Boolean).map(String) : []

  const sourcesObj = health?.sources && typeof health.sources === 'object' ? health.sources : null
  const sourceList = sourcesObj
    ? Object.entries(sourcesObj).map(([key, info]) => ({
        key,
        name: key.replace(/^x:/i, ''),
        ok: info?.ok !== false,
        statusText: info?.ok !== false ? '正常' : '异常',
        tone: info?.ok !== false ? 'emerald' : 'red',
        count: info?.count ?? null,
        newestText: info?.newest ? formatTime(info.newest) : '未知',
        lastOkText: info?.last_ok ? formatTime(info.last_ok) : '未知',
      }))
    : []
  const failedSources = sourceList.filter(s => !s.ok).length

  let state = 'ok'
  let label = '数据源监控正常'
  let tone = 'emerald'
  let detail = 'GeminiReset 追踪器最近一次巡检正常（仅表示数据源状态，不代表 Google 官方服务状态）。'

  if (!monitor && !health) {
    state = 'unknown'
    label = '数据源监控未知'
    tone = 'slate'
    detail = '接口未返回监控状态字段，无法确认数据新鲜度。'
  } else if (!monitorOk || !healthOk || problems.length > 0) {
    state = 'error'
    label = '数据源监控异常'
    tone = 'red'
    detail = problems.length
      ? `追踪器报告异常：${problems.join('；')}`
      : 'GeminiReset 追踪器最近一次巡检未成功（仅代表追踪器自身故障，非 Gemini 官方故障）。'
  } else if (ageMinutes === null || ageMinutes > cfgStale) {
    state = 'stale'
    label = '数据源监控陈旧'
    tone = 'amber'
    detail = ageMinutes === null
      ? '缺少最近成功检查时间，数据可能已过期。'
      : `距离上次成功检查已过去 ${Math.round(ageMinutes)} 分钟（超过 ${cfgStale} 分钟阈值），当前展示为最后成功快照。`
  } else if (failedSources > 0) {
    state = 'degraded'
    label = `部分来源异常 (${failedSources}/${sourceList.length})`
    tone = 'amber'
    detail = `追踪器运行正常，但有 ${failedSources} 个跟踪账号拉取失败。`
  }

  return {
    state,
    label,
    tone,
    detail,
    stale: state === 'stale',
    ageMinutes,
    lastRunText: lastRunIso ? formatTime(lastRunIso) : '未知',
    lastSuccessText: lastSuccessIso ? formatTime(lastSuccessIso) : '未知',
    lastSuccessRel: lastSuccessIso ? formatRelativeAge(lastSuccessIso, nowMs) : '',
    problems,
    sources: sourceList,
    onlineSourceCount: sourceList.filter(s => s.ok).length,
    totalSourceCount: sourceList.length,
  }
}

export function normalizeGeminiResetEvent(raw, { nowMs = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const source = raw.source && typeof raw.source === 'object' ? raw.source : {}
  const postedAt = raw.posted_at || source.posted_at || null
  const sourceId = extractSourceId({ sourceId: source.id, sourceUrl: source.url })
  const eventKey = buildCanonicalEventKey({
    sourceId,
    eventId: raw.id,
    sourceUrl: source.url,
  })
  const review = formatReviewStatus(raw.review)
  const models = Array.isArray(raw.models) && raw.models.length
    ? raw.models.map(String).join(' / ')
    : '未注明'
  const fullQuote = String(source.text || '').trim()
  const related = Array.isArray(raw.related)
    ? raw.related
        .filter(item => item && typeof item === 'object')
        .map(item => ({
          role: item.role || 'related',
          author: item.author ? `@${String(item.author).replace(/^@/, '')}` : '',
          url: item.url || '',
          postedAtText: item.posted_at ? formatTime(item.posted_at) : '',
          text: truncateForCard(item.text || '', 140),
        }))
    : []

  return {
    eventKey,
    id: raw.id ? String(raw.id) : sourceId || '',
    sourceId,
    number: raw.number ?? null,
    kind: raw.kind || 'reset',
    kindLabel: raw.kind_label || '已确认重置',
    title: raw.title || 'Gemini 额度重置公告',
    summary: raw.summary || '',
    models,
    plans: raw.plans || '未注明',
    review,
    postedAt,
    postedAtText: postedAt ? formatTime(postedAt) : '未知',
    postedAtRel: postedAt ? formatRelativeAge(postedAt, nowMs) : '',
    daysAgo: typeof raw.days_ago === 'number' && Number.isFinite(raw.days_ago) ? Number(raw.days_ago.toFixed(2)) : null,
    daysSincePrev: typeof raw.days_since_previous_reset === 'number' && Number.isFinite(raw.days_since_previous_reset)
      ? formatGapDays(raw.days_since_previous_reset)
      : '—',
    fulfills: raw.fulfills || null,
    fulfilledBy: raw.fulfilled_by || null,
    page: raw.page || '',
    author: source.author ? `@${String(source.author).replace(/^@/, '')}` : '未知作者',
    sourceUrl: source.url || raw.page || '',
    quoteFull: fullQuote,
    quoteCard: truncateForCard(fullQuote, 260),
    quoteTruncated: fullQuote.length > 260,
    related,
  }
}

/**
 * 容错解析 pending_promises 条目（仅依赖实证字段 id / posted_at / source.text / source.author，其余安全回退）
 */
export function normalizePendingPromise(item, { nowMs = Date.now() } = {}) {
  if (!item || typeof item !== 'object') return null
  const source = item.source && typeof item.source === 'object' ? item.source : {}
  const postedAt = item.posted_at || source.posted_at || null
  const sourceId = extractSourceId({ sourceId: source.id, sourceUrl: source.url })
  const eventKey = buildCanonicalEventKey({
    sourceId,
    eventId: item.id,
    sourceUrl: source.url,
  })
  const fullQuote = String(source.text || item.summary || '').trim()
  return {
    eventKey,
    id: item.id ? String(item.id) : sourceId || '',
    sourceId,
    title: item.title || '待兑现重置预告',
    summary: item.summary || '',
    postedAt,
    postedAtText: postedAt ? formatTime(postedAt) : '时间未注明',
    postedAtRel: postedAt ? formatRelativeAge(postedAt, nowMs) : '',
    author: source.author ? `@${String(source.author).replace(/^@/, '')}` : '',
    sourceUrl: source.url || item.page || '',
    quoteFull: fullQuote,
    quoteCard: truncateForCard(fullQuote, 200),
    quoteTruncated: fullQuote.length > 200,
  }
}

export function buildGeminiStatusView(statusData, healthData = null, { fromCache = false, nowMs = Date.now(), staleMinutes } = {}) {
  const lastReset = normalizeGeminiResetEvent(statusData?.last_reset, { nowMs })
  const pendingPromises = Array.isArray(statusData?.pending_promises)
    ? statusData.pending_promises.map(p => normalizePendingPromise(p, { nowMs })).filter(Boolean)
    : []
  const monitor = evaluateGeminiMonitor(statusData, healthData, { nowMs, staleMinutes })
  const rawStats = statusData?.stats && typeof statusData.stats === 'object' ? statusData.stats : null
  const stats = rawStats
    ? {
        resets: rawStats.resets ?? '—',
        averageGap: formatGapDays(rawStats.average_gap_days),
        medianGap: formatGapDays(rawStats.median_gap_days),
        longestGap: formatGapDays(rawStats.longest_gap_days),
        last30Days: rawStats.resets_last_30_days ?? '—',
        last90Days: rawStats.resets_last_90_days ?? '—',
        firstReset: rawStats.first_reset ? formatTime(rawStats.first_reset) : '未知',
      }
    : null

  let headline = '暂未获取到最新重置公告'
  let headlineTone = 'slate'
  if (lastReset) {
    headline = lastReset.number
      ? `第 ${lastReset.number} 次公开重置：${lastReset.title}`
      : lastReset.title
    headlineTone = pendingPromises.length > 0 ? 'amber' : 'emerald'
  } else if (pendingPromises.length > 0) {
    headline = `当前有 ${pendingPromises.length} 条待兑现重置预告`
    headlineTone = 'amber'
  }

  return {
    product: statusData?.product || 'Google Antigravity (Gemini quotas)',
    generatedAtText: statusData?.generated_at ? formatTime(statusData.generated_at) : '未知',
    disclaimer: '仅统计公开公告，不代表你的个人账户已刷新；请以 Antigravity 设置中的额度面板为准。历史间隔仅供回顾，不做下次重置概率预测。',
    headline,
    headlineTone,
    lastReset,
    pendingPromises,
    stats,
    monitor,
    fromCache,
    renderedAt: formatTime(new Date(nowMs).toISOString()),
  }
}

export function buildGeminiStatusText(view) {
  const lines = [
    `【Gemini Reset 状态总览】`,
    `追踪对象：${view.product}`,
    `数据源监控：${view.monitor.label}（上次成功：${view.monitor.lastSuccessText}${view.monitor.lastSuccessRel ? `，${view.monitor.lastSuccessRel}` : ''}）`,
  ]
  if (view.monitor.state !== 'ok') {
    lines.push(`监控提示：${view.monitor.detail}`)
  }

  if (view.lastReset) {
    const r = view.lastReset
    lines.push(`--- 最新公开重置 ---`)
    lines.push(`标题：${r.number ? `#${r.number} ` : ''}${r.title}`)
    lines.push(`发布时间：${r.postedAtText}${r.postedAtRel ? `（${r.postedAtRel}）` : ''}`)
    lines.push(`适用范围：模型 ${r.models} | 方案 ${r.plans}`)
    lines.push(`审核状态：${r.review.label}`)
    lines.push(`距上次间隔：${r.daysSincePrev}`)
    lines.push(`来源：${r.author}${r.sourceUrl ? ` | ${r.sourceUrl}` : ''}`)
    if (r.quoteFull) {
      lines.push(`公告原文：\n${r.quoteFull}`)
    }
    if (r.related.length) {
      lines.push(`相关补充：${r.related.map(x => `${x.author}: ${x.text}`).join(' ; ')}`)
    }
  } else {
    lines.push(`最新公开重置：暂无记录`)
  }

  if (view.pendingPromises.length) {
    lines.push(`--- 待兑现重置预告（${view.pendingPromises.length} 条）---`)
    for (const p of view.pendingPromises) {
      lines.push(`- ${p.title}（${p.postedAtText}${p.author ? ` · ${p.author}` : ''}）`)
      if (p.quoteFull) lines.push(`  原文：${p.quoteFull}`)
      if (p.sourceUrl) lines.push(`  链接：${p.sourceUrl}`)
    }
  } else {
    lines.push(`待兑现预告：暂无`)
  }

  if (view.stats) {
    lines.push(`--- 历史间隔统计（仅供回顾，不做预测）---`)
    lines.push(
      `累计重置 ${view.stats.resets} 次 | 近 30 天 ${view.stats.last30Days} 次 | 近 90 天 ${view.stats.last90Days} 次`
    )
    lines.push(
      `平均间隔 ${view.stats.averageGap} | 中位间隔 ${view.stats.medianGap} | 最长间隔 ${view.stats.longestGap}`
    )
  }

  lines.push(`免责提示：${view.disclaimer}`)
  return lines.join('\n')
}

export function normalizeGeminiRssItemView(item, index = null, { nowMs = Date.now() } = {}) {
  const km = getGeminiKindMeta(item.kind, item.kindLabel)
  const fullQuote = String(item.quote || '').trim()
  return {
    index,
    eventKey: item.eventKey,
    eventId: item.eventId || item.sourceId || item.guid || '',
    sourceId: item.sourceId || '',
    guid: item.guid || '',
    kind: item.kind,
    kindLabel: item.kind === 'other' && item.kindLabel ? item.kindLabel : km.label,
    kindShort: item.kind === 'other' && item.kindLabel ? item.kindLabel : km.short,
    kindTone: km.tone,
    rawCategory: item.rawCategory || '',
    title: item.title,
    summary: truncateForCard(item.summary, 220),
    summaryFull: item.summary || '',
    quoteCard: truncateForCard(fullQuote, 200),
    quoteFull: fullQuote,
    author: item.author ? `@${String(item.author).replace(/^@/, '')}` : '',
    sourceUrl: item.sourceUrl || item.link || '',
    link: item.link || '',
    publishedAtText: item.publishedAt ? formatTime(item.publishedAt) : (item.pubDateRaw || '时间未知'),
    publishedAtRel: item.publishedAt ? formatRelativeAge(item.publishedAt, nowMs) : '',
  }
}

export function buildGeminiHistoryText({ items, page, totalPages, totalCount, filterLabel }) {
  const lines = [
    `【Gemini Reset 近期事件 · ${filterLabel}】第 ${page}/${totalPages} 页（当前 RSS 共收录 ${totalCount} 条）`,
    `说明：列表来自 geminireset.com/feed.xml，不保证包含永久完整历史。`,
  ]
  if (!items.length) {
    lines.push('当前筛选条件下暂无事件。')
    return lines.join('\n')
  }
  for (const it of items) {
    lines.push(`#${it.index} [${it.kindShort}] ${it.publishedAtText} | ${it.title}`)
    if (it.author || it.sourceId) {
      lines.push(`   ${it.author ? `${it.author} · ` : ''}${it.sourceId ? `ID: ${it.sourceId}` : it.eventId}`)
    }
    if (it.quoteCard) lines.push(`   原文：${it.quoteCard}`)
  }
  lines.push(`发送 #gemini详情 <序号或ID> 查看完整原文与来源链接`)
  return lines.join('\n')
}

export function buildGeminiDetailText(item) {
  const lines = [
    `【Gemini Reset 事件详情】`,
    `标题：${item.title}`,
    `分类：${item.kindLabel}${item.rawCategory ? `（${item.rawCategory}）` : ''}`,
    `发布时间：${item.publishedAtText}${item.publishedAtRel ? `（${item.publishedAtRel}）` : ''}`,
    `事件标识：${item.eventId}${item.sourceId && item.sourceId !== item.eventId ? ` | 来源 ID：${item.sourceId}` : ''}`,
  ]
  if (item.author) lines.push(`来源作者：${item.author}`)
  if (item.summaryFull) lines.push(`摘要：${item.summaryFull}`)
  if (item.quoteFull) lines.push(`公告原文：\n${item.quoteFull}`)
  if (item.sourceUrl) lines.push(`原帖链接：${item.sourceUrl}`)
  if (item.link && item.link !== item.sourceUrl) lines.push(`站点页面：${item.link}`)
  lines.push(`提示：仅代表公开公告，请以 Antigravity 设置中的个人额度面板为准。`)
  return lines.join('\n')
}

export function buildGeminiPushText(events, monitor) {
  const lines = [`【Gemini Reset 变动播报】`]
  for (const ev of events) {
    lines.push(`▸ [${ev.badge}] ${ev.headline}`)
    if (ev.detail) lines.push(`  ${ev.detail}`)
    if (ev.quoteFull) lines.push(`  原文：${ev.quoteFull}`)
    if (ev.sourceUrl) lines.push(`  来源：${ev.sourceUrl}`)
  }
  lines.push(`数据源状态：${monitor.label}（上次成功：${monitor.lastSuccessText}）`)
  lines.push(`免责提示：公开公告不代表个人账户已刷新，请以 Antigravity 设置面板为准。`)
  return lines.join('\n')
}
