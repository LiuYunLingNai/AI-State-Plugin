import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { getAccuracy, getForecast, getSignals } from '../model/api.js'
import {
  buildForecastText,
  buildSignalsText,
  formatBrier,
  formatProbability,
  formatRelativeAge,
  formatTime,
  getConfidenceLabel,
} from '../model/formatter.js'
import { replyCard } from '../model/render.js'

export default class CodexForecast extends plugin {
  constructor() {
    super({
      name: 'CodexReset-预测与线索',
      dsc: '查询 24h/48h 重置概率预测、30 天 Brier 准确度与待核验公开线索',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:预测|概率|准确度|回测|forecast|accuracy)|重置预测|重置概率)(?:\s+(刷新|强制|refresh))?$/i,
          fnc: 'showForecast',
        },
        {
          reg: /^#?(?:(?:codex|cx)\s*(?:线索|信号|signals?)|重置线索)(?:\s+(\d+))?$/i,
          fnc: 'showSignals',
        },
      ],
    })
  }

  async showForecast(e) {
    const force = /(?:刷新|强制|refresh)$/i.test((e.msg || '').trim())
    try {
      const [forecastRes, accuracyRes] = await Promise.all([
        getForecast({ force }),
        getAccuracy({ force }).catch(() => ({ data: null })),
      ])

      const forecast = forecastRes.data || {}
      const accuracy = accuracyRes.data || null

      const p24 = formatProbability(forecast.probability_24h)
      const p48 = formatProbability(forecast.probability_48h)

      const viewData = {
        p24,
        p48,
        confidence: forecast.confidence || 'unknown',
        confidenceLabel: getConfidenceLabel(forecast.confidence),
        sampleSize: forecast.sample_size ?? 0,
        modelVersion: forecast.model_version || '未知',
        generatedAtApi: forecast.generated_at ? formatTime(forecast.generated_at) : '暂无生成时间',
        explanation: Array.isArray(forecast.explanation) ? forecast.explanation : [],
        accuracy: accuracy
          ? {
              windowDays: accuracy.window_days ?? 30,
              samples24: accuracy['24h']?.samples ?? 0,
              brier24: formatBrier(accuracy['24h']?.brier_score),
              samples48: accuracy['48h']?.samples ?? 0,
              brier48: formatBrier(accuracy['48h']?.brier_score),
            }
          : null,
        fromCache: forecastRes.fromCache,
        renderedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'forecast', viewData, buildForecastText(forecast, accuracy))
    } catch (err) {
      await e.reply(`获取 Codex 预测数据失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }

  async showSignals(e) {
    const match = (e.msg || '').trim().match(/^#?(?:(?:codex|cx)\s*(?:线索|信号|signals?)|重置线索)(?:\s+(\d+))?$/i)
    const cfg = config.get()
    const limit = Math.max(1, Math.min(20, Number(match?.[1]) || cfg.display.signalsLimit || 8))
    try {
      const { data, fromCache } = await getSignals()
      const rawList = Array.isArray(data?.signals) ? data.signals : []
      const sliced = rawList.slice(0, limit).map((item, i) => ({
        index: i + 1,
        id: item.id || '',
        kind: (item.kind || 'signal').toUpperCase(),
        title: item.title || '无标题线索',
        summary: item.summary || '待核验公开线索，尚未经第一方确认。',
        url: item.url || '',
        detectedAt: formatTime(item.detected_at),
        detectedRel: formatRelativeAge(item.detected_at),
        status: item.status || 'unverified',
      }))

      const viewData = {
        signals: sliced,
        total: rawList.length,
        limit,
        fromCache,
        renderedAt: formatTime(new Date().toISOString()),
      }

      await replyCard(e, 'signals', viewData, buildSignalsText(rawList.slice(0, limit), rawList.length))
    } catch (err) {
      await e.reply(`获取待核验线索失败：${err.message}`, Boolean(config.get().display.replyQuote))
    }
    return true
  }
}
