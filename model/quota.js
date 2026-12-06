const MONTH_MAP = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
}

function parseDurationToMs(text) {
  let totalMs = 0
  let matched = false
  const dayM = text.match(/(\d+(?:\.\d+)?)\s*(?:d|day|days|天)/i)
  const hrM = text.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)/i)
  const minM = text.match(/(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)(?![a-z])/i)
  if (dayM) { totalMs += Number(dayM[1]) * 86400000; matched = true }
  if (hrM) { totalMs += Number(hrM[1]) * 3600000; matched = true }
  if (minM) { totalMs += Number(minM[1]) * 60000; matched = true }
  return matched ? Math.round(totalMs) : null
}

function parseClockTime(str) {
  const m = str.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i)
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2])
  const ampm = m[3]?.toLowerCase()
  if (ampm === 'pm' && hour < 12) hour += 12
  if (ampm === 'am' && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

/**
 * 解析恢复时间片段：支持
 * - 相对时长：in 2h 15m / 3天14小时 / 45m
 * - ISO / 年月日：2026-12-07 09:00 / 12/07 09:00 / 12月7日 09:00
 * - 英文月日：Dec 7 09:00 / Dec 7, 2:30 PM / 7 Dec 14:00
 * - 仅时分：18:45 / 6:30 PM（自动推算今天或明天最近的未来时刻）
 */
export function parseResetTime(fragment, now = new Date(), { maxHorizonDays = 10 } = {}) {
  if (!fragment) return null
  const text = String(fragment).trim()
  if (!text) return null

  // 0) 完整带时区偏移或紧邻数字 Z 的 ISO 8601 字符串（如 2026-12-07T09:00:00Z / +08:00）
  const isoMatch = text.match(/(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))/i)
  if (isoMatch) {
    const isoStr = isoMatch[1].replace(' ', 'T')
    const ms = Date.parse(isoStr)
    if (!Number.isNaN(ms)) {
      return { resetAt: new Date(ms).toISOString(), inferredDate: false, raw: text }
    }
  }

  const hasExplicitDate =
    /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(text) ||
    /(?:^|[^\d])\d{1,2}[/-]\d{1,2}(?:[^\d]|$)/.test(text) ||
    /\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/.test(text) ||
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}\b/i.test(text) ||
    /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i.test(text)

  const isUtc = /(?:(?:\b(?:utc|gmt)\b)|(?:\d\s*z\b))/i.test(text)

  // 1) 相对倒计时，例如 "in 2h 15m", "3d 14h", "3天14小时"
  if (!hasExplicitDate && !/\d{1,2}:\d{2}/.test(text)) {
    const durMs = parseDurationToMs(text)
    if (durMs != null && durMs > 0) {
      return {
        resetAt: new Date(now.getTime() + durMs).toISOString(),
        inferredDate: false,
        raw: text,
      }
    }
  }

  // 2) YYYY-MM-DD HH:mm
  const ymd = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (ymd) {
    const clk = parseClockTime(text) || { hour: 0, minute: 0 }
    const dt = isUtc
      ? new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), clk.hour, clk.minute))
      : new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), clk.hour, clk.minute)
    if (!Number.isNaN(dt.getTime())) {
      return { resetAt: dt.toISOString(), inferredDate: false, raw: text }
    }
  }

  // 2.5) 无年份 MM/DD 或 MM-DD（如 "12/07 09:00" 或 "12-07 09:00 UTC"）
  const mdSlash = text.match(/(?:^|[^\d])(\d{1,2})[/-](\d{1,2})(?=$|[^\d])/)
  if (mdSlash) {
    const monthNum = Number(mdSlash[1])
    const dayNum = Number(mdSlash[2])
    if (monthNum >= 1 && monthNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      const clk = parseClockTime(text) || { hour: 0, minute: 0 }
      let dt = isUtc
        ? new Date(Date.UTC(now.getUTCFullYear(), monthNum - 1, dayNum, clk.hour, clk.minute))
        : new Date(now.getFullYear(), monthNum - 1, dayNum, clk.hour, clk.minute)
      if (dt.getTime() < now.getTime() - 12 * 3600000) {
        dt = isUtc
          ? new Date(Date.UTC(now.getUTCFullYear() + 1, monthNum - 1, dayNum, clk.hour, clk.minute))
          : new Date(now.getFullYear() + 1, monthNum - 1, dayNum, clk.hour, clk.minute)
      }
      if (!Number.isNaN(dt.getTime())) {
        return { resetAt: dt.toISOString(), inferredDate: false, raw: text }
      }
    }
  }

  // 3) 中文月日：12月7日 09:00
  const cnMd = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/)
  if (cnMd) {
    const clk = parseClockTime(text) || { hour: 0, minute: 0 }
    const month = Number(cnMd[1]) - 1
    const day = Number(cnMd[2])
    let dt = isUtc
      ? new Date(Date.UTC(now.getUTCFullYear(), month, day, clk.hour, clk.minute))
      : new Date(now.getFullYear(), month, day, clk.hour, clk.minute)
    if (dt.getTime() < now.getTime() - 12 * 3600000) {
      dt = isUtc
        ? new Date(Date.UTC(now.getUTCFullYear() + 1, month, day, clk.hour, clk.minute))
        : new Date(now.getFullYear() + 1, month, day, clk.hour, clk.minute)
    }
    return { resetAt: dt.toISOString(), inferredDate: false, raw: text }
  }

  // 4) 英文月日："Dec 7 09:00" 或 "7 Dec 09:00"
  const enMd1 = text.match(/\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i)
  const enMd2 = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?\b/i)
  let monthIdx = null
  let dayNum = null
  if (enMd1 && MONTH_MAP[enMd1[1].toLowerCase()] !== undefined) {
    monthIdx = MONTH_MAP[enMd1[1].toLowerCase()]
    dayNum = Number(enMd1[2])
  } else if (enMd2 && MONTH_MAP[enMd2[2].toLowerCase()] !== undefined) {
    monthIdx = MONTH_MAP[enMd2[2].toLowerCase()]
    dayNum = Number(enMd2[1])
  }
  if (monthIdx !== null && dayNum) {
    const clk = parseClockTime(text) || { hour: 0, minute: 0 }
    let dt = isUtc
      ? new Date(Date.UTC(now.getUTCFullYear(), monthIdx, dayNum, clk.hour, clk.minute))
      : new Date(now.getFullYear(), monthIdx, dayNum, clk.hour, clk.minute)
    if (dt.getTime() < now.getTime() - 12 * 3600000) {
      dt = isUtc
        ? new Date(Date.UTC(now.getUTCFullYear() + 1, monthIdx, dayNum, clk.hour, clk.minute))
        : new Date(now.getFullYear() + 1, monthIdx, dayNum, clk.hour, clk.minute)
    }
    return { resetAt: dt.toISOString(), inferredDate: false, raw: text }
  }

  // 5) 纯时钟 "18:45" / "6:30 PM"（默认推断为下一个匹配时刻）
  const clk = parseClockTime(text)
  if (clk) {
    let dt = isUtc
      ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), clk.hour, clk.minute))
      : new Date(now.getFullYear(), now.getMonth(), now.getDate(), clk.hour, clk.minute)
    if (dt.getTime() <= now.getTime()) {
      dt = new Date(dt.getTime() + 86400000)
    }
    const maxMs = maxHorizonDays * 86400000
    if (dt.getTime() - now.getTime() <= maxMs) {
      return { resetAt: dt.toISOString(), inferredDate: true, raw: text }
    }
  }

  return null
}

