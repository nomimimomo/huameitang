# 话梅糖

[English](README.md)

话梅糖是 SillyTavern 里的小手机。平时它收在屏幕角落，显示日期、数字时间和下一项现实日程。正文里出现发给你的消息时，表盘会显示来信，点一下就能进入对应会话。想继续看剧情，收起手机就好。

当前版本为 **1.4**。

每次更新版本号增加 0.1，只保留一位小数，不加后缀。例如 0.2 → 0.3 → 0.4，0.9 之后为 1.0。

## 日历和待办

点时间或魔法棒中的「话梅糖」打开应用。表盘下方可直达消息、日历和一起听。设置里可选表盘背景。

**Editor 是正在使用插件的你**。现实日程跟随设备时区。Todo 仅属于 Editor，可以不填截止时间。填了截止时间，就能在当天的日历里看到同一项待办。点圆圈切换完成状态，点标题编辑或删除，点月份回到当天。

**剧情时间由你手动设置**，按聊天与用户身份隔离。User 是剧情中你操控的人物，Char 是所选活跃角色。只有勾选 User ↔ Char 时才共用同一事件，修改或删除会同时影响两列。时间未知时不触发剧情提醒。

计划只保存在当前站点的浏览器 IndexedDB，清除站点数据会丢失。计划不写入正文、世界书、模型请求或信箱备份。页面挂起时提醒可能延迟，关闭浏览器后无法保证提醒。

## 1.4 更新说明

- **思考链 `<think>` 流式剥离与跨版本判停/预算**：聊角色、主动来信与 AU 创作统一接入三步 `<think>` 清洗状态机（完整块移除、未闭合提示「思考中…」、末尾残缺前缀裁剪），`chunk.state?.reasoning` 读取，建连期/流式期 `AbortError` 统一判停，错误文案兼容 ST `1.13.4` 原始 JSON 与 `1.20.2` `Error`；短上下文改用本地 UTF-8 启发式估算，`countTokensSafe` 800ms 超时降级。
- **正则三域只读与零副作用宏沙箱**：按 ST 真实执行顺序 `GLOBAL → SCOPED → PRESET` 读取并清洗 `NaN` 深度脏数据；覆盖 `findRegex`/`replaceString`/`trimStrings` 三处入口拦截全部 12 个写变量宏及 `banned`/`pick`；经典 `Blob Worker` `200ms` 超时隔离 ReDoS（遇严格 CSP `SecurityError` 跳过而非回退主线程硬跑）。
- **播客双格式章节与无闪烁二分跳转**：优先 Podcasting 2.0 JSON Chapters v1.2、失败回退 RSS 内联 Podlove `<psc:chapters>`（`getElementsByTagNameNS`）；章节封面默认零请求，显式点击展开并附 `no-referrer`；`seeking` 锁防闪回，偏移 `>2s` 保留点击态并轻提示。
- **旗舰无障碍与单色手表皮肤收口**：流式容器 `aria-live="off"` + `aria-busy` 搭配常驻 `.hmt-sr-only` `role="status"` 播报器（来信批次防抖汇总）；补齐 `roving tabindex`、收起/展开不抢 `#send_textarea` 的焦点守卫、`@media (forced-colors: active)` 高对比保活与 SC 2.5.8 热区底线；修复新皮肤 `input[type=range]`、`\FE0E` 变体符、刘海条间距、表带投影收敛与 `prefers-reduced-motion` 置底。

## 1.3 更新说明

