# Changelog

## 20261218-r24 — 2026-12-18（完整分享包）

- 合并 12 月 11 日和 13 日的播放器及后台直出修复，随包附带剧情更新监听脚本 0.9.13。

- 普通 p/l 定时对白保留原截止时间；若译文打字较长或延迟出现，至少等末字显示并留出正常阅读停顿再翻页。剧情指定的时间／特效等待、影片、隐藏文字及行内续写不强制延长。
- 语音先结束不再空等超时，暂停时备用计时也暂停。切换自动模式不再等同于点下一句；重访同句、选择确认动画、连续影片和语音指示的旧回调不能影响后续页面。
- 后台直出在原渲染流程里检查普通对白连续完整可见至少 12 帧（60 fps 下 0.2 秒），无跳转的整篇另按源顺序对账。分支及预览按实际经过的对白检查。失败时报告 DIALOGUE_INCOMPLETE，不新增整片解码步骤。

### 2026-12-11（已并入 r24）

- 自动播放时，同一句语音正常结束和备用超时不再各翻一次页；切句、跳转或重新进入同一句后，上一轮留下的回调不能替新对白翻页。
- 若打字未完就切句，后台直出会终止该次导出并报告发生时间、轨道和已显示的文字。原先的单帧检查在 r24 中已升级为连续 12 帧检查。

## 监听脚本 0.9.13 — 2026-12-03（独立在线更新）

- 移除灯织 P 卡的一次性标题核验菜单、旧书签面板与专用补名路径。既有资料不删除；灯织和其他卡仍由同一条通用队列补名。
- 在「维护与帮助 → 在线安装／更新监听脚本」更新后刷新页游即可。不需要重新下载工坊完整包。

## 20261123-r23 — 2026-11-23（本地完整分享包）

- 监听脚本 0.9.12：手动检查能等待页游清单就绪；需要登录的卡图在进入 HOME 后继续处理，真实下载失败及服务端限流仍保留退避。
- 新版工坊按卡图路径保留历史，避免旧卡在不完整扫描后反复弹窗。首次建立基线静默，清单发现与文件校验分别提醒；剧情资源库可展开最近一次新增路径的完整名单。
- 分享包独有「05 线上反馈箱」：用户可手动开启限时查漏，复现直出、提取文本包或工坊翻译编辑错误，先预览本地报告或准备截图，再自行向公开 GitHub Issues 提交。不内置上传凭据，不自动发报；没有诊断码时仍可截图反馈。
- 包内附监听脚本 0.9.12、本地运行环境和两份教程 PDF；沿用此前分发范围，不附 FFmpeg／FFprobe。本地封包不代表已发布 GitHub Release。
- 打包时逐一验证通用 PNG 可解码，纳入实际对话框 `0022`。两张原文件为 HTML 错误页的回看日志装饰框（`016`、`0022`）在包内使用默认框；详见 `PORTABLE-ASSET-FALLBACKS.txt`。不改本机缓存或成片的对话框。

## 20261119-r22 — 2026-11-19（完整分享包）

- 后台直出为每轮服务单独记录退出证据。任务中断时保留最后上报的阶段，并区分服务退出、单篇工作进程退出和暂时读不到进度；没有证据时明确写「原因未知」。短时写不进进度或单篇日志时提示写盘问题，不因此终止另一篇。
- 预检分别统计本地复用、共享 BGM 和本次下载；音频解码不再显示成下载。下载仍有数据流入时不按空闲超时处理，重试用尽后只暂停受影响的剧情。可重试，或给该任务导入通过校验的同名 AAC/M4A；不会用静音替代原曲或改变混音。
- 包含 0.9.11 页游监听脚本、通用素材、字体、Python、Node.js、Playwright 和两份教程。沿用此前分发边界，FFmpeg／FFprobe 自行配置。

## 20261030-r21 — 2026-10-30（本地完整包）

- 汇入以下本地修复，内置监听脚本 0.9.10 及对应更新元数据、Python／Node.js／Playwright、通用播放器资源、字体与两份教程 PDF。FFmpeg／FFprobe 仍需自行配置；本次本地封包，不代表已上传 GitHub。
- 直出增加逐任务资源检查进度与缺失原因展示，可在任务中导入本地 JPG／MP4；重试保留该任务的本地资源，不自动启动，不改写运行中任务或原始译文。