function parseLineQuota(line, now, { isWeekly = false } = {}) {
  const pctMatch = line.match(/(\d{1,3}(?:\.\d+)?)\s*%\s*(used|spent|已用|left|remaining|剩余)?/i)
  let remainingPct = null
  if (pctMatch) {
    const val = Math.max(0, Math.min(100, Number(pctMatch[1])))
    const tag = (pctMatch[2] || '').toLowerCase()
    const isUsed = tag === 'used' || tag === 'spent' || tag === '已用'
    remainingPct = isUsed ? Math.max(0, 100 - val) : val
  }

  let resetFragment = ''
  const parenReset = line.match(/\(\s*(?:resets?|恢复|重置)\s*(?:at|on|in)?\s*([^)]+)\)/i)
  if (parenReset) {
    resetFragment = parenReset[1]
  } else {
    const inlineReset = line.match(/(?:resets?|恢复于?|重置于?)\s*(?:at|on|in|:)?\s*(.+)$/i)
    if (inlineReset) {
      resetFragment = inlineReset[1].replace(/[)）]+$/, '')
    } else {
      // 简写支持：例如 "5h 78% 18:45" 或 "周 42% 3天14小时"
      const afterPct = pctMatch ? line.slice(pctMatch.index + pctMatch[0].length).trim() : ''
      if (afterPct) resetFragment = afterPct
    }
  }

  const parsedTime = parseResetTime(resetFragment, now, { maxHorizonDays: isWeekly ? 14 : 2 })
  if (remainingPct === null && !parsedTime) return null

  return {
    remainingPct,
    resetAt: parsedTime?.resetAt || null,
    inferredDate: Boolean(parsedTime?.inferredDate),
    rawTime: parsedTime?.raw || resetFragment || '',
  }
}