- **OPML 2.0 / RSS 安全解析与三层无代理降级**：支持 BOM/GBK 嗅探、`OPML ≤ 2 MB` / `RSS ≤ 5 MB` 闸门、拒绝 `<!ENTITY`/`DOCTYPE SYSTEM`、摘要去标签防资源预加载与 XSS、`<enclosure>`→Atom→`<media:content>` 选流及 `<itunes:duration>` 归一；导入按「直拉 RSS → Apple iTunes 索引 → 外链收藏卡」三层合规降级。
- **`--SmartTheme*` 视觉防污染升级**：离屏 `1x1 Canvas` sRGB 归一化（兼容 `color-mix()`/`oklch()`），透明/低 alpha 主题强制抬升至 `0.94` 并守卫 WCAG 2.1（`>= 4.6:1` 裕度），监听 `THEME_UPDATED` 自动重算；移除 `:where()` 与 `rem` 依赖，重置 `text-shadow`，移动端及拖拽态禁用 `backdrop-filter`。
- **单 `<audio>` 双轨睡眠定时器**：支持 `15/30/60 分钟` 与「播完本集」，持久化绝对墙钟 `deadlineMs`，`timeupdate` + `setTimeout` + `visibilitychange` + `ended` 防漂移；异步检测 `.volume` 可写性（iOS 自动降级直接停播）。
- **两步式纯 `.json` 离线全量备份与幂等分片合并**：默认排除本地大体积 BGM 二进制；两步导出规避 5 秒手势超时，60 秒延迟释放 Blob URL；导入校验 `<= 20 MB` / `<= 16` 层嵌套 / `reviver` 剔除原型污染 / 白名单字段映射，支持干跑预览与按主键 `updatedAt` 幂等合并。

## 1.2 更新说明

- **ST `1.20.2` 事件与快捷键冲突修复**：`MESSAGE_SWIPED(mesId)` 精确失效对应楼层缓存；`MESSAGE_DELETED` 按批量删除钳位并保留幸存楼层已读态；`CHAT_CHANGED` 入口捕获作用域并校验过期异步结果；`Escape` 仅响应可信按键（`isTrusted !== false`，规避合成事件误关）；设置页提供预设快捷键切换（默认 `Alt+Shift+H`，避开 `Alt+Shift+P` 冲突）。
- **`manifest.hooks.clean` 卸载清理全链路**：接入 `hooks.clean`（`huameitangCleanHook`，向下兼容 `1.13.4` 零报错），通过 `BroadcastChannel('hmt_lifecycle_v1')` 广播 `CLOSE_IDB` 关库并执行 `3000ms` IDB 删库 + `1500ms` 服务端快照清理（`POST /api/files/list` 扫描，`404` 自动回退已知路径）；设置页保留手动「清空全部数据」按钮兜底旧版 ST。
- **移动端中断状态机与 Standalone PWA 恢复**：单 `<audio>` 新增 `SYSTEM_INTERRUPTED` 意图守卫（绝不在蓝牙断开后自动外放），渐进增强 `navigator.audioSession` 与 `mediaSession.playbackState` 同步，`pause`/`visibilitychange`/`pagehide` 即时落盘书签；iOS Standalone 空库自动从服务端快照恢复并提示本地 BGM 需单独导入，左右预留 `>= 20px` 边缘手势安全区。

## 1.1 更新说明

- **本机 BGM 跨刷新持久化**：新增独立 IndexedDB 数据库 `hmt_bgm_audio_v1` 存储 `ArrayBuffer + mimeType`（规避 iOS WebKit `Blob` 写入 Bug），监听 `db.onclose` 自动重连；硬上限单文件 `20 MB` / 总量 `80 MB` 并预留 `50 MB` 同源安全垫（超限自动降级会话模式）；支持单曲改名、时长离屏探测（并发 ≤ 2）与一键清空缓存；播放仅保留单一活跃 `blob:` URL。
- **ST 原生 Slash 命令联动**：通过 `SillyTavern.getContext()` 幂等注册 `/hmt-open`、`/hmt-unread`、`/hmt-bgm`（兼容 `1.13.4–1.20.2`，不读 `SlashCommandEnumValue`），回调均返回字符串供 pipe。
- **后台来信感知（默认全关）**：支持后台标签页动态 `(N) ` 标题未读前缀（不污染 ST 原生标题）、用户手势开启的脱敏桌面通知与 `setAppBadge` 渐进增强，自动兼容局域网 HTTP 与 Android Chrome。

## 1.0 更新说明

- **正式发布准备**：新增根目录 `LICENSE`（GNU AGPLv3），切换英文主 `README.md` 并保留完整中文文档 `README_zh.md` 互链。
- **`manifest.json` 补全**：新增 `homePage`，保持 `display_name: "话梅糖"`、`minimum_client_version: "1.13.4"` 与 `auto_update: true`。
- **完整功能基线**：汇总 `0.2–0.9` 的小手表通知、正文气泡同步、群聊隔离、IndexedDB 与 `/api/files` 服务端备份、多标签协调、声明式零 ReDoS 自定义格式、脱敏诊断、单 `<audio>` 一起听 / 播客 / BGM（搜索、0.75–2x 倍速、本机导入、场景歌单）、TTS 闪避、离线搜索导出、桌面快捷键与移动端无障碍加固。