- 修复对白首字空等约 100ms、气泡音先于文字的体感错位：每段首字立即显示，后续字速不变；普通对白在姓名、对话框和首字准备后才启动声音。制作人气泡音随实际打字开始，延迟中暂停／跳转不会误响；保留剧情显式文字等待、仅语音与连续配音，不统一移动音轨。
- 用圆香 `302102601 (2)` 原成片的角色语音和制作人气泡音核验：音频并未整体提前，原先框内正文空白约 5 帧。修复后 25.9 秒真实直出节选中，框与首字同帧出现，音频处理起点相对触发仍为约 +6ms；完整解码与 69 项相关回归通过。原视频未覆盖。
- 修复卡图收尾闪回：当卡图已被不透明全屏矩形遮住时，关闭卡图会立即清理 Sprite 与未完成的淡入动画；普通可见淡出保持原时长，共享纹理不销毁。
- 直出识别全屏黑矩形的纯收尾序列，保留最后一句，待打字与语音结束后继续运行 2 秒再结束；中途转场、后续对白／动作／声音和前两个选择支不套用这一额外停留。
- 用圆香 `302102601` 的实际本地卡图、最后对白与原始收尾序列做隔离逐帧对比：旧行为可复现闪回，修复后收尾无回亮，正常直出的末句停留为 2 秒。相关回归 37 项通过；原 JSON、CSV 与已有 MP4 不变，已有视频需要重新导出。

## 20261021-r20 — 2026-10-21（本地完整包）

- 后台直出在显示层统一指定标点：`—— → ──`、`“” → 『』`、`~ → ～`、半角空格变全角空格，覆盖正文、选项和发言人标签。保留换行和连续字符长度，不修改原 CSV、JSON、入队快照或普通编辑预览；已生成视频需重新导出。
- 卡图区域增加页游官方 JPG／MP4 获取入口，资源站镜像明确移入备用区域，不自动回退。区分清单已列出、等待下载、重试和本地可用，完成后自动刷新；官方获取仍要求已登录 HOME、监听脚本启用和官方资源实际可访问，不承诺未开放资源可下载。
- 修正资源来源误标、手动导入后状态未同步、重复请求重置退避等问题。等待官方资源时仍可载入本地 MP4，迟到的官方响应不会覆盖手动导入的有效文件。分享包清除本机资源就绪与来源标记、待下载队列和监听诊断记录。
- 汇入手动入队、编辑器“加入直出队列”、全体／单项暂停与继续、批量任务分批提交和失败记录整理；普通导入与编辑不自动入队。保留 CSV 自动保存，统一编辑区按钮字体与布局，并修复编辑播放器提交直出的本地请求校验。
- 完整包继续内置 Python、Node.js、Playwright、监听脚本 0.9.10、通用播放器资源、字体及教程 PDF。FFmpeg／FFprobe 仍由使用者配置；专属剧情素材按需获取。本次只生成本地包，未同步上传 GitHub。

## 20261020-r19 — 2026-10-20

- 监听脚本 0.9.10 配置固定的 GitHub 在线版本检查／下载地址，并提供轻量 `.meta.js`；工坊保留在线最新版与包内安装两种入口。旧用户需先更新一次脚本，之后由脚本管理器按其设置检查更新。脚本可独立发布，但涉及新后端的功能仍需配套升级工坊；本次建议一起升级到 r19。
- 发布构建只允许复制清理后的监听基线，不再复制本机资源抓取诊断记录。脚本源码、版本元数据与完整包同时验收发布。

- 分享版切换为内置、校验官方 SHA-256 的 CPython 3.13.16 x64 嵌入式运行时，与源码版共用本地并发服务，不再依赖 PowerShell 串行 HTTP 循环。保留 127.0.0.1 本机绑定，24 个 HTTP 槽位／4 个慢请求槽位／6 路服务端远程读取，重负载时明确返回繁忙而非无限排队。未修改直出编码或画质。
- 同目录重复启动用轻量健康接口识别；其他目录、旧服务或其他软件占用端口时不杀进程、不自动改端口。保存采用独立临时文件和写锁；发言人读改写串行保护；远程名称补全结束时保留期间新到的官方资料，拒绝不完整上传。
- 新增隔离的慢请求、并发写入、启动身份、端口冲突与断连测试；便携包验收使用包内 Python，并在隐藏系统 Python/Node 的 PATH 下核验，保留完整运行资源清单、Node/Playwright 和 FFmpeg 用户自备边界。

