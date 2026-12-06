import plugin from '../../../lib/plugins/plugin.js'
import config from '../model/config.js'
import { PLUGIN_NAME } from '../model/paths.js'

export default class AiStateUpdate extends plugin {
  constructor() {
    super({
      name: 'AI-State-插件更新',
      dsc: '更新 AI-State-Plugin 插件与查看更新日志',
      event: 'message',
      priority: 500,
      rule: [
        {
          reg: /^#?(?:codex|cx|ai(?:状态|\s*state)?)\s*(?:插件)?\s*(强制)?更新(日志)?$/i,
          fnc: 'updatePlugin',
        },
      ],
    })
  }

  async updatePlugin(e) {
    const raw = (e.msg || '').trim()
    const isLog = raw.includes('日志')
    const isForce = raw.includes('强制')

    if (!isLog && !e.isMaster) {
      await e.reply('只有机器人主人可以执行插件更新。', Boolean(config.get().display.replyQuote))
      return true
    }

    try {
      const { update: Update } = await import('../../other/update.js')
      const updater = new Update()
      updater.e = Object.assign(Object.create(e), {
        msg: `#${isForce ? '强制' : ''}更新${isLog ? '日志' : ''}${PLUGIN_NAME}`,
      })
      return isLog ? await updater.updateLog() : await updater.update()
    } catch (err) {
      await e.reply(
        `调用云崽更新模块失败：${err.message}\n可手动在云崽根目录执行：git -C ./plugins/${PLUGIN_NAME} pull`,
        Boolean(config.get().display.replyQuote)
      )
      return true
    }
  }
}