/**
 * 解析 Codex CLI `/status` 输出或简写文本
 * 支持多行原文，例如：
 *   5h limit:      [████████████████████] 78% left (resets 18:45)
 *   Weekly limit:  [████████████░░░░░░░░] 42% left (resets Dec 7 09:00)
 * 以及单行简写：
 *   5h 78% 18:45 周 42% 3天14小时
 */
export function parseCodexStatusText(rawText, now = new Date()) {
  const text = String(rawText || '').trim()
  if (!text) return null

  let fiveHour = null
  let weekly = null

  // 拆分为逻辑片段：同时支持换行和单行同时写 5h + 周
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .flatMap(line => {
      const hasBoth =
        /(?:5\s*[-]?\s*(?:h|hr|hour|小时))/i.test(line) &&
        /(?:weekly|7\s*[-]?\s*d(?:ay)?|每周|周额度|周限额|\s周(?:\s|:|：|\d))/i.test(line)
      if (!hasBoth) return [line]
      return line.split(/(?=(?:weekly|7\s*[-]?\s*d(?:ay)?|每周|周额度|周限额|(?<=\s)周(?:\s|:|：|\d)))/i)
    })
    .map(l => l.trim())
    .filter(Boolean)

  for (const line of lines) {
    if (!fiveHour && /(?:5\s*[-]?\s*(?:h|hr|hour|小时)|primary\s*limit)/i.test(line)) {
      const parsed = parseLineQuota(line, now, { isWeekly: false })
      if (parsed) fiveHour = parsed
      continue
    }
    if (!weekly && /(?:weekly|7\s*[-]?\s*d(?:ay)?|每周|周额度|周限额|(?:^|\s)周(?:\s|:|：|\d|$)|secondary\s*limit)/i.test(line)) {
      const parsed = parseLineQuota(line, now, { isWeekly: true })
      if (parsed) weekly = parsed
    }
  }

  if (!fiveHour && !weekly) return null
  return {
    fiveHour,
    weekly,
    parsedAt: now.toISOString(),
  }
}

export function formatCountdownMs(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '未知'
  if (ms <= 0) return '已恢复 / 即将刷新'
  const totalMin = Math.floor(ms / 60000)
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  const parts = []
  if (days > 0) parts.push(`${days} 天`)
  if (hours > 0 || days > 0) parts.push(`${hours} 小时`)
  parts.push(`${mins} 分`)
  return parts.join(' ')
}