- 监听脚本 0.9.9：将官方卡片名称／单话标题读取接入正常扫描。候选来自新卡图路径、明确卡 ID 的下载队列及最多 24 张近期公开卡片资料；首次扫描不遍历历史卡片详情。仅在已登录 HOME 页，通过页游原生 GET 队列查询 P／S 卡；每分钟最多开始一张，队列最多 80 张，完整结果缓存 6 小时。剧情与卡片只按官方响应中的明确 ID 关联，不以角色号或卡片序号代替映射。活动／主线尚未实网验证的接口不进入自动查询。
- 官方标题写入采用精简、串行的本地提交；收到有效成功回执才提示“官方标题已同步”。工坊暂时断开时保留待写入结果，刷新页游后也能补交；标题部分缺失、查询超时、原生请求失败均保留待补状态并退避，不叠加未结束请求。失败响应和会话数据不落盘。
- “卡图已可用”只确认真实文件下载校验；标题还没写入时明确注明待补。名称补齐不代替卡图校验，不提前点亮“已实装”，不新增更新日志日期。保留资源站回退，已取得的官方标题不会被当前脚本的旧快照／资源站标题覆盖。
- 实网自动链路：用户更新 0.9.9 并刷新 HOME 后，灯织 `1050020010` 的 6 话在北京时间 18:20:16、巡 S 卡 `2030030160` 的 2 话在 18:21:19 自动写入工坊。监听状态、卡片分组与单话缓存均核对到 `official-game-api` 来源，本轮无需打开卡剧情或再点手动核验。活动／主线接口、未持卡情形和未来开放时刻仍未验证，不据此作全覆盖保证。

- 监听脚本 0.9.8 增加灯织 `1050020010` 的手动单卡官方标题核验面板，仅在已登录首页点击后发出一次原生 GET。超时不叠加请求，只保存卡片／标题白名单，不写入资源库，不在扫描中自动查询。此入口用于实网验证，不能据此声称官方标题自动补全已完成。

- 修复 UR S 卡（`205…`）未被资源关联候选识别的问题。同角色同时出现 SSR／UR 资源时保留歧义，不再因漏掉 UR 而错绑 SSR；依据精确剧情 ID 的主数据确定最终卡片身份。
- 监听脚本 0.9.7 同时接受 S 卡的 `eventName` 和 P 卡／旧接口的 `eventTitle` 小标题字段。
- 本地服务发现新剧情／新卡资源时立即尝试补名，不再等待上批检查的十分钟冷却；保持请求不重叠、原日志日期不变。来源尚未返回的名称仍不能凭刷新生成。

## 本地待发布 — 2026-10-19

- 监听脚本 0.9.6：补齐原生 `createImagePath/createMoviePath` 所需的卡片 hash 前缀；此前只拼卡 ID 和资源版本号，漏掉了地址转换之前的文件名前缀。待下载任务经页游原生 GET 队列读取全局 `hashResources`，仅使用卡 ID/hash，不查询持卡详情、不接管会话回调。按版本缓存、有界低频重查、原生请求未完成时不叠加；标题／登录页不发起查询。
- 已知路径首次取得真实文件后提醒“卡图已可用”；保持下载校验和已知开放时间门槛，不因清单或镜像可见直接转绿。资源补全仍只更新原日志，未读数与首次发现日期不另起一条。
- 区分 hash 缺失、索引未就绪、HTTP 200 HTML、下载超时与本地导入失败；诊断仅记录错误码、响应类别和 hash 前缀是否存在，不保存实际 hash、CDN 地址或凭据。
- 工坊明确区分“资源站镜像”与“本地卡图／MP4”；缓存状态变化也触发目录重绘，避免原链接或提示滞留。名称已有单独刷新链路，保持卡名／小标题异步补齐。
- 回归覆盖：hash 前缀先于加密、独立版本参数、同路径稍后可用的提醒去重、缺 hash 不请求错误地址、原生请求超时不叠加、资源版本变化、HTML 拒绝。真实页游端仍须更新脚本后核验，不以隔离测试代替实网成功。

## 本地待发布 — 2026-10-12

- 监听脚本 0.9.5：修复资源清单预埋路径被直接标成“已实装”。清单只说明路径存在，绿标须有服务端实际文件校验；HTML 假资源、失败记录、旧版 `available/synced` 标志均不能独自触发绿标。旧状态静默迁移，不改变剧情发现日期或未读标志。
- 已知开放时间使用独立 `metadata/card-release-schedule.json` 约束；加入用户确认的凛世 `2040120200`：北京时间 2026-10-18 23:00 前不标已实装，即使卡图提前可下载。到点也不自动转绿，仍须有效卡图。未知正式时间不会被编造；资源可用判断并非抽卡／获取渠道开放的独立证明。保留现有三个标签，不新增“尚未采集”。
- 监听脚本 0.9.4：已精确匹配卡 ID 的近期静态卡图，无须等资源清单列出路径即可通过页游原生地址转换器尝试官方下载；不猜卡 ID，不调用持卡／会话接口，不要求打开卡剧情。下载成功才记为已缓存。
- 固定北京时间每天 23:00 唤醒复查；23:00～23:05 对队列中的待下载静态图以约 10 秒间隔重试，越过实装前的普通失败退避，即使资源表版本未变也生效。该窗口暂停启动大型 MP4 下载，仍尊重 CDN 的 429／Retry-After；平时恢复低频退避，队列保持单路、每批最多两项。
- 修复“先捕获资源表便撤除启动探针，遗漏随后加载的地址转换器”；两者都捕获后立即撤除，转换器迟迟不出现时也在有限时间内撤除，避免长期挂钩游戏函数。
- 增加最近 200 次官方卡图抓取记录（时间、卡 ID、阶段、HTTP 状态、大小、重试时间），可从脚本菜单查看；不记录完整 CDN 地址或登录凭据。Python 与 PowerShell 便携服务同步支持。已隔离验证实装前 404→同版本资源表下直取成功；实际开放时刻仍需真实 CDN 验证。

