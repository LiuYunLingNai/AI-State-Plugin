# codex-reset-plugin

面向 **TRSS-Yunzai / Miao-Yunzai（Yunzai-V3）** 的 **Codex & Gemini Reset** 监控大插件，同时支持：
- **Codex Reset**（[codexreset.dev/zh/api/](https://codexreset.dev/zh/api/)）：全部 7 个公开端点、自动群播报、本地 `/status` 个人额度倒计时与每日预算计算器；
- **Gemini Reset**（[geminireset.com](https://geminireset.com)）：Google Antigravity (Gemini) 最新重置公告、待兑现重置预告、历史间隔统计、RSS 近期事件（重置 / 预告 / 额度调整）与独立逐目标重试推送。

内置图片卡片渲染（Clarity 暖纸松绿 / Obsidian 深焙暖咖双主题，失败自动回退纯文字）与完整锅巴面板配置。

---

## 安装方式

本插件直接复用云崽自带依赖（`art-template`、`yaml`、`chokidar`、`puppeteer`、`https-proxy-agent` 等），**无需额外安装第三方依赖**。

在云崽根目录下执行：

```bash
git clone --depth=1 https://github.com/LiuYunLingNai/codex-reset-plugin.git ./plugins/codex-reset-plugin
```

如果国内访问 GitHub 较慢，可以使用代理镜像（示例）：

```bash
git clone --depth=1 https://gh-proxy.com/https://github.com/LiuYunLingNai/codex-reset-plugin.git ./plugins/codex-reset-plugin
```

安装完成后**重启云崽**即可生效；首次加载会自动生成用户配置文件 `plugins/codex-reset-plugin/config/config/config.yaml`。

### 更新插件

机器人主人可以直接在聊天中发送：

- `#codex更新` / `#cx更新`：拉取最新版本
- `#codex强制更新` / `#cx强制更新`：强制覆盖更新
- `#codex更新日志` / `#cx更新日志`：查看近期更新记录

也可以在云崽根目录手动执行：

```bash
git -C ./plugins/codex-reset-plugin pull
```

### 卸载插件

删除 `plugins/codex-reset-plugin` 目录并重启云崽。

---

## 配置说明

支持两种方式修改配置（修改后即时生效，仅更改轮询 Cron 需重启）：

1. **锅巴面板（推荐）**：进入锅巴 Web 面板 → **插件管理** → **Codex Reset 监控助手**，可视化配置 API 地址、响应语言、缓存秒数、HTTP/HTTPS 代理、**视觉主题（Clarity 明亮松绿报刊风 / Obsidian 深邃暗夜仪表盘风）**、**高清缩放倍率**、图片渲染开关、显示时区、轮询 Cron 和推送群组。
2. **手动编辑**：修改 `plugins/codex-reset-plugin/config/config/config.yaml`（请勿直接改 `default_config/config.yaml`）。

> 若部署服务器无法直连 `codexreset.dev` 或 `geminireset.com`，在配置的 `api.proxy` 中填写 HTTP/HTTPS 代理地址（例如 `http://127.0.0.1:7890`）即可。Gemini 默认开启 `gemini.api.inheritProxy: true`，当 `gemini.api.proxy` 留空时自动继承 `api.proxy`；如需分开设置，直接填写 `gemini.api.proxy` 或关闭 `inheritProxy`。
> 代理请求基于 Node 原生 `http/https` + `https-proxy-agent` 实现，不依赖宿主被覆盖为 `global.fetch` 的 `node-fetch`。

---

## 功能与指令速查

所有指令均兼容中英文别名且**不区分大小写**：

### 1. 状态与历史查询
| 指令 | 别名 | 说明 |
| :--- | :--- | :--- |
| `#codex` / `#codex状态` | `#cx`、`#今日重置`、`#重置状态` | 综合总览卡片（今日状态、最近全局/备用重置、24/48h 预测、官方服务、监控来源），尾部加 `刷新` 可强制拉取 |
| `#codex历史 [类型] [页码]` | `#cx历史`、`#重置历史` | 分页查看重置历史，类型支持 `全局` / `备用` / `全部`，如 `#codex历史 全局 2` |
| `#codex详情 <序号或ID>` | `#cx事件`、`#重置详情` | 查看单条记录的完整原始证据（`/api/events/:id`），支持直接填历史序号如 `#codex详情 1` |

### 2. 预测、准确度与线索
| 指令 | 别名 | 说明 |
| :--- | :--- | :--- |
| `#codex预测` | `#cx预测`、`#codex准确度`、`#重置预测` | 查看 24h / 48h 重置概率、置信度、样本量及近 30 天 Brier 回测分数 |
| `#codex线索 [数量]` | `#cx线索`、`#重置线索` | 查看最近的待核验公开社区/GitHub 线索（`/api/signals`，未经第一方确认） |

### 3. 定时轮询与自动群推送
| 指令 | 权限 | 说明 |
| :--- | :--- | :--- |
| `#codex订阅` / `#codex开启推送` | 群主 / 群管理 / 主人 | 开启本群自动播报（默认每 15 分钟检查一次） |
| `#codex关闭推送` / `#codex取消订阅` | 群主 / 群管理 / 主人 | 关闭本群自动播报 |
| `#codex推送状态` | 所有人 | 查看轮询开关、频率、本群订阅状态与基线时间 |
| `#codex立即检查` | 机器人主人 | 手动触发一次轮询比对并推送最新变更 |

> 首次启动轮询仅记录当前基线状态，不会补推历史旧消息；当检测到**新全局重置**、**新备用重置**、**独立核验确认升级**或 **OpenAI 官方服务状态变更**时自动播报。

### 4. 个人 `/status` 额度解析与每日预算计算（纯本机存储）
数据按用户 QQ 号保存在本地 `data/user_quotas.json`，**不会上传到任何外部服务器**。

- **解析并保存**：在本地 Codex CLI 执行 `/status` 后复制含 `5h limit` 与 `Weekly limit` 的两行直接发给机器人：
  ```text
  #codex额度 5h limit: 78% left (resets 18:45)
  Weekly limit: 42% left (resets Dec 7 09:00)
  ```
  也支持中文简写：`#codex额度 5h 78% 18:45 周 42% 3天14小时`
- **查看实时倒计时**：`#codex我的额度` / `#cx我的额度`
- **计算每日可用预算**：
  - 已保存个人周额度时，直接发 `#codex计算 17.5`（填入当前每日消耗 %）
  - 或手动传参：`#codex计算 42 3.5 17.5`（周剩余 %、距恢复天数或 `3天14小时`、每日消耗 %）
  - 自动输出建议每日预算、预计用尽时间、断档等待时间及剩余额度对比曲线图
- **清除本地记录**：`#codex清除额度`

### 5. Gemini Reset 查询与独立群推送（Google Antigravity）
数据来自 `geminireset.com` 公开接口（`/api/v1/status.json`、`/api/v1/health.json`、`/feed.xml`），**不代表个人账户额度状态，也不做下次重置概率预测**。订阅群组、私聊列表与推送基线均独立保存在 `gemini.push` 与 `data/gemini_push_state.json`，不会与 Codex 混淆。

| 指令 | 别名 / 权限 | 说明 |
| :--- | :--- | :--- |
| `#gemini` / `#gemini状态` | `#gm`、`#gm状态`、`#反重力状态`（可加 `刷新`） | 最新公开重置公告、原帖摘录、待兑现预告、历史间隔统计与数据源追踪器状态 |
| `#gemini历史 [类型] [页码]` | `#gm历史`、`#反重力历史` | 分页查看 RSS 近期事件，支持筛选 `重置` / `预告` / `额度` / `全部`（列表来自 RSS，不保证永久全量历史） |
| `#gemini详情 <序号或ID>` | `#gm详情`、`#gemini事件` | 纯文字输出完整英文公告原文与来源链接，序号严格对应本会话最近一次筛选列表 |
| `#gemini订阅` / `#gemini关闭推送` | 群主 / 群管理 / 主人 | 开关本群 Gemini 自动播报，双向同步 `config.yaml` 的 `gemini.push.groups` 并清理已退订群的重试队列 |
| `#gemini推送状态` | 所有人 | 查看模块/轮询开关、Cron、本群订阅状态、上次检查时间、待重试队列及最近发送结果 |
| `#gemini立即检查` | 仅机器人主人 | 手动触发一次轮询及到期失败重试（遵守去重与指数退避策略） |
| `#gemini帮助` | `#gm帮助`、`#gemini help` | 查看 Gemini 专属指令说明 |

> 推送采用**逐目标状态与退避重试**：仅在适配器确认发送成功后才标记目标完成；部分群发送失败时仅重试失败目标，避免成功群重复收消息。

### 6. 插件帮助与更新
- `#codex帮助` / `#cx帮助` / `#codex help` / `#重置帮助`
- `#gemini帮助` / `#gm帮助` / `#gemini help`
- `#codex更新` / `#codex强制更新` / `#codex更新日志`

---

## 数据来源与免责声明

- Codex 公开数据来源：[Codex Reset Open API (`codexreset.dev/zh/api/`)](https://codexreset.dev/zh/api/)
- Gemini 公开数据来源：[Gemini Reset (`geminireset.com`)](https://geminireset.com)（含公开方法论说明 [methodology](https://geminireset.com/methodology/)）
- 本插件为独立社区工具，与 OpenAI 及 Google 无隶属关系；公开重置公告不代表所有个人账户已同步刷新，请以对应客户端内的个人额度面板为准。