## 第一次使用

1. 在酒馆的扩展管理中选择安装扩展，粘贴仓库地址 `https://github.com/nomimimomo/huameitang`，安装后刷新页面。
2. 打开一个角色聊天，点击角落的表盘进入「此刻」。已有来信可以直接查看，无需配置模型。
3. 想回复消息或使用创作功能，先在酒馆连接管理器保存连接，再到小手机「设置」里选择。手机来信和「聊角色」共用一个连接，「一起听」和「AU 创作」各自选择。

## 收消息，还是聊剧情？

**「此刻 → 消息」里，你在和角色说话。** 话梅糖从正文中识别带有发件人和收件信息的消息，按会话整理。私聊在顶栏显示对方姓名，群聊在气泡里保留发言人。遇到无法确认收件人的格式，请以正文为准。

只想接收正文已有的消息，可以一直关闭「角色主动来信」。开启后，插件会按设置的楼层间隔尝试生成额外来信，默认间隔为 5 楼。这个间隔不影响正文消息的接收。

**「此刻 → 聊角色」里，你在和模型讨论剧情。** 可以问“他为什么没上车？”，也可以展开「本次资料与讨论设置」，选择预设中的静态文本或可核验的「今日说法」摘要。讨论不会写入剧情正文。切换聊天会清空当前讨论。

## 其他入口

| 入口 | 可以做什么 |
| --- | --- |
| 一起听 | 搜歌、查看歌单、播放音乐。收起手机或切换页面时继续播放。开启一起听后，角色可以点歌、短评，明确不喜欢时可尝试切歌。需要同源 Rainday 音乐服务。 |
| 创作 | 选择角色、人设和世界书资料，生成三个架空世界构想。选一个展开，预览后可新建独立世界书。 |
| 此刻 → 管理 | 选择酒馆已有的正则和楼层，预览匹配效果。含宏的内容可能暂停预览，以免影响当前聊天。 |
| 设置 → 本地示例 | 用合成音频和固定回答体验听歌与讨论。切换模式会停止播放并清空未保存的页面内容。 |

## 哪些内容会发给模型？

- **手机回复与主动来信**会使用角色简介、近期正文和手机消息。主动来信默认关闭，开启后可能自动产生模型费用。
- **聊角色**会发送角色设定、所选参考资料及最近 8 轮讨论。取消勾选摘要后，旧回答仍可能提到它。需要移除这部分上下文时，请清空讨论。
- **一起听**会使用简短角色设定、歌名、歌手和近期偏好。模型不接收音频。
- **AU 创作**会发送角色与用户人设、勾选的世界书内容和你的创作要求。

## 0.9 更新说明

- **长存档性能与配额熔断**：`MORE_MESSAGES_LOADED` 增量观察改为异步让出主线程并追踪 `minObservedMesId`，自动清理/`unobserve` 脱离 DOM 的楼层节点；`localStorage` 镜像写入上限收紧至 `262144` 字符，超限仅镜像轻量已读元数据（全量正文留驻 IndexedDB + `/api/files`），规避 iOS Safari 2 字节汉字配额提前爆满。
- **移动端弹窗与无障碍加固**：诊断弹窗 `<pre>` 补 `touch-action: pan-x pan-y; overscroll-behavior: contain;`、`max-block-size: min(85dvb, 100%)` 与四向 `env(safe-area-inset-*)` 安全区留白；拦截 `Escape` 冒泡避免误关酒馆抽屉，关闭弹窗时移动端防 `#send_textarea` 误聚焦弹键盘；新增 `prefers-reduced-motion: reduce` 动效降级。
- **存储耐久与发布准备**：启动时静默请求 `navigator.storage.persist()`（辅助防驱逐）；iOS Safari 非主屏幕标签页连续 7 天未访问仍可能被 ITP 清空本地存储，建议开启「备份到酒馆服务端」或将酒馆添加至主屏幕。新增 `.gitignore` 与英文隐私/外联披露声明。

## 0.8 更新说明