## 本地待发布 — 2026-10-10

- 监听脚本 0.9.3：每分钟检查官方资源清单版本，版本未变化时不遍历完整资源表，每 10 分钟完整同步。卡图请求队列独立串行处理，不再每 2.5 秒刷新全表或叠加未完成请求；下载超时中止，失败后按 1～10 分钟退避，手动重新请求可提前重试。
- 新静态／动态卡图清单项弹出提醒；真实下载完成另行提示并去重，首次安装建立静默基线。近期已匹配卡片也会自动尝试缓存静态图，不要求持有或打开原卡；动态 MP4 仍按需下载。不调用页游认证接口，CDN 未开放或标签被冻结时不能保证立即取得文件。
- 修复已知卡 ID 在无标题扫描中被忽略、已缓存状态被旧元数据覆盖的问题；卡图按钮优先打开本地文件。Python 本地服务与 PowerShell 便携服务均适配，资源补齐仍只更新原日志条目，不另建日期。

## 20261009-r18 — 2026-10-09

- 同版本界面修订：固定四个板块的面板底色及页面装饰背景，避免目录／设置展开后按高度拉伸渐变、导致整体变色；目录悬停只高亮当前标题行，不再给整棵子树叠色。固定滚动条占位，避免展开前后布局横移。不改播放器画面或直出流程。
- 将“打开页游并检查”和“补全全库名称”移到剧情资源库顶部，扫描／补全反馈同步移入；维护与帮助保留监听脚本安装及教程。只调整入口，不改请求、匹配或直出逻辑。
- 同步更新快速说明书及分享指引，重新发布完整便携包；保留 r17 的双线直出和通用资源打包范围。

## 20261009-r17 — 2026-10-09

- 发布完整便携包，同步重写快速说明书的操作页并更新独立直出教程。保留历史维护日志；内置通用资源、字体、Node.js 与 Playwright，FFmpeg／FFprobe 仍由使用者配置。

- 工坊整理为“剧情资源库 / 翻译工作台 / 后台直出 / 维护与帮助”四个入口，资源库分为更新日志与完整目录。页面切换保留剧情、CSV、目录展开与直出任务节点；默认进入翻译工作台，记住上次入口。批量 CSV 复用同一导入通道，不自动开始直出；运行 / 暂停任务置顶，完成记录仍不堆积。低频内存设置、规则与资源修复折叠显示，缺失发言人自动展开，统一同级标题和间距。仅调整操作界面，不修改渲染、混音、资源拦截及分类规则。
- 后台直出默认使用自动成片检查：正常时快速核对轨道规格、帧数、逐帧时间戳、视频包文件范围和音视频时长；仅生成／合成／封装期间触发内存暂停时，本篇升级为完整解码。复用现有采样与暂停回调，不新增轮询或逐帧扫描；CPU 高负载、共享通道等待、预检暂停不会升级。保留仅快速／始终完整选项，完整解码低负载 2 线程、高速最多 4 个。升级原因在进度中显示并写入报告，不改写成片；均不能替代人工演出／音画同步验收。
- 修复一篇在 FFmpeg 封装／检查时长期占用共享大块分配锁、使另一篇“处理音频”实际一直等待的问题。FFmpeg 仍独立参与内存预算、暂停／继续及取消控制；大块音频分配和缓存互斥保留。工坊和进度页明确显示共享通道等待原因与时间，并记录阶段耗时／等待统计。
- 本地后台直出加入单线／双线选择，最多两篇同时生成，单篇仍由一个 worker 完整处理。任务进度、暂停／继续、取消和内存设置确认独立；暂停时保留队列顺序。增加父批次／子槽位锁、共享缓存互斥与大块分配错峰，避免并行写入和内存预算竞争；不改变 1080p60、剧情时序及混音规格，不自动弹出进度小窗。
- 高速直出增加有界两帧编码流水线和最多 8 帧的浏览器批处理；100 ms 正常工作预算后交还安全检查，遇到系统压力退回逐帧处理。逐帧验证编码确认和时间戳，不丢帧、不改演出速度；低负载模式保持原路径。
- 增加跨任务共享的已解码音频／动态视频帧磁盘缓存（最多 2 GiB，按最近使用回收）。仅在源资源校验通过后按完整 SHA-256 与解码器版本匹配，校验所有派生文件，失效时重新解码；资源缺失仍拦截，任务使用独立副本，取消不会删除共享素材。
- 后台直出新增可选“高速模式”：正常负载下取消生成帧率上限与固定等待（包括零毫秒定时器），每帧仍等待编码确认；保持成片 1080p60、全部帧与演出时序，CPU/内存/磁盘保护规则不变。默认保留低负载模式，速度按开始时的批次选择保存；兼容已运行队列服务的旧 60 FPS 参数，不要求重启服务。
- Windows 内存检查改为复用单个隐藏采样进程，保持原有 3 秒检查频率，计入采样进程自身内存；不再每次检查重复启动 PowerShell。退出、取消和采样异常均清理专属采样进程。
- 开始直出不再自动弹出进度小窗、关闭工坊或跳转精简占位页；直接在工坊任务列表显示进度，由用户按需手动最小化。