/**
 * 计算每日可持续用量预算与耗尽预测（复刻 codexreset.dev/zh/calculator 逻辑）
 * @param {object} params
 * @param {number} params.remainingPct 周剩余额度（0-100）
 * @param {number} params.remainingHours 距离恢复的小时数（>0）
 * @param {number|null} [params.dailyUsagePct] 当前每日消耗百分点（如 17.5 表示 17.5%/天）
 */
export function calculateBudget({ remainingPct, remainingHours, dailyUsagePct = null }) {
  const remPct = Math.max(0, Math.min(100, Number(remainingPct)))
  const remHours = Math.max(0.01, Number(remainingHours))
  const remDays = remHours / 24
  const sustainablePerDay = remPct / remDays

  const result = {
    remainingPct: Number(remPct.toFixed(1)),
    remainingHours: Number(remHours.toFixed(2)),
    remainingDays: Number(remDays.toFixed(2)),
    remainingText: formatCountdownMs(remHours * 3600000),
    sustainablePerDay: Number(sustainablePerDay.toFixed(1)),
    dailyUsagePct: dailyUsagePct != null && Number(dailyUsagePct) > 0 ? Number(Number(dailyUsagePct).toFixed(1)) : null,
    willRunOut: false,
    runoutDays: null,
    runoutText: null,
    waitHours: 0,
    waitText: '0 分（可持续用到恢复）',
    reduceByPct: 0,
    advice: '',
    chart: null,
  }

  if (result.dailyUsagePct !== null) {
    const runoutDays = remPct / result.dailyUsagePct
    const runoutHours = runoutDays * 24
    result.runoutDays = Number(runoutDays.toFixed(2))
    result.runoutText = formatCountdownMs(runoutHours * 3600000)
    if (runoutHours < remHours) {
      result.willRunOut = true
      result.waitHours = Number((remHours - runoutHours).toFixed(2))
      result.waitText = formatCountdownMs(result.waitHours * 3600000)
      result.reduceByPct = Number(
        Math.max(0, ((result.dailyUsagePct - sustainablePerDay) / result.dailyUsagePct) * 100).toFixed(1)
      )
      result.advice = `将每日用量减少 ${result.reduceByPct}%（降至约 ${result.sustainablePerDay}% / 天），可避免在恢复前用尽额度。`
    } else {
      const surplusAtReset = Math.max(0, remPct - result.dailyUsagePct * remDays)
      result.advice = `按当前速度可持续使用至额度恢复，恢复时预计还剩 ${surplusAtReset.toFixed(1)}%。`
    }
  } else {
    result.advice = `建议将每天消耗控制在 ${result.sustainablePerDay}% 以内，可平稳撑到周额度恢复。`
  }

  // 生成 SVG 曲线坐标（满宽 viewBox: 760x192，x: 48..736, y: 18..158，对应 100%..0%）
  const x0 = 48
  const xMax = 736
  const yTop = 18
  const yBot = 158
  const toY = pct => Number((yBot - (Math.max(0, Math.min(100, pct)) / 100) * (yBot - yTop)).toFixed(1))
  const startY = toY(remPct)

  let actualEndX = xMax
  let actualEndY = toY(remPct)
  if (result.dailyUsagePct !== null) {
    if (result.willRunOut) {
      actualEndX = Number((x0 + (result.runoutDays / remDays) * (xMax - x0)).toFixed(1))
      actualEndY = yBot
    } else {
      actualEndX = xMax
      actualEndY = toY(Math.max(0, remPct - result.dailyUsagePct * remDays))
    }
  }

  result.chart = {
    x0,
    xMax,
    yTop,
    yBot,
    startY,
    recommendedLine: `${x0},${startY} ${xMax},${yBot}`,
    recommendedArea: `M ${x0} ${startY} L ${xMax} ${yBot} L ${x0} ${yBot} Z`,
    actualLine: result.dailyUsagePct !== null ? `${x0},${startY} ${actualEndX},${actualEndY}` : null,
    actualArea:
      result.dailyUsagePct !== null
        ? `M ${x0} ${startY} L ${actualEndX} ${actualEndY} L ${actualEndX} ${yBot} L ${x0} ${yBot} Z`
        : null,
    actualEndX,
    actualEndY,
    midDayLabel: `${(remDays / 2).toFixed(1)} 天后`,
  }

  return result
}