- **播客公开搜索（E1）**：播客页支持提交式关键词搜索（直连免 Key/CORS 的 Apple iTunes Search & Lookup API，限流 ≤ 15 次/分钟、指数退避与 24h 会话缓存，不发角色与聊天资料，不抓 RSS）。支持节目展开选集与直链一键试播/添加；离线或限流仍可手动添加直链。
- **平台与短链识别（E2）**：识别 Apple Podcasts（含 `apple.co`）、小宇宙（含 `xyzfm.link`）、喜马拉雅（含 `xima.tv`）与 Spotify，统一展示带完整主机名的 `noopener noreferrer` 安全外链；不做 `embed` 内嵌强控或私有接口抓取。
- **播客倍速（E3）**：支持 `0.75 / 1 / 1.25 / 1.5 / 2x` 切换，双写 `defaultPlaybackRate` / `playbackRate` 并在 `loadedmetadata` / `playing` 幂等重设、兜底 `webkitPreservesPitch`；切去 BGM 或网易云自动归 `1x`，回到播客恢复偏好。
- **本机音频多选导入（E4）**：BGM 页支持多选导入本机音频（纯扩展名 `accept` 规避 iOS 选择器灰显）。私有 `mintedBlobUrls` 注册表与 `https:` 白名单物理隔离，仅本次会话有效不写入持久化，并在移除/清空/销毁/`pagehide`（非 BFCache）时释放。
- **场景歌单与进度条（E5）**：支持自定义歌单（如「雨夜」「日常」）及曲目分类，浏览其他歌单不打断播放，循环/随机模式仅作用于正在播放的歌单；新增 BGM 进度条与时间显示。

## 0.7 更新说明

- **播客与 BGM 单路互停 MVP**：「一起听」页新增 `网易云 / 播客 / BGM` 切换，复用唯一 `<audio>` 宿主互斥播放（不做双路混音，规避 iOS `.volume` 只读与 Web Audio CORS 静音）。仅支持无凭据公网 HTTPS 直链（拦截私网与 `::ffff:`），临时签名链接仅驻内存不写永久书签；桌面不支持原生 HLS 的 `.m3u8` 提供 `noopener noreferrer` + `no-referrer` 安全外链。
- **能力探测、断点续听与 MediaSession 互斥**：基于 `loadedmetadata` 区分可拖动 VOD、不可定位流与直播流；仅 VOD 支持 `-15s/+30s`、进度条与事件驱动续听书签（播超 5 秒保存、距结尾不足 15 秒或播完清除、续听回退 3 秒）。播客模式清空 `prev/next` 仅留 `seek*`，音乐模式清空 `seek*` 仅留 `prev/next`。播客朗读闪避全平台统一「暂停 → 续播」，并与多标签 `AUDIO_CLAIM` 防抢播。
- **ST 1.20.2 与社区生态加固**：补齐酒馆助手 v4.13.2 `.TH-streaming` / `.mes_streaming` / `.mes_text.hidden!` / `[data-iframe-wrapper]` 同级退让；移动端列表补 `touch-action: pan-y;` 与 `100vh/100dvh` 双写，展开面板升至 `z-index: 5000`（收起表盘保持 `2500`）；扩充 `<thought>` / `<Status_block>` / `<UpdateVariable>` / `<ztl>` / `<小剧场>` 等硬排除标签；世界书 39 字段补 `constant`/`vectorized` 互斥；请求错误兼容 `Error` 与原始 JSON 双形态。

## 0.6 更新说明

- **多标签协调与音频互斥**：新增 `hmt_sync_v1` 双模同步总线（`BroadcastChannel` 优先、`storage` 降级），异页播放时自动静默暂停旧页音乐；已读、置顶与备份完成仅广播轻量元数据并在页面恢复可见后防抖重读。`pagehide` 不再发起 IndexedDB `readwrite` 事务（刷盘迁移至 `visibilitychange: hidden`），并补齐 `onversionchange` / `onblocked` 关闭协商与安全租约降级。
- **声明式自定义消息格式**：「设置 → 自定义消息格式」支持粘贴纯声明式 JSON 规则包（`xml_tag` / `line_prefix` / `delimited_block`），严格单遍线性扫描并禁止正则、脚本与原型链危险键；提取结果复用现有 `<think>`/`<status>` 屏蔽区、去重与收件人白名单。
- **一键脱敏诊断报告**：「设置 → 生成脱敏诊断报告」及 ST 调试菜单均支持弹窗明文预览与一键复制。报告严格采用白名单构造并执行 URL / API Key / 路径 / IP / Cookie-Auth 五类脱敏，不含聊天正文、角色密名或任何密钥。