- Decode background-export audio in a dedicated 48 kHz Web Audio context,
  independent of the playback device's sample rate. Keep Chromium's AAC
  decoding behavior and the existing stereo PCM/mixing timeline; no system
  sound setting or ordinary playback context is changed.
- Validate decoded rate/duration and version PCM cache metadata so untagged or
  incompatible cached PCM is regenerated, not reinterpreted at the wrong speed.
  Report shared decoder initialization failures once rather than once per file.
- Add unit tests plus a real-browser rate/pitch/timing regression: 44.1/48/96 kHz
  playback contexts, mono/stereo sources from 8 to 96 kHz, and the 67 audio files
  from the reported 302002201 failure.

## 20261007-r16 — 2026-10-07

- Harden the game-update listener as userscript 0.9.2. It no longer calls the
  page game's authenticated card APIs during startup, no longer replaces
  `Array.prototype.push`, and never wraps session-request resolvers. Restore
  the temporary asset-loader probe as soon as the resource map is found. Serve
  `.user.js` as UTF-8 JavaScript and explain the Tampermonkey/Violentmonkey and
  Chrome "Allow user scripts" requirements when a browser only shows source.
- Correlate newly observed story groups with exact page-game card IDs and use
  that identity for public metadata/title completion instead of relying on the
  old card-sequence guess. Refresh the bundled card, story-title and library
  metadata, including the latest Sakuya Support card and its episode titles.
- Add per-card resource controls to the update library: show static/dynamic
  resource state, open the matched originals, and load a user-selected Produce
  MP4 into the local cache. Small correlated stills may be cached automatically;
  dynamic movies remain explicit user actions.
- Support stories containing exactly one selectable option in background
  export. Wait three seconds, choose it once, omit the branch-return transition,
  and finish normally. Keep the existing middle-left-right flow for three
  choices. Optional log-only frames no longer block a story that never opens
  the log; visible dialogue-frame requirements remain enforced.
- Ship the complete portable runtime, listener, refreshed metadata, guides,
  Node.js and Playwright. Fonts, common UI, portraits and startup effects remain
  bundled; FFmpeg/FFprobe and story-specific game assets remain user-supplied.
- Bring the Windows PowerShell portable server's title completion, exact-ID
  correlation and official-resource request/import endpoints into the sharing
  build. Strip developer-machine cached-resource flags from its baseline.

## 20260929-r15 — 2026-09-29

- Restore the complete game-update workflow in the public portable build: bundle
  `ShinyScenarioUpdateMonitor.user.js`, retain the Install/Update Listener and
  Open Game controls, and start recipients in live-listener mode instead of the
  old snapshot-only mode. Personal listener status, unread markers, resource
  requests, credentials and story-specific game assets remain excluded.
- Document the Tampermonkey installation and first-baseline workflow for shared
  copies. Clarify that official-session checks require the recipient's own game
  tab and local workshop server to run together.
- Include the latest local resource preflight fix and refreshed scenario/card/
  speaker metadata available at release time.

## 20260919-r14 — 2026-09-19

- Add a Bilibili illustrated FFmpeg installation link to the background-export
  panel, with a reminder that both FFmpeg and FFprobe must be discoverable by
  the workshop.
- Add a standalone four-page Chinese PDF for FFmpeg/FFprobe setup, queueing,
  progress, output locations, memory pause and troubleshooting. Bundle it with
  the portable ZIP and publish it as a separate release asset.

## 20260919-r13 — 2026-09-19

- Refine the workshop's desktop and narrow-screen visual hierarchy: clearer
  player/editor and background-export sections, aligned subsection headings,
  consistent controls, visible keyboard focus, and reduced-motion support.
  The resource-library collapse shortcut appears only while that catalogue is
  on screen, instead of covering unrelated controls.