export function buildQuotaReport(record, { dailyUsagePct = null, now = new Date() } = {}) {
  const ringCirc = 263.89 // 2 * PI * 42
  const buildSlot = slot => {
    if (!slot) return null
    const resetMs = slot.resetAt ? Date.parse(slot.resetAt) : NaN
    const diffMs = Number.isNaN(resetMs) ? null : resetMs - now.getTime()
    const remainingPct = slot.remainingPct != null ? Number(slot.remainingPct) : null
    const clampedPct = remainingPct != null ? Math.max(0, Math.min(100, remainingPct)) : 0
    return {
      remainingPct,
      usedPct: remainingPct != null ? Number((100 - remainingPct).toFixed(1)) : null,
      ringCirc,
      ringOffset: Number((ringCirc * (1 - clampedPct / 100)).toFixed(2)),
      resetAt: slot.resetAt || null,
      expired: diffMs != null && diffMs <= 0,
      diffMs,
      countdownText: formatCountdownMs(diffMs),
      inferredDate: Boolean(slot.inferredDate),
      rawTime: slot.rawTime || '',
    }
  }

  const fiveHour = buildSlot(record?.fiveHour)
  const weekly = buildSlot(record?.weekly)

  let budget = null
  if (weekly && weekly.remainingPct != null && weekly.diffMs != null && weekly.diffMs > 0) {
    budget = calculateBudget({
      remainingPct: weekly.remainingPct,
      remainingHours: weekly.diffMs / 3600000,
      dailyUsagePct: dailyUsagePct ?? record?.dailyUsagePct ?? null,
    })
  }

  return {
    fiveHour,
    weekly,
    budget,
    savedAt: record?.savedAt || record?.parsedAt || now.toISOString(),
  }
}

export function buildQuotaText(report, formatTimeFn) {
  const lines = [`【我的 Codex 个人额度倒计时】`]
  if (report.fiveHour) {
    const f = report.fiveHour
    lines.push(
      `5 小时额度：剩余 ${f.remainingPct != null ? `${f.remainingPct}%` : '未知'} | 倒计时：${f.countdownText}`
    )
    if (f.resetAt) lines.push(`  预计恢复：${formatTimeFn(f.resetAt)}`)
  }
  if (report.weekly) {
    const w = report.weekly
    lines.push(
      `每周额度：剩余 ${w.remainingPct != null ? `${w.remainingPct}%` : '未知'} | 倒计时：${w.countdownText}`
    )
    if (w.resetAt) {
      lines.push(`  预计恢复：${formatTimeFn(w.resetAt)}${w.inferredDate ? '（日期为自动推算）' : ''}`)
    }
  }
  if (report.budget) {
    const b = report.budget
    lines.push(`--- 每日可持续用量估算 ---`)
    lines.push(`建议每日预算：${b.sustainablePerDay}% / 天（距恢复 ${b.remainingText}）`)
    if (b.dailyUsagePct != null) {
      lines.push(`当前每日消耗：${b.dailyUsagePct}% / 天`)
      lines.push(`预计用尽时间：${b.runoutText}`)
      lines.push(`预计等待时间：${b.waitText}`)
    }
    lines.push(`建议：${b.advice}`)
  }
  lines.push(`数据仅保存在本机，不会上传到任何第三方。`)
  return lines.join('\n')
}