## 0.5 更新说明

- 「设置 → 角色朗读时压低音乐」默认开启。酒馆通过 #tts_audio 朗读时降低音乐音量，结束后恢复。音量只读时改为暂停和续播。System TTS 使用系统语音合成，无法监听。
- 「此刻 → 消息」可离线搜索当前聊天已收录的消息，多个词用空格分隔。点结果定位消息，点「正文」回到原楼层。会话菜单可置顶或导出 Markdown。
- 桌面默认 Alt+Shift+P 展开或收起，Esc 逐层返回。回复和聊角色支持 Enter 发送、Shift+Enter 换行，输入法选词时防误发。移动端回车换行，点按钮发送。

## 0.4 更新说明

- 聊角色和 AU 支持流式显示。点「停止生成」可保留已显示的文字，不会停止酒馆正文生成。AU 未完成的 JSON 不能直接建书。
- 手机上拖动顶部把手可切换半屏、全屏和收起。消息和聊角色列表滚到顶部才能下拉收起。拖动手表松手后会吸附到屏幕边缘，预留至少 16px。
- 面板按黑白两种极端壁纸校验文字对比度，最低 4.5:1。表盘、导航和设置支持简体中文和英文。
- AU 下载和新建共用 ST 1.13.4 与 1.20.1 均可读的 39 个字段，位置限 0–6。条目默认不常驻，以 AU 专属关键词触发，导入后请先核对。

- 设置里可手动备份和合并恢复本账号的手机来往信件，包含正文、收发双方、会话标识和已读状态。正文楼层仍由酒馆保存。空库仅检查备份。请确认信件不含隐私或密钥，多台设备请依次操作。服务端没有跨设备条件写入，同时备份仍可能互相覆盖。
- 动态字数默认关闭。开启后按用户输入字数乘倍率提示模型，空输入下限为 0 时跳过。重 R 和滑动取最近用户输入，续写不注入。宏为 {{hmt_target_words}}。
- 原生群聊按群与聊天隔离，私信须用原始头像文件名标明发件人。主动来信只选活跃成员，一起听可手选锁定成员。

## Privacy & Network Disclosure

This extension sends no telemetry and makes no external requests on startup. When explicitly enabled or triggered by the user: (1) optional AI features send chat context to your configured LLM provider via SillyTavern; (2) optional podcast search sends query terms to the public Apple iTunes Search API; (3) optional server backup stores/deletes snapshots in your SillyTavern user directory via `/api/files` (otherwise data stays in browser IndexedDB).

iOS Safari note: non-PWA browser tabs inactive for 7 days may have browser storage cleared by ITP. Enable server backup or add SillyTavern to your Home Screen for durability.

## 附录：零正则自定义消息格式示例

以下声明式规则包可直接粘贴到「设置 → 自定义消息格式」（仅使用线性扫描，不含任何正则或脚本，可直接按需修改标签名与分隔符）：

```json
{
  "schemaVersion": 1,
  "rules": [
    {
      "mode": "xml_tag",
      "tagName": "wxmsg",
      "fields": {
        "sender": { "source": "attr", "name": "from" },
        "recipient": { "source": "attr", "name": "to" },
        "timestamp": { "source": "attr", "name": "time" },
        "body": { "source": "innerText" }
      }
    },
    {
      "mode": "line_prefix",
      "linePrefix": "【私信】",
      "fieldSeparator": "：",
      "fields": {
        "sender": { "source": "column", "index": 0 },
        "body": { "source": "column", "index": 1 },
        "recipient": { "source": "literal", "value": "我" }
      }
    },
    {
      "mode": "delimited_block",
      "openDelimiter": "===新消息===",
      "closeDelimiter": "===END===",
      "kvSeparator": "：",
      "fields": {
        "sender": { "source": "kvKey", "key": "发信人" },
        "recipient": { "source": "kvKey", "key": "收信人" },
        "timestamp": { "source": "kvKey", "key": "时间" },
        "body": { "source": "kvKey", "key": "内容" }
      }
    }
  ]
}
```