- Refresh the illustrated Chinese quick guide with the new background-export
  layout, manual memory pause, and portable release prerequisites.
- The portable build now carries the complete fixed startup asset manifest,
  including the workshop font and both `016` dialogue/log frames, plus bundled
  Node.js and Playwright for background export. FFmpeg/FFprobe remain a
  separately installed prerequisite for this public release; story-specific
  copyrighted assets remain downloaded on demand. Existing r12 packages are
  never overwritten by the builder.

### Changes completed 2026-09-18

- Keep the current offline-export job paused on a memory safety budget instead
  of failing it and advancing the serial queue. The progress popup shows the
  reason, offers manual “继续任务”, and flashes its Windows taskbar button without
  taking focus. Resume rechecks memory; an unsafe recheck remains paused. An
  interrupted FFmpeg command restarts from its inputs after a safe resume;
  missing resources and disk errors still fail normally. Cancel and service
  restart do not silently continue a paused job.
- Bulk importing associated translated CSVs now fetches each matching Japanese
  scenario JSON, merges the CSV into a Chinese snapshot, and stages successful
  stories in the offline-export queue with their checkboxes selected. Importing
  does not start rendering and no separate “提取关联剧情” step is required. Per-story
  fetch/merge failures are reported without staging an untranslated substitute.
  Missing speaker-name mappings are warnings only; required assets are acquired
  and checked by export preflight, which blocks an unavailable story before
  rendering. The unfinished queue limit is 50.

### Changes completed 2026-09-17

- The output-directory button now attempts to restore and foreground the
  exact Explorer window for the validated save path, in both Python and
  PowerShell hosts. The lightweight progress popup also has this button;
  if Windows declines the foreground request, the UI says so explicitly.
- After Start, move the export status to a lightweight popup that does not
  load the player; close the workshop tab where allowed, or park it without
  polling where browsers forbid scripted tab closure. The popup shows this
  batch's jobs, can return to the workshop, and can update the running/queued
  jobs' memory limits and system-free reserve without restarting the export.
- Add per-start offline-export memory controls: owned-process private-memory
  ceiling and system-free-memory reserve. Defaults remain machine-derived
  (3072/1609 MiB on the current 16 GiB host). Settings are validated,
  snapshotted for each selected job, persisted through queue restarts, and
  passed only to that job's worker; old services cannot silently ignore them.
  Raising the process ceiling alone does not bypass the system reserve, CPU
  throttling or disk guard. The UI warns before lowering the reserve and can
  restore defaults. No speed claim is made without a new benchmark.
- Hide the choice-jump button as soon as a branch is selected; restore it only
  when the choice node reappears. Conservatively speed up the low-CPU,
  memory-caution export tier while retaining pause and memory/disk guards.
  A 554-frame Edge sample improved from 56.0 to 45.2 seconds of visual render;
  event timeline, mastered PCM and final MP4 hashes matched. Concurrent local
  Edge 1080p60 playback showed zero dropped frames.
- Show a story-node progress bar during offline visual rendering, with actual
  encoded seconds/frames alongside it. Revisited choice nodes do not reduce
  progress. Audio mixing/transfer have their own progress; other phases show
  activity without a misleading whole-job percentage. Prefer headless Edge,
  falling back to Chrome. A local 554-frame Edge render and MP4 probe passed.
- Simplify workshop offline export: remove the old recorder UI, settings, iframe
  and handlers; remove preview selection and historical job cards. Unified 14px
  help/status typography, bounded pending list and responsive layout.
- Stage immutable pending snapshots without launching workers. Explicit selection
  and Start enqueue only chosen jobs; unselected snapshots persist across refresh
  and service restart. Add a fixed, validated Open Save Directory endpoint for
  `exports/offline-videos/`. Legacy services cannot auto-start from the new UI.
- 1,116 Node / 30 Python checks pass. Browser checks cover staging, selection,
  unchanged unselected items, both hosts, no history, typography, mobile layout
  and completed download. First selected fixture hit the unchanged memory budget;
  the next completed successfully. No renderer/encoder settings were changed.
- Group new workshop video exports by resource-library card/chapter names and
  episode titles under `exports/offline-videos/`. Preserve Japanese/preview
  suffixes, use exclusive collision numbering, keep IDs when titles are missing,
  and retain the completed file if metadata/naming fails. No network name lookup.
  Sources/reports remain in per-job folders; existing videos are not moved.
- Adapt Open Directory and completed queue labels to the persisted named output.
  Both Python and PowerShell hosts validate the matching completed job, reject
  path escapes/links, and remain compatible with legacy output directories.
  Naming/queue/host regression: 1,112 Node and 29 Python checks pass.
- Actual 554-frame Chinese queue export verifies named output publication,
  unchanged input snapshot, Chinese production font, 1080p60, MP4 range requests,
  rendered queue labels and Windows shell opening. Evidence is retained in
  `exports/offline-proof/naming-20260917/`; no release/package was created.
- Fixed offline Chinese typography: pass the job language to the worker and use
  the production language/font selector for dialogue, speaker names and choices.
  Previously the worker always selected Japanese, causing mixed fallback glyphs
  in Chinese videos. CLI `.zh-cn.json` inputs now select Chinese automatically;
  `SSV_PROOF_LANGUAGE` provides an explicit override. Existing MP4s are unchanged.
- Fixed Open Directory: the detached queue now returns a validated target to
  the interactive Python/PowerShell host, which invokes the Windows shell.
  Removed hidden Explorer launches and swallowed errors. Verified a visible
  Explorer window; failures are now returned to the workshop.
- 1,106 Node and 27 Python checks pass. A new 554-frame Chinese fixture uses
  the same FZ FW QingYin font as ordinary playback; source and timing remain intact.

- Added an experimental workshop offline-export panel: immutable Japanese or
  translated snapshots, batch JSON submission, one shared serial queue for both
  Python and PowerShell hosts, real phase progress, cancel and final MP4 access.
  The worker continues after the page closes; old OBS/live-recording paths stay frozen.
- Batched preview preroll without skipping any virtual frame or Spine render.
  Chiyoko's 3,304-frame MP4 and mastered PCM are byte-identical to the accepted
  sample; measured rendering time fell from 847.6 to 323.5 seconds.
- Managed jobs remove only validated, reproducible intermediates after workers
  close. Source snapshots, caches, final videos and reports remain. Decode-check
  partial MP4s before publishing; interrupted jobs are not silently restarted.
- 1,104 Node and 25 Python checks pass. Isolated UI integration verifies both
  hosts, current-translation and batch snapshots, queued/running cancellation,
  page-close continuation, refresh recovery, downloads and cleanup. Local only;
  no release/package or cross-machine dependency guarantee yet.

- Split ordinary offline export from diagnostic PNG/hash/snapshot capture and
  artificial-stall testing. The default CLI mode is now `offline`; `all` and
  explicit diagnostics retain the verification evidence. Governor sampling and
  pressure waits are no longer charged again as rendering duty time.
- Close the entire visual Chromium instance before mixing, then master audio in
  a fresh audio-only page. Keep one continuous browser compressor; add bypass
  media in one-second Float32 chunks instead of another full-duration buffer.
  Collapse constant gain-record plateaus without changing interpolation.
- All 1,096 JavaScript checks pass. New ordinary-export output matches the old
  short sample in all 554 decoded video frames, events and mastered PCM bytes.
  Three audio comparisons (9.23 / 53.07 / 245.15 seconds) are byte-identical;
  diagnostic mode also passes its 13-frame repeatability check. No visual-quality
  or story-timing settings were reduced, and the production UI is still disabled.
- Recycled 3.03 GiB of allowlisted duplicate samples, diagnostic PNGs and decoded
  intermediates. Retained source JSON, downloaded resources, reports, representative
  videos and audio/video regression baselines. Cleanup is recoverable from the
  Windows Recycle Bin; it does not immediately free that much disk space.
- Added an exclusive-job lock and cooperative Windows load governor to the
  offline-export prototype: adaptive 18/12/6 generation fps, low priorities,
  system-memory pauses, owned-process memory budgets, disk-space checks and
  preallocation guards. Output remains 1080p60 with unchanged story timing.
- Added aggregated preflight reports for runtime files, fonts, UI/Spine texture
  dependencies, audio/image/movie decoding and encoder support. Rendering uses
  only prepared local resources. Partial PCM and MP4 output are not treated as
  complete results; existing user assets/scenarios are not rewritten.
- All 1,091 JavaScript checks pass. A deliberately missing background/voice/movie
  fixture fails before encoding; the animated-card sample passes all 72 resource
  checks. Load protection has also been exercised under actual memory pressure.
- Completed a controlled concurrent headless Edge 1080p60 playback probe:
  5,881 played frames with zero reported drops while the short export completed.
  Output hashes/timing match the prior sample. This is not a guarantee of
  physical foreground responsiveness or a substitute for cross-machine testing.
- Added a live two-second final-dialogue hold to the isolated offline-export
  prototype. Text and voice finish naturally; character animation and active
  BGM/ambience keep advancing, without entering the terminal fade or End page.
- Applied the hold only to the final output boundary, including the requested
  branch-preview cutoff; intermediate branch returns keep their original timing.
- Added route-aware ending detection and regression checks for early autoWait,
  looping dialogue sounds, duplicate advances and three-branch completion.
  All 1,080 JavaScript checks pass. A fresh 4902005026 sample verifies live
  animation/audio during the hold and repeatable output at different render rates.
- Added optional isolated proof-run directories so new samples need not overwrite
  earlier comparisons. The production direct-export UI remains disabled.

### Changes completed 2026-09-16

- Corrected a shared Spine 3.7-runtime deform-mixing fallthrough (also used for
  3.6 models). Replacement deformation no longer gets added a second time,
  fixing exaggerated eyebrows and eye-corner flicker when lower and upper
  animation tracks switch attachments at different blink times.
- Applied the correction at the shared library level for normal playback,
  edit mode and the offline-export prototype; no character-specific overrides,
  disabled blinking, altered scenario/model data or changed animation timing.
- Restored game-compatible 3.6 attachment-reset deformation and pre-keyframe
  rotation behavior, without changing native 3.7/3.8/4.0 semantics. This also
  avoids extra eyelash/mouth and pose-transition deviations in other models.
- Added regression coverage for all three bundled runtime versions, weighted
  and unweighted meshes, blend modes, keyframe boundaries, partial alpha and
  attachment resets. All 1,070 JavaScript checks pass. Integration comparison
  covers 24 models across 12 characters, 192 pose sequences and 115,200 frames;
  displayed mesh deviation from the verified game runtime stays below 0.0001
  model units (Float32 rounding). The two reported Chiyoko sequences match
  the reference exactly for the sampled eye/brow geometry over 600 frames each.

## 20260907-r12

- Recognized the new 10-digit A.X.E.8. scenario numbering used by unit-wide Produce chapters.
- Classified the 2026-09-07 illumination STARS batch and the 2026-08-28 ALSTROEMERIA batch as full Produce chapters under `育成 -> 星组／花组 -> A.X.E.8.` rather than generic idol stories.
- Added whole-group CSV ZIP export for A.X.E.8.; each seven-story batch is ordered and named `01` through `07`.
- Added stable A.X.E.8. labels to the full resource library and update log, with unit-aware ZIP filenames.
- Refreshed the bundled resource-library/title snapshot through the 2026-09-07 scan.

## 20260831-r11

- Added automatic background prefetch immediately after a scenario JSON is loaded.
- Added hybrid playback: cached files are loaded locally under their original remote resource keys, while only missing files fall back to the network.
- Added one batched cache-status API to both the Python development server and the dependency-free Windows PowerShell portable launcher.
- Added bounded resource download timeouts/retries and a three-second maximum playback wait so one unavailable upstream file cannot hold the player on a black loading screen.
- Kept Spine JSON local only when its atlas and texture companions are also present, preventing partial-cache animation failures.
- Added a sharing/update guide explaining first launch, cache persistence, upgrades and what may be redistributed.
- Restored the legacy `info,<eventType>/<eventId>.json,,` and `译者` CSV footer rows so Workshop exports can be imported by SC-VIEWER and the original page-game translation workflow.
- Kept log portraits bound to the original Japanese speaker name after Chinese speaker-name localisation.
- Added the small circular portraits for all 28 regular idols, four collaboration characters, Hazuki, the president, and the anonymous fallback to the local/portable runtime set.
- Added a remembered Workshop-wide translator signature; single-story, edited and group-ZIP CSV exports now write it into the legacy `译者` footer row.
- Fixed edit/translation binding when the source scenario reuses one track id for an action-only node and its dialogue, or replays the same id later as a flashback. Duplicate ids are now matched to editable text tracks by source text and occurrence order without changing playback tracks.
- Allowed edit mode to open before a card is implemented by omitting only uncached static/animated card media from its preload list. Cached card art still appears, while normal Japanese and translated playback keep the complete resource policy.

## 20260816-r9

- Separated scenario discovery dates from later metadata and resource implementation.
- Card names, story titles, still images, and Produce-card movies now update the original card entry without creating another update-log date or unread marker.
- Migrated the 2026-08-07 Natsuha birthday Support card back to its original update batch while retaining its current implemented status.
- Fixed ShinyColorsDB DataSite story-title extraction by accepting the current `eventName` field as well as the legacy `eventTitle` field.
- Added the missing titles for Mamimi Support card #25: `夏でもひんやり` and `ひんやり超えても夏`.
- Updated the illustrated Chinese quick guide and maintenance log.
- Added an explicit upstream source map identifying the player code derived from
  AsaHikari/ShinyScenarioViewer and the major Workshop additions.

## 20260812-r8

- Updated the illustrated guide to cover the current workshop, editing, resource-library, and update-log workflows.
- Added a version maintenance log to the guide.

## 20260811-r7

- Preserved Auto mode when returning from a choice branch.
- Started the keyed transition earlier to shorten the black-screen interval.
- Reduced UI interaction-sound volume without changing voice, BGM, or scenario SE volume.

Earlier package history remains available in `Quick-Guide-ZH.pdf`.
