# tools 目录台账

> 本文件是维护工具的**状态与副作用唯一台账**，不是操作教程。`tools/` 根目录每个 `.py` / `.mjs` 工具都必须按原文件名登记；子目录里的可执行钩子和归档工具也要登记。实际参数以脚本 `--help` 为准，重复任务的完整流程从本地私有文档 `docs/经验/README.md` 按需进入。

## 怎么使用本台账

1. 日常动作优先双击 `单项工具/<动作>.bat`；这里查它最终调用的脚本、默认副作用和限制。
2. AI 或维护者准备直接运行脚本时，先搜索**完整文件名**并读所在行。
3. 任何 `import_*` / `migrate_*` 都必须先确认状态；涉及 `type:"pack"` 的任务还必须读本地私有文档 `docs/经验/统一图包类导入规范.md`。
4. `--apply`、上传、第三方 API、生产 binding、删除输出等有副作用动作，仍需服从项目授权规则；“现役”不等于已获授权。

状态含义：**现役** = 仍在维护链路中；**⚠ 条件** = 只有具名模式安全；**🔒 已用完** = 历史一次性工具，禁止直接重跑；**库文件** = 只供其它工具导入；**🧪 测试** = 对应回归。

## 本地发布实验与联合验证

- `node tools/probe_book_parts.mjs [--book <书目ID>] [--runs 1..20] [--stress]` 只读本地书目和指定分书。默认 NAI5 社区图包、三轮。在内存组装候选分片，稀疏读取前要求该版完整重组核对通过。核对 v2、还原、排序、分级、搜索、复制和中断，输出大小、变动路径、按内容去重的新增对象及时序。`--stress` 另用合成放大样本测试容量。无写入、不联网。`node tools/test_book_parts_probe.mjs` 只用合成夹具（ci）。试验不改变正式读写协议。

| 文件 | 用途 | 默认副作用 |
| --- | --- | --- |
| `verify_r2_platform_s3.py` | **隔离平台验收**：默认只列计划；显式 `--run --resources <清单> --credentials-source <现有凭据入口> --out-dir <新output子目录>`，固定测试桶、账号和 key 范围，验证真实 S3 条件写与 TLS 连接复用 | run 模式读取选定凭据字段，只访问具名独立测试桶，写少量合成对象并保留精确 key；不加载默认生产入口、不删除、不改生产配置，报告不含凭据；运行前先审资源清单与权限 |
| `verify_r2_platform_http.py` | **隔离平台验收**：默认只列计划；run 模式对资源清单内精确 workers.dev URL 验只读旧 URL、ETag/Range/CORS，以及 Bearer 保护的固定合成 fixture / binding 条件写 | 只访问测试 Worker / 测试桶，token 仅从进程环境读取，不落报告；fresh output、拒绝重定向，不访问生产域；不会自动部署、删除或改路由 |
| `test_verify_r2_platform_s3.py`、`test_verify_r2_platform_http.py` | **测试**：平台验收工具的默认零网络、资源/URL/路径边界与凭据保密安全门 | 仅合成夹具和临时目录；不运行实际平台请求 |
| `test_r2_platform_worker.mjs` | **测试**：测试专用 Worker 的鉴权、固定 case、输入边界与合成 binding 流程 | 仅内存 binding，fetch 禁网；可用 `run_project_checks.py --profile r2_platform_safety` 运行新工具安全回归，绝不自动执行远端验收 |
| `workers/r2-platform-test/worker.js` | **隔离测试专用包装器**：原样委托现役只读兼容 Worker，另以进程注入的测试 secret 保护固定测试 case；只绑定资源清单指定的新测试桶 | 部署/执行须显式选择独立配置；仅固定合成内容，不接受任意 bucket/key/body，不删除；不接生产路由，测试结果不能代替真实 assets 域验收 |
| `r2_cas_experiment/`（`protocol.py`、`publisher.py`、`store.py`、`lab.py`、`reader.mjs`） | **实验**：JSON 内容寻址的离线样机；`python -B -m tools.r2_cas_experiment --output-dir output/<新目录>` 默认用合成输入，`--source site/data` 只读冻结真实本地 JSON。两种输入都只使用 `tools/fixtures/r2_acceptance_registry.json` 合成下架登记，不代替正式登记和媒体检查。比较现行 v1 算法与 v2 的完整逻辑字节、增量写入、无变化和重开后回滚；JS 样机验证跨语言协议和旧 URL 的精确版本解析 | 仅写项目 `output/` 下的新快照、SQLite 假存储与报告；入口阻断 socket、生产配置加载和 R2 客户端构造，不包含远端上传或删除实现；不接现役发布 BAT、前端或 Functions；本地写入计数不等于网络性能、平台并发或兼容层上线验收 |
| `test_r2_cas_experiment.py`、`test_r2_cas_store.py`、`test_r2_cas_reader.mjs` | **测试**：合成输入、持久化和跨进程条件写、故障恢复、清单与正文校验、Python/JS 协议一致性；用 `python -B tools/run_project_checks.py --profile r2_cas` 执行已列明检查 | Python 只写独立 output 夹具；Node 仅用合成字节并启动禁网 Python 子进程；不读私密配置、不联网或操作生产。`--profile r2_cas --list` 只列计划 |
| `verify_r2_cas_integration.py` | **本地验证**：`--source <既有output冻结快照> --out-dir <新的output子目录>` 用现役发布器验证 dual 首发、无变化、单文件增量、历史读取和 CLI 回滚/激活，记录源码/输入哈希与 SQLite 提交计数 | 先核对 `_SNAPSHOT` 全清单与实际文件，复制后再比对，只写项目 output 副本、SQLite 和报告；封禁 socket、生产客户端和配置加载；拒绝联接及覆盖既有输入/报告，不验证真实 R2 平台 |
| `verify_r2_reading_browser.py` | **本地验证**：Playwright CLI 驱动隔离 Chromium，真实 HTML/ESM 配合合成回环数据验证 v1/v2、锁版降级、WebCrypto、取消恢复及坏正文拒绝 | 仅写 output 中的新报告、截图、临时 CLI 配置；独立 profile、死代理、DNS/CSP/路由白名单限网，不接用户 profile/凭据。HTTPS 直连由路由转给回环夹具；不代替真实 Functions、R2 或公网 CORS 验收 |

## 现役 · 主链路

| 文件 | 用途 | 默认副作用 |
| --- | --- | --- |
| `publish_data_r2_v2.py`、`r2_data_protocol.py`、`r2_data_snapshot.py` | **库文件**：现役发布器显式 v2/dual 模式的内容寻址协议、冻结输入、条件创建对象及 CAS 指针；稳定协议单 JSON 上限 32 MiB，根 `manifest.json` 保留；dual 先准备两套再依次激活，两个指针不具事务原子性 | 仅由发布器调用；冻结器只写并清理 output 的新临时快照；v2 复用共享对象、无变化零写；dual 部分激活失败后停止，先核两指针，不自动回滚或删除。独立旧实验协议保留原样用于历史复现 |
| `r2_local_client.py` | **库文件**：现役发布器的显式本地 SQLite 适配器 | 仅当 `publish_data_r2.py --local-store <output子目录>` 时使用，不读 R2 配置、不联网；只写本地对象与指针 |
| `r2_http_pool.py` | **库文件**：`sync_r2.R2Client` 默认有界 HTTPS 连接池；16 连接、60 秒闲置淘汰，完整消费正文才复用，支持 HTTP CONNECT 与 bypass | 传输本身零重试；重试仍由原请求/上传层决定，原始 PUT 零重试。`http_pool_enabled:false` 可用 urllib；不支持的代理方案明确回退 urllib，避免绕过代理 |
| `run_project_checks.py` | **现役**：显式白名单工程自检，`--profile quick\|ci\|windows\|baseline\|r2_cas\|r2_integration\|r2_platform_safety\|artist_styles\|p1\|p2`；双击 `单项工具/工程自检.bat` 或总菜单 17 跑 quick。命令、输入、源码目录、运行时与副作用清单以 `--profile <组> --list` 为唯一执行台账；只证明所选检查，不能代替独立审查 | 默认在新的 `output/project-audit/checks/<run>/` 写 JSON/Markdown 报告及日志；Python 测试可写隔离临时文件，不写真实业务数据。`--list` 不执行、不写。`--output-dir` 只接受仓库内未存在、无联接/符号链接的目录。子进程环境清理不是网络/文件系统沙箱，脚本及依赖变化后仍须复核；发布安全测试只在假存储/合成目录调用发布函数，不继承生产凭据。baseline 只读本地私密数据，已知失败/缺模块保持 FAIL/BLOCKED，报告不进公开 CI |
| `convert.py` | `法典源/*.docx` → `site/data/*.json`；`--archive-sources` 转换成功后归档源文件 | 默认重写法典 JSON / 总索引；处理梦神内嵌图时还写 `originals/`、`site/images/`，并可能创建或删除待复核 TXT；`--archive-sources` 再移动源 DOCX，源文件被锁定时改为复制并写归档清单 |
| `codex_update_match.py` | 新旧法典增量匹配、基线回放与门禁应用；流程见本地私有文档 `docs/经验/Word法典增量更新.md` | 默认不改正式数据，但会创建或覆盖 `output/` 匹配报告；`--apply` 才另写正式数据 |
| `suozhang_r18_merge_match.py` | 所长色色上下册先合并、再全局匹配的专用流程；流程同上。9.25 起源稿分四卷，主流程不再适用，只作为合并、勘误与号段分配的公共库被导入 | 默认不改正式数据，但会创建或覆盖 `output/` 合并快照与匹配报告；`--apply` 才另写正式数据 |
| `import_suozhang_models.py` | **⚠ 条件：仅已审计的 2026.9.13 六份 Word**。N4.5 旧书增量及 N5 新书；源哈希锁定短中文续行修正，上下册先合并，8.31 基线严格回放 | 默认仅写统一 `output/suozhang-20260913-import/` 候选与计划；`--apply` 校验冻结计划并备份后写四本 JSON 和书目，失败恢复原文件；`--verify` 只读复验。不写图片、不联网、不发布；以后版本须重新核对源码中的源哈希与段落修正；其公共校验与 `--apply` / `--verify` 由 `import_suozhang.py` 复用；9.13 之后的版本不要再用它导入 |
| `import_suozhang.py` | **现役：所长四本的版本更新通用入口（2026.9.25 起）**。`survey` 只读调研新版 Word 并写出调研报告与配置草稿；`prepare --config tools/suozhang_versions/<版本>.json` 生成冻结候选与计划；`apply` / `verify` 应用与复验；`selfcheck` 用 11.30 存档重放，改过代码后必跑；`preview` 只读预览，另写 `续行去向.md`（每行疑似续行落到了哪张卡）和 `新增与改动.md` / `changes.json`（全部新增与改动的卡，⚑ 标出以往读错过的形状，供盲区检查）；`compare` 把两份配置在同一份底数据上重建逐条比对（演练时对标准答案、以 `--formal-dir` 指导入前数据；平时对改动前的配置，`contentOnlyIn*` 不看编号、直接列出不同的卡），演练起点配置在 `tools/suozhang_versions/rehearsal/`。每版的源哈希、分卷号段、目录改名、续行段落、被误读成正文的标题段落、提示词的中文翻译段落、标题连着提示词的段落、跨卷重复、删除批准、NEW 修正都在版本配置里，代码不再逐版复制；流程见本地私有文档 `docs/经验/所长法典更新手册.md` | `survey` / `prepare` / `selfcheck` 只写 `output/`；`apply` 校验冻结计划并备份后写四本 JSON 和书目，失败恢复原文件。不写图片、不联网、不发布 |
| `import_docx_codex.py` | 导入结构特殊、带内嵌图片的 Word 法典（解构原典用） | 默认只出报告；`--apply` 才写 |
| `import_excel_images.py` | 从 Excel 内嵌图片导入词条配图（通用） | 默认只预览；`--apply` 才写 |
| `card_images.py` | 卡片小图档：从 `site/images/` 缩略图生成 `site/cards/<书>/<名>.webp`（WebP 质量 75，竖 480 / 横 960，不放大），只做本站 R2 书的词条图（主图和 `images[]` 里的副图）和声明了同版 `coverCardRev` 的独立封面；按缩略图哈希和规格增量生成、多进程，坏图单独报错不拖整批；规格改动须同改 `PREFIX`，前端常量由 `test_card_images.py` 对齐。平时由 `sync_r2.py` 调用，理由见 [卡片小图档](../docs/decisions/卡片小图档.md) | 单独跑 `python tools/card_images.py [--codex ID] [--dry-run]` 只写 `site/cards/`，不联网 |
| `sync_r2.py` | `site/images/` + `originals/` → R2，维护 media 配置；上传前先调用 `card_images.py` 生成卡片小图并一并上传到 `cards/`，小图失败单列 `card sync` 且不影响退出码，全部小图都在 R2 后才给 `media.json` 写 `cardPrefix`（之后保持）；远端清单按本地 key 切成约每 1000 个一段、多段同时列出（进度行 `listed N remote objects (k/M ranges)`），任何一段失败都不上传；读取响应中途断开（`IncompleteRead`）会按既有上限与退避重试当前请求，分页成功前不推进游标；写模式先查原始快照与私有登记，再按实际前缀、推断原图、卡片和画师串核对上传集合及摘要，启动上传池前重查登记。复用与下架记录等长的对象时核对远端长度和 SHA-256，缺摘要、下架命中或与本地不符均停止。缺缓存时复用首字节响应。有下架摘要需排除时，整件长度未知或命中且未给出摘要也停止。其余可读的旧对象缺摘要仍为告警。回写各文件前复核原始字节。本站套图逐张按展示图回填 `images[].width/height`，沿用 `assetCodexId` 和原图序；主副图尺寸随同步清单记下，文件未变就不再重读；连接 30 秒无进展即重试（请求 8 次、上传 6 次，退避封顶 10 秒），上传请求体分块发送，慢网大文件不会被超时误判；重试行写明断连 / 卡住，不再显示成 `[Errno 2]`，上传进度每 25 个一行；WebP 上传显式使用 `image/webp`，不依赖系统 MIME 表；收集词条及分书/总索引独立封面，按 `coverCodexId` 定位并去重，外链封面不入本地上传队列；本地缺少显式媒体引用时，去重并有界并发读取远端首字节，缺失/不可读/空对象返回 1 阻断；远端可读或未声明原图仍可提示 2；**只上传不删除**。⚠ 单独跑只是半步（正式站读指针锁定的 release，新图不显示），日常走 `单项工具/发布数据.bat` | 默认会回写本地法典 JSON / `media.json`、读取并上传 R2、更新同步清单；`--metadata-only` 只写本地元数据；严格本地不写只能用 `--dry-run`，但配置完整时它仍会向 R2 发只读列举及必需媒体首字节探测请求；`--check-only` 虽不上传，仍会回写本地 JSON / `media.json`，不是只读模式；检查模式发现法典或画风串对象待上传均返回 1。卡片图的普通上传失败单列，下架核验失败仍阻断 |
| `lint_data.py` | 更多工具 24 / `单项工具/数据体检.bat`。核对书目与分书、ID 与别名、树与计数、整书门控与新旧分级字段冲突、图片尺寸、下架登记、媒体归属、首屏与收藏、分享、更新、画师与中文搜索分片、v2 本地计划与容量。`--json` 输出报告 | 只读，需 Node.js。24 MiB 和 28 MiB 提醒，单文件上限据 v2 协议。缺缓存和外链另报，不判断内容或云端可用性，不重写索引 |
| `data_backup.py` | 更多工具 25 / `单项工具/数据灾备.bat`。`menu` 提供备份、校验、隔离恢复和媒体重读。`create --out <新目录>` 复制私有 JSON 与登记、生成媒体清单，`--with-media` 另复制原图和展示图 | `verify --backup <备份目录>` 只读，另加 `--check-live-media` 按实际字节复验全库。`restore --backup <备份目录> --out <新目录>` 只恢复到新目录。备份及报告须私有保存，拒绝重用、目录联接及网络路径，不覆盖现役数据 |
| `publish_program.py` | 菜单 5 先用 `--check-index` 只读检查，拒绝已有暂存、冲突和进行中的 Git 操作。`发布.bat` 在构建后核对首屏预算，提醒继续，硬超限停止。通过后列出待推送的本地提交、改动文件和分支，逐层拦截私有配置与本地禁词表。按路径在独立索引暂存并核对 Git 对象，独占索引锁后再验原字节与提交范围 | 默认运行将请求本次 `PUSH` 确认码。确认全部范围后才按字面路径暂存、提交和推送指定提交。回车取消。若提交或推送失败先查状态，工具不清暂存、不撤本地提交 |
| `publish_takedowns.py` | 菜单 4 同步前核对源数据及本地媒体，发布器另查冻结文件。按登记区分整条与单个成员，识别旧套图、逐图原图标记、更新样图和画师压缩索引。路径模式取逻辑书，存放目录取词条。文件大小匹配时再读完整字节核对 SHA-256 | 直接运行只读本地，登记缺失、损坏、命中或核验时变化均停止。真实同步另查最终上传集合。尚未覆盖所有导入器、站外图或重编码变体 |
| `publish_history.py` | 菜单 6 经 `publish_data_r2.py --rollback-menu` 显示双侧 current / previous，选一个格式。历史激活与回滚共用正文、清单、分级、首屏、分片、媒体、私有登记、双侧指针及公网核对。同一次 v2 清单核验可复用已校验的同摘要小对象，逐路径解析。确认后再比对目标媒体的长度、ETag 和 SHA-256 | 正式环境需要当次授权。单格式 `--rollback --preview` 可另加 `--review-out output/<新文件>.json`，只读远端并写本地证据模板。可能产生大量 HEAD。证据核验后以 `--media-evidence` 传回。确认才条件切换一侧，不删除 |
| `publish_data_r2.py` | 把本机 Git-ignored 的 `site/data/**/*.json` 发布为不可变 R2 release，发布前校验索引↔分书↔分享分片自洽，校验后最后更新 `data/current.json`；与当前线上版本字节相同的文件用 R2 服务端复制、不重传，复制后另核对缓存头与类型，不符即改为上传；文件多路同时处理，指针按操作开始时的 ETag 条件写；冲突或结果不明不盲目重试，随机 operationId 防止同目标 ABA；其它 R2 请求与上传沿用同步器的超时和重试，公共 release 核验遇断连或可重试状态码重试 3 次；支持检查、指定版本激活和回滚；**只上传不删除** | 默认只生成计划，不加载凭据；`--data-dir` 可指定冻结输入；发布布局由 `--format v1\|v2\|dual` 或 `data_release_format` 选择，默认 v1。`--local-store <output子目录>` 显式改用本地 SQLite 并跳过远端公共检查；不指定时 `--publish`/`--activate-release`/`--rollback` 写 R2，`--check-current` 读 R2。dual 激活/回滚须明确单格式。正式站 v2 由数据源和分享卡开关显式启用；日常维护配置须用 dual 同步旧客户端的 v1 指针 |
| `build_updates_index.py` | 重建跨书更新索引 `site/data/updates.json`（顶栏动态气泡与「公告/更新/反馈」面板的更新页签读它）。判定规则与前端 `data.js` 的 `updateFilterDefinitions`/`entryMatchesUpdateFilter` 逐条对齐，改一侧必须同步另一侧；每本每批另带 `safeCount`（未解锁 NSFW 可见条数）与最多 4 张样图 `samples`，供法典选择器卷头「最近新增」（与书内样张共用默认抽样：按书内顺序均匀取，整本 NSFW 的样图带 nsfw 标记、只给已解锁访客看，其余书只取公开词条，R18G 不收；某一批要单独指定，在 `codexes.json` 该书 `updateFilters` 对应批次写 `samples: [图片文件名…]`，指定成人档样图同样带 nsfw 标记；同处写 `pickerHidden: true` 则这本书这一批不进「最近新增」）与新增分布 `dirs` / `safeDirs`（没图可看时画目录分布）；另出顶层 `previews`（每本书封面外 3 张书内样图，供 4 本卷「样张条」；`codexes.json` 写 `previews: [图片文件名…]` 可单独指定，外部源书不出）；发布数据链自动跑，也可 `--dry-run` / `--report` 单独看结果 | 只写 `site/data/updates.json`；schema/batches/previews 不变且旧时间有效时保留 generatedAt、原始字节和 mtime，不重写 |
| `build_share_index.py` | 重建分享卡索引 `site/data/share*` 和画师原配方索引（数据/配图变更后；发布数据链自动跑，程序链不碰数据）。校验分书与书目 `entryAliases` 一致并为合并词条保留旧分享键（对象 ID 保留规范目标、别名不计数）；安全本里的门控词条默认不入索引（开关 `TITLE_ONLY_GATED_IN_SAFE_BOOKS`，默认关，开了只入词条名）；整本 NSFW 的书连词条名都不出（开关 `TITLE_ONLY_NSFW_BOOKS`，默认关） | 会改 share 和 style_returns 索引 |
| `style_return_index.py` | 给 `build_share_index.py` 和 `publish_data_r2.py` 共用。两版画师词典的原配方按完整正向词生成摘要，分片只存摘要、词条标识和分区标记，供投稿和审核时核对。比对规则与 `functions/_style-original.js` 同步 | 纯计算，由调用方写 `site/data/style_returns/` |
| `build_tag_zh.py` | **现役（2026-09-18 上线）**：生成灯箱「中文对照」的译名分片 `site/data/tag_zh/`（core + 分书），译名优先级「人工译名 > 社区词库 > AI 译名」，来源表在 Git 忽略的 `tools/data/tag_zh/`；社区词库缺失时从钉死提交的 URL 下载并校验 SHA-256。同一份 `load_lexicon` 供私有翻译服务打包使用。`pending_words` 与补译共用，排除画师、过滤、明确无译名和已拦截项。查表键与前端 `tag-zh-core.js` 共用夹具 `fixtures/tag_zh_keys.json`，改一侧必须同步另一侧。双击入口 `单项工具/生成中文对照.bat`（总控台第 14 项）；发布数据链在分享索引之后自动跑一次 | 重写 `site/data/tag_zh/*.json`（并删除该目录下不再产出的旧分片）；覆盖写 `output/tag-zh/构建报告.md` 与 `待翻译.csv`；词库缺失时写 `tools/data/tag_zh/` 缓存；`--dry-run` 不写 `site/data` |
| `translate_tag_zh.py` | 给中文对照跑 AI 长尾补译，只翻「人工表和词库都没有」的键，断点续跑；现行付费渠道为 Google 官方 Gemini 4H / Hydrogen（`gemini-4-hydrogen`），配置在 Git 忽略的 `tools/data/tag_zh/ai_config.json`，`api_key_credential` 从 Windows 凭据管理器读取密钥，旧 `api_key` 格式仍兼容；双击 `单项工具/设置翻译密钥.bat` 或 `--set-api-key` 打开遮罩输入弹窗，只保存密钥及官方配置，不请求接口。命中敏感词组合的键本地先过滤、不送外部接口；词表在 Git 忽略的 `tools/data/tag_zh/过滤词.json`，脚本不带内置词表，**文件缺失直接退出**。**跑批节奏与译名取舍由维护者安排。**短词明确空值或原样返回才记进负缓存 `tools/data/tag_zh/无译名.csv`（`--retry-empty` 可强制重问）；单条明确拦截立即去重追加到 `tools/data/tag_zh/拦截记录.csv`，后续每轮跳过且不受 `--retry-empty` 影响，网络/配额/服务及普通响应错误不进拦截名单。跑完必须再跑 `build_tag_zh.py` 才会进分片；双击入口 `单项工具/补译中文对照.bat`（总控台第 15 项）先 dry-run、要输 YES 才发请求、跑完自动重建分片 | 实跑**会调用外部 AI 接口并产生费用**；追加写 `tools/data/tag_zh/AI译名.csv`、负缓存 `无译名.csv` 和持久 `拦截记录.csv`，写 `output/tag-zh/` 的日志 / 报告 / 本轮失败清单；`--dry-run` 只统计，不追加拦截记录，密钥不写日志或报告 |
| `tag_translation_rules.py` | 主站与绘集翻译共用的归一、画师排除、缩写、系统提示词、译名校验、明确拒答、二分与漏号补发。翻译服务部署时附带同一文件 | 纯函数，离线，不读密钥或词库 |
| `build_artist_index.py` | **现役（2026-10-02 上线）**：生成灯箱「画师」一栏的样张索引 `site/data/artist_index.json`，并生成画风实验台用的画风串表 `site/data/artist_strings.json`（实验台页面仍在分支 `feature/style-lab`，未上线；同一组画师只记一次，倍率算法与前端 `artist-core.js` 全站对拍一致）。样张索引取 v4.5 / v5 两本画师词典里「整条 tags 只有一个 artist:」的常规词条，按画师名对到样张图，另按书名推出各书默认版本。画师名归一与前端 `artist-core.js` 共用夹具 `fixtures/artist_keys.json`，改一侧必须同步另一侧；发布数据链在中文对照之后自动跑一次，没有单独的双击入口 | 只写 `site/data/artist_index.json`、`site/data/artist_strings.json`（内容不变时字节不变）与 `output/artist-index/构建报告.md`（覆盖率与「还没有单画师样张」名单） |
| `build_codex_heads.mjs` | 给 1 MB 以上的法典切出各分级首批卡片、目录、条数与未来 45 天的今日画师。至少 2,000 条、有完整目录和唯一稳定 ID 的静态大书同时按 ID 切出 16 份公共分片（≥12 MiB 为 32 份），供 v2 跨书收藏按需读取。`发布数据.bat` 自动运行，`--check` 按已有排期在内存复算首屏卡片、分级成员与目录，并逐片核对原文，`--data` 可指定隔离副本 | 重建指定数据目录下的 `heads/`，默认 `site/data/heads/` |
| `build_artist_styles.py`、`artist_style_labels.py` | v5 单画师目录生成与命名覆盖；`--snapshot` 迁入已审核产物，`--config` 从私密本地缓存重建，`--reorder-specimens` 按花枝鱼 → AgIzT → 小猫 → 九七 → 雨燕 → nax.moe → MayRain → wwuumm 重排已有首图与例图（默认计划，加 `--apply` 才写），保留规范姓名与评估样图；参数格式见 `--help`；配置与输入缓存不进入发布目录。schema 3 绑定来源词典指纹，邻居按不可变版本分片 | 默认仅验证/计划；`--apply` 才先写分片、原子替换 `site/data/artist_styles.json`；保留旧分片，不调用模型、不联网、不发布。`--check` 只读检查正式数据与原词典，根文件不存在时兼容旧 release，存在但错配时失败 |
| `codex_note_pack.py` | 无损备注模板去重：把法典 JSON 里大量重复的完整备注和带变量槽的模板备注（画师名 / 种子）归入顶层 `noteTemplates`，`entry.note` 存下标或 `[下标, 变量…]`，稀有/手写备注保持原字符串；`--unpack --apply` 可随时无损还原；发布数据链自动跑 | 默认只打印计划、不改文件；`--apply` 原子回写 `site/data/<id>.json`（不改外部源书，不联网） |
| `check_cache_buster.py` | 守卫：确认 JS/CSS 无 `?v=` 缓存号残留（改 JS/CSS 后必跑） | 只读 |
| `check_motion_tokens.py` | 守卫：CSS 动效时长和曲线都用 `tokens.css` 的统一节奏变量（改动效后跑；`--apply` 按分档自动换成变量） | 默认只读；`--apply` 改写 CSS |
| `check_mobile_css.py` | 守卫：静态扫 CSS 里四类手机端写法（容器下所有 button 撑到 ≥40px、裸 `vh`、手机贴底 fixed 件缺安全区、421–899px 表外断点）；带基线 `tools/fixtures/mobile_css_baseline.json` 只拦新增，修掉存量后 `--update-baseline` 收小；quick / ci 档已含 | 默认只读；`--update-baseline` 改写基线 |
| `verify_mobile_layout.py` | 手机布局巡检：起隔离的共创预览（`--atlas`）和无头 Chrome，触屏模拟下在 360 / 375 / 430 宽与 375×667 量首页（680×900 只量首页和侧栏抽屉）、更多菜单、侧栏、搜索与筛选、紧凑档、灯箱、画师详情、社区绘集、我的投稿（列表与退回复审）、投稿窗口（套图 / 逐张）、读图窗口、收藏页，报横向溢出、过大的小字胶囊、过小点击区（伪元素外扩算在内）、悬浮钮压面板、顶栏右空、搜索可输入宽度、双实色主按钮、卡底过高、标题可用宽度（短标题临时追加长文本量空间后恢复）、首卡过低等；约 1 分钟，报告和截图在 `output/mobile-layout/`；基线 `tools/fixtures/mobile_layout_baseline.json` 只拦新增，`--only` 跑部分页面 | 只读，写测试输出；不碰真实账号与生产 |
| `preview_server.py` | 菜单 8 本地预览 `site/`，普通法典与原图读本机，社区绘集按需匿名读取正式站公开列表、状态、动态、返图和相对路径图片。默认读源码，`--dist` 用合并脚本，`--offline` 关闭绘集和账号联网。分享深链只返回页面外壳，验 OG 卡片请用 wrangler pages dev | 只监听本机。登录后会改动正式账号数据，试投和点赞用菜单 20 |
| `preview_accounts.py` | 菜单 8 的正式账号登录、资料、我的投稿列表、收藏与云端历史。本地无法完成人机验证时可在正式站验证并发码，回本机输入。换绑和注销在正式站进行 | 只允许本预览页面调用指定接口。登录后将同步真实收藏与资料，正式会话只放在进程内存中，关闭预览要重新登录 |
| `test_preview_server.py` | 本地预览的绘集与账号路由、会话隔离、同步冲突、条件请求和离线开关 | 内存请求与模拟响应，不联网 |
| `freeze_bound_2026.py` | 2026 合订本的注册页码与投稿编号。默认只读打印人数和篇数，`--roster` 生成页面用的公开汇总 | `--apply` 把编号写进正式账号库，北京时间 2026-12-31 24:00 前、已写过、截止前的稿没审完时都会拒绝（最后一种可加 `--ignore-pending`），中断后重跑会接着写，每次都要当次授权 |
| `test_freeze_bound_2026.py`、`test_bound_2026_backend.mjs`、`test_bound_2026_entry.mjs` | 合订本名单、接口与入站时机。看界面用 `node tools/community_hub_preview.mjs --bound-demo --site-fonts --port 0`，终端会打印读者、作者（7 篇和 1 篇）、2027 新账号和游客的直达链接，每次点都从头展开 | 内存 SQLite，不联网 |
| `test_ui_language.mjs` | 本地读取源码词表和生成件，断言中文零请求、错包拒收、重试、受保护面板、变量和原文隔离。与 `node admin-ui/check-ui-language.cjs` 的源码检查配套 | 只读 |
| `site_shell.py` / `site-shell.mjs` | 还原源码首页的脚本、样式和语言表路径，去掉线上专用的按需样式映射，供预览、编辑服务、本地版、归档和浏览器检查共用；两份规则由 `test_site_bundle.mjs` 核对一致 | 只读 |
| `history_launcher.py`、`history_snapshot.py`、`history_publish.py` | 总控台「更多工具 → 历史版本」或双击 `单项工具/历史版本.bat`。选择 Pages 部署、Git 提交和可选的固定 R2 release，查阅已冻结的旧站及本地发布包 | 预览和打包使用 `output/history-launcher/`，只在按下分享按钮时通过 Wrangler 发布到独立 Direct Upload Pages 项目 |
| `preview_blocking.py` | **🔒 试用已结束**：PR #31 已合并，独立 worktree 与 `fadian-blocking` 配置已清理；原双击入口依赖该配置，后续预览使用主项目 `preview_server.py` 与 `fadian` 配置 | 历史只读预览入口，配置退役后不再使用 |
| `test_content_blocking.mjs` | CI 检查屏蔽词边界、角色/套图正向、稳定身份兼容、保存/恢复/暂停与存储异常回归 | 只读，使用内存测试存储 |
| `test_card_shots.mjs` | CI 检查一条词条带几张图时该不该并排、每张占多大、翻到第几张、搜索词落在哪张 | 只读，使用合成词条 |
| `test_image_overview.mjs` | CI 检查套图总览的行高：张数少时放大到一屏放完，张数多时停在最小行高 | 只读，不需要词条数据 |
| `test_entry_links.mjs` | CI 检查附属词条的归属、收成一张卡、换面、补权重收尾与角色对位 | 只读，使用合成词条 |
| `test_blocking_manager_motion.mjs` | CI 检查预编译 Vue 屏蔽清单的按需挂载、节点复用、退场隔离、焦点、快速切页/关闭、跨标签更新与动效兜底回归 | 只读，内存 DOM/动画与存储夹具；真实几何仍须浏览器验证 |
| `verify_ui.py` | 浏览器 UI 冒烟/视觉回归（报告在 `output/ui-regression/`）；使用隔离 Chrome/Edge profile，自动接受测试页的离开确认，导航与刷新都等待新文档，每项开始激活测试页，中转站操作核对草稿落盘；控制台输出 UTF-8。`--only <用例名片段>` 可只跑单项，`--out-dir` 支持相对路径；四态汇总，译名用例缺 core.json 为 BLOCKED，跳过不算通过。`--dist` 改测合并脚本。两版都使用当前页面的卡片和状态，避免另行导入原始模块得到第二份状态 | 只读，写测试输出 |
| `verify_history_resume.py` | **本地验证**：完整主站浏览恢复、Back/Forward、收藏上下文、收藏内切全站与返回、套图图序与中转站断点回归，含首书延迟与失败、输入法、深链等待改词、取消收藏和深滚动刷新；`--source baseline\|fixed --out-dir <新output目录>`，基线用 `--baseline <提交或引用>` 固定整份首页与资源，缺文件不借用工作区。`--only-views` 单跑权限变更、收藏条件、动效中断、重复启动，以及由 `history_resume_scenarios.py` 提供的首屏改选与组字、开场书头预排期间的跳过和搜索交接、慢速导航、手机首查取消与改范围、同 ID 跨书详情、刷新与外部短链对照 | 只读本工作区源码或具名 Git 字节，内存双书/套图夹具（选书测试另加一册合成数据）与精确回环白名单；独立 Chromium profile、禁外网，不读真实法典数据，只写新 output 证据并关闭自建进程；不替代真机/生产验收 |
| `verify_performance.py`、`performance_probe.js` | **现役**。菜单 23 或 `单项工具/手机性能回归.bat`。先核对首屏预算，硬超限不启动浏览器或创建基线。用临时无头 Chrome 回放紧凑三列、换书、搜索和收藏。低速 CPU 与 2 Mbps 弱网各测三轮。首次建立本机基线，之后中位数同时变慢至少 25% 且达到各项绝对差值即报 FAIL。换环境、缺样本或少轮次返回 BLOCKED | 只读打包站点和本机数据，使用回环 HTTP 服务、临时浏览器、模拟统计与社区接口。结果在 `output/performance-lab/`，不进 Git。先 `node admin-ui/build-site.mjs`。命令行 `python -B tools/verify_performance.py --case mobile --runs 1 --measure-only` 只试跑，`--create-baseline` 拒绝覆盖，`--reference output/...json` 指定同条件对照 |
| `verify_weak_network.py`、`weak_network_server.mjs`、`weak_network_probe.js` | **现役**。先核对候选版首屏预算。菜单 23 选 2 单轮核对双域 HTTP/2 首开、缓存、中文搜索与恢复，选 3 对照本机 `origin/main`。直接运行 `python -B -X utf8 tools/verify_weak_network.py --before <提交> --runs 3`。依赖本机 Node、Chrome、Python cryptography。[场景和判定](../docs/经验/性能深审.md#弱网首开与搜索专项) | 仅本地静态文件、模拟 v2 清单与 API，复用标准探针和隔离浏览器。临时证书不进磁盘，两个域名仅指向回环。独立报告放在 `output/weak-network/`，不更新历史基线，不部署 |
| `verify_favorites_v2.py` | 收藏夹业务集成回归，覆盖迁移、预置夹与新夹勾选、屏蔽写入和恢复、归属、撤销、故障、同页云端回显、卡片复用、来源条滚轮与触屏滑动、多标签页及性能；关闭动效，含直接模块调用与 DOM 夹具；`--base-url` 指定工作区预览 | 仅接受无凭据的 HTTP localhost / 127.0.0.1；须指向只读 `preview_server.py --offline`，不能连接编辑或生产服务；写隔离 Chrome profile 的测试存储和 `output/favorites-v2-validation/integration/`，`--out-dir` 可指定；不操作用户浏览器数据 |
| `verify_favorites_experience.py` | 收藏夹真实操作链：开启动效，以 CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` / `Input.insertText` 点击、按键和输入，核对实际命中、焦点、快捷键、断点、菜单几何、同步旁的备份入口、首次整理提示、拖卡进夹与撤销、批量按钮位置、键盘直接选夹、逐张整理与慢写入、桌面与手机十个收藏夹直达、跳过、撤销、多选、手机底部面板和换书作废旧请求。结果按 `verify_ui.py` 的四种状态汇总 | 同样只接受无凭据的 HTTP localhost / 127.0.0.1；要求 `preview_server.py` 只读预览已启动，不接管服务生命周期；写独立测试 profile、结果/截图及程序版本哈希到 `output/favorites-experience/`，可用 `--out-dir` 分隔每轮；不使用用户 profile，不替代实体软键盘/读屏器验收 |
| `benchmark_search_v1.mjs` | 搜索当前实现的冷暖交错微基准，每次核对完整排序结果；记录原字节数据摘要、源码与环境。`--baseline-report <报告>` 比较已冻结的成功输出，输入、环境、协议或结果不同为 BLOCKED；可比情况下 median 超过基准 10% 为 FAIL。`--compare-legacy` 仍先核对召回集合，不同或空数据/缺输入为 BLOCKED、退出 2 | 只读本地 JSON；私密输入的输出不可上传公共 CI。冷暖差异是缓存观测，同源码重复测量不证明代码提升/退化；主机调度与负载需另行控制 |
| `verify_frontend_loading_recovery.py` | 隔离 Chrome 验译名、渐进搜索时改词复用请求和历史、慢书及社区故障重试、后台列表恢复；`--source fixed` 用当前源码及内存合成 JSON，`--only-relay` 单验中转站恢复，`before` 只用于本轮冻结夹具复现 | 起停独立回环服务/浏览器 profile，只写指定新输出目录；禁外网，不接用户 profile，不读真实数据/凭据，不进无浏览器 CI |
| `sd_metadata_inspector.py` | 读图片生成参数 + 审计法典 tag 覆盖率；**图片参数解析的唯一公共入口**，格式与审计流程见下方“操作说明去向” | 只读；审计写 CSV |
| `cleanup_output.py` | 按保留策略清理 `output/`（详见文件头；`单项工具/清理输出.bat` 的内核） | 默认 dry-run；`--apply` 才删 |

## 现役 · 辅助

| 文件 | 用途 | 默认副作用 |
| --- | --- | --- |
| `dump_record_objects_r2.py` + `migrate_records_to_d1.mjs` | **⚠ 条件：投稿与反馈搬迁核对工具（正式站已于 2026-12-04 切至 D1）**。dump 用发布数据的 R2 S3 直连只读转储记录对象；`export` 按线上解码规则选权威版本并补「曾公开过」旁证；`rehearse` 导进本机 workerd D1 对账（条数、逐条正文哈希、公开列表与线上逐条比、公开反馈）；`sql` 把同一组导入语句写成 `private/import.sql`；`verify` 拿 wrangler `--json` 读回的正式表与快照逐条对账。wrangler 远程绑定在本机连不上 `*.workers.dev`，故不用 | dump 只做 S3 列表与读取，写 `output/<目录>/private/raw.json`（含联系方式与署名，用完删）；export、rehearse、sql、verify 只在本机，rehearse 用假库 ID 且不开远程绑定，本机库在工作区 `.tmp/wr-temp/d1-records-*`，用完删。工具本身不写生产；正式导入是人跑 `wrangler d1 execute --remote --file`，要当次授权 |
| `seed_admin_preview.mjs` | 给本机新后台预览（工作区 launch 条目 `houtai`）写合成数据：各状态投稿（代码画的 PNG，含一张待复检隐写图和一张受保护图）、八档进度的反馈、四个账号（一个注销中）、已关联和未关联的稿、喜欢、机审心跳与征集话题，最后把存储开关拨到 d1。用法见文件头 | 只写本机 `.wrangler/state`，写死不连远程；预览服务开着或本地库不存在时拒绝，库里已有数据要加 `--reset`。不用任何正式数据 |
| `danbooru_picker/server.py`、`danbooru_picker/catalog.py` | 双击 `单项工具/画师挑选.bat` 或总控台「更多工具」18。按 post 区间扫 D 站常规作品，详情可切近期/高分，支持选中、略过和导出每行一个原始画师标签的 TXT | 绑定本机回环，读 v5 词典标记 AgIzT 已跑。按可见卡片查询公开作品，图片取 D 站 CDN 的缩略图；名单、已选/略过和作品接口缓存保存到 Git 忽略的 `tools/data/danbooru_picker/`。需要更新名单时运行 `画师挑选.bat --refresh-catalog` |
| `edit_server.py` | `法典编辑器.bat` 背后的本地编辑服务器：主站“编辑模式”的写后端，词条/分类/图片编辑及同级目录上移/下移，顺序独立保存，写前自动备份到 `output/edit-backups/`。⚠ 别和配图工具同时开 | 页面操作才写；每次写盘先备份。删除词条前在同一事务保存本书发号高水位和分隔符，删除全部后仍不复用已发出的本书编号，不重新编号历史词条 |
| `imgserver.py` + `pei.html` | `配图工具.bat` 背后的配图编辑器。⚠ 别和法典编辑器同时开 | 页面保存先完整编码，再备份将修改的原图、缩略图、分书和总索引；单文件原子替换，异常补偿旧字节。返回 `backupDir`，备份不自动清理；强杀或补偿失败需按清单恢复，不保证断电时多文件原子提交 |
| `strings_server.py` + `strings_editor.html` | `画师串编辑.bat` 背后的画师串编辑器；已载入文件身份和请求代次约束异步回写 | 保存/上传核对载入版本，冲突拒写并保留草稿；写前备份、异常补偿，图片使用内容摘要文件名防覆盖。旧版页面缺版本会拒绝覆盖已有合集，重开编辑器后再操作 |
| `local_file_transaction.py` | **库文件**：本地配图与画师串工具共用的修改前备份、原子替换和异常补偿；调用者持有写锁 | 在当前工具根目录 `output/local-tool-backups/` 保存精确修改前文件与 SHA-256 清单；成功和失败均保留备份，原先不存在的文件在补偿时移除。拒绝联接/符号链接路径，不提供跨进程或断电原子性 |
| `takedown_pack_entries.py` | **计划器已纳入版本，执行端未上线**：按稳定词条 ID 生成图包下架计划；设计中的应用步骤会同步收口法典、总索引和本地同步清单，不直接操作 R2 | 默认预演也会写 `output/` 计划；跨文件事务、正式资产隔离与失败回滚门闭合前，`--apply` 被代码硬阻断 |
| `retire_r2_assets.py` | **只读预演已纳入版本，执行端未上线**：消费下架报告中的精确对象键，计划退役或删除已不再被发布数据引用的 R2 资源；无通配删除 | 默认计划会对 R2 发带鉴权的只读 HEAD；历史 release / 激活隔离、clean rollback、失败恢复与逐次授权门闭合前，`--apply` 被代码硬阻断 |
| `pack_import_core.py` | 图片型来源导入的公共内核：清洗、哈希、元数据、目录树、并行处理、原图/展示图写入与校验 | 库文件，不单独运行 |
| `nai_default_tags.py` | 主正向复制文本的 NAI 默认尾段清理；与前端 `nai-default-tags.js` 共用边界夹具，重复组、混序和额外重复单项一并剥离；前文权重、负面、角色词及原图参数不变 | 纯函数库，不单独运行 |
| `clean_nai_default_tags.py` | 按当前书目清理主 `tags/rawTags` 与逐图 `rawTag/rawTags` 的完整默认尾段；双击 `单项工具/清理默认标签.bat`（总控台第 16 项）；脚本默认预演，`--verify <manifest>` 做字节逆向和幂等复验 | 默认只写 `output/default-tags-cleanup-<日期>/` 计划；`--apply` 先备份并冻结恢复清单后原子写数据，必要时移走对应解构 DOCX 防重转覆盖；不联网、不上传、不发布 |
| `build_local_edition.py` | `单项工具/打包本地版.bat` 的内核：拒绝链接和目录联接，离线复算面板源码摘要，按白名单在临时目录生成发行包和 ZIP，压缩与面板复核后替换，失败恢复旧目录（见本地私有文档 `docs/decisions/独立本地发行版.md`） | 不改仓库数据；默认写 `output/local-edition/` |
| `local_edition_version.py` | 构建器与本地启动器共用的本地版版本号 | 库文件，不单独运行 |
| `local_launcher.py` | 本地发行版启动器，被 `build_local_edition.py` 打包成 EXE 随发行包分发 | 启动即补建发行根目录及缺失的 `codexes.json` / `media.json`，随后开启可写编辑服务并默认打开浏览器；源码直跑会以仓库根为发行根，仓库内禁止日常直接运行 |
| `backfill_pack_character_prompts.py` | 从原图幂等回填图包的 NAI V4 角色提示词（2026-08-31 两本并册后默认只跑合并册；逐条取原图本来就走 `assetCodexId`） | 默认不改正式数据，但会覆盖写 `output/pack_character_prompts/report.json`；`--apply` 才另写正式 JSON |
| `lint_docs.py` | **文档体检**：索引、死链、引用、台账、易漂数字/端口、预算和孤儿文档；流程见本地私有文档 `docs/经验/文档规整.md` | 读取项目；覆盖写 `output/docs-lint-report.txt` |
| `migrate_suozhang_char_prompts.py` | 把所长两本 `tags` 中的内联角色词拆入 `characterPrompts`；是两条 Word 更新链的固定幂等收尾，详见本地私有文档 `docs/经验/Word法典增量更新.md` | 默认不改正式数据，但会覆盖写 `output/` 报告 JSON/TXT；`--apply` 才先备份并另写正式 JSON |
| `account_secrets.py` | 账号系统的 Pages 密钥：双击 `单项工具/设置账号密钥.bat`。生成正式与预览各一份 `ACCOUNT_SECRET` 存进 Windows 凭据管理器（已有就沿用，⚠ 启用后不能更换），经 stdin 交给 `wrangler pages secret put`；再填预览测试邮箱，存为预览 Secret `ACCOUNT_EMAIL_ALLOWLIST`；`--check` 只看凭据在不在 | 写凭据管理器两项、上传 Pages Secret（正式 / 预览）；密钥与邮箱不打印、不写文件 |
| `turnstile_secret.py` | 登录前人机验证（Turnstile）的服务端密钥：双击 `单项工具/设置人机验证密钥.bat`，粘贴 Cloudflare 后台组件的 Secret Key（输入不回显），经 stdin 上传到正式与预览两个环境的 `TURNSTILE_SECRET`。站点密钥与开关 `ACCOUNT_HUMAN_CHECK` 在 `wrangler.jsonc`。 | 上传 Pages Secret（正式 / 预览）；密钥不打印、不写文件 |
| `mail_test.py` | 发信实测：双击 `单项工具/发信实测.bat`，填几个收件邮箱，分别用 naitag.com 与 quicktagcloud.com 各发一封验证码样式的邮件，看收件箱还是垃圾箱；走 wrangler 登录发信，不需要 API 令牌 | 真实发信（计入 Cloudflare 发信额度）；收件地址不保存 |
| `githooks/commit-msg` + `githooks/check_commit_msg.py` | Git 提交信息闸门；检查标题/正文体量、禁词和 AI 署名。完整规范见本地私有文档 `docs/经验/提交信息规范.md` | 有 Python 时违规则阻止提交；找不到 Python 会警告并跳过，不能代替人工遵守 |

> 本地服务端口以各脚本的 `PORT` / `DEFAULT_PORT` 和工作区 `.claude/launch.json` 为准，不在台账复制第二份数字。配图工具与 NAI 候选审核服务默认可能占用同一端口；启动前确认没有冲突。端口被 Windows 排除时按命中的本地工具 Playbook 排查，不要把 EXIF 字段常量误认成端口。

## 现役 · NAI API 基础兼容工具

完整的多画风批量生成、审核、舍弃重跑、入库和复验套件已迁至仓库外
工作区的 `工具箱/NAI法典批量配图/`（与本仓库平级）；先读其 `AGENTS.md` / `README.md`，再按需读 `使用说明和事项.md`。
项目内只保留同时服务其它维护流程的基础工具。密钥不落盘，发往第三方前必须用户明确授权。

官方密钥可按维护者已授权的保存式流程存入 Windows 凭据管理器：双击 `单项工具/设置官方生图密钥.bat`。设置和生成须使用维护者的同一 Windows 账户，隔离账户不能读取；完整说明见工具箱 README。密钥不写明文文件，第三方服务不会读取官方凭据，逐批请求授权保持不变。

| 文件 | 用途 | 默认副作用 |
| --- | --- | --- |
| `nai_api_test_generate.py` | 小规模试跑与 V4 角色框请求/元数据验证 | 调第三方 API；只写 `output/` 审阅批次 |
| `nai_api_batch_generate.py` | 可恢复批次的计划与候选生成 | `plan` 只写 `output/`；`generate` 调第三方 API 并续写批次 |
| `nai_api_review_server.py` | 1–8 候选人工审核页 | 本地服务；启动时可能初始化或更新批次 `selections.json`，页面操作也会原子写该文件 |
| `nai_api_verify_batch.py` | 独立复验暂存批次，不信任既有 verified 状态 | 只读图片与清单；写复验报告 |
| `nai_api_apply_selections.py` | 把已审核选择导入正式法典 | 默认不改正式数据，但会写批次目录下的 `apply-dry-run.json`；`--apply` 才另写正式 JSON 与图片 |
| `nai_api_verify_applied.py` | 正式导入后的独立复验 | 读取正式数据；写复验报告 |

## ⚠ 条件 · 来源专用图片导入器（图包改动前先读统一图包类导入规范）

| 文件 | 当前用途与边界 | 安全查看 / 实际写入 |
| --- | --- | --- |
| `import_mengshen_pack.py` | 梦神图包历史来源适配器。画风章节已迁出，整片也已并进 `nai45_community_pack`；现行数据不再由它重建 | 默认只出审计；`--apply` 现有两道主动中止，**不得绕过** |
| `import_community_ai_misc.py` | 只维护合并册里 `community_ai_misc-` 前缀那一片；`BOOK_ID` 是数据落点，`CODEX_ID` 是系列身份 | 默认扫描不改正式数据，但会覆盖写 `output/` 审计；`--validate` 只读；⚠ `--sync-manual-classification-overrides` **不需要 `--apply`，会直接写正式 JSON**；裸 `--apply` 只属历史首次导入 |
| `apply_pack_names.py` | 把名单里的名字套用到两本社区图包（`nai5_community_pack` / `nai45_community_pack`）的词条 `title`，编号标题留在 `serialTitle`，三个图包导入器续号和分级纠正只认它；名单行 `newTitle` 为空即退回编号 | 默认预演只写 `output/pack_names_apply/` 报告；`--apply` 先备份两本书再写正式 JSON，写后自检幂等；名单 `oldTitle` 与现存编号对不上或排版无法原样重写时整批拒绝 |
| `import_nai5_artist_dictionary.py` | N5 四份来源对应 `artist_nai5_personal`；具名 PDF 标签纠错只改登记 ID 的 `title/tags`，见本地私有文档 `docs/decisions/NovelAI5画师词典.md` | 默认审计和 `--correct-existing` 预演不改正式数据，但会覆盖写 `output/` 报告；`--validate` 只读；纠错另加 `--apply` 才先备份并写正式 JSON；首次导入 `--apply` 会拒绝覆盖现状 |
| `import_nai5_single_artist_webp.py` | MayRain NAI5 单画师 WebP 来源的受控增量入口：本批同画师多图合卡，复制纯画师词，目录插入雨燕与无冕之间；参数与媒体复用公共内核 | 默认计划只写 `--report-dir` 下冻结清单；`--apply` 校验冻结输入、备份后追加新媒体并替换分书与书目；`--validate` 只读正式数据和资源并写验证报告；失败会恢复旧 JSON、将本次已移动媒体退回暂存，崩溃后用 `--recover` 恢复冻结事务；不联网、不上传、不发布 |
| `import_nai5_community_pack.py` | N5 社区图包；编号所长包走 `--batch-plan/apply/validate`，梦神后续包走 `--dream-plan/apply/validate`，均按原图 hash 保持稳定 ID，见本地私有文档 `docs/decisions/NovelAI5社区精选图包.md` | `--batch-plan` / `--dream-plan` / `--batch-validate` / `--dream-validate` 不改正式数据，但会覆盖写 `output/` 审计或复验报告；`--batch-apply` / `--dream-apply` 会备份并写正式数据；裸 `--apply` 仅属首次导入且拒绝覆盖 |
| `import_mengshen_korean_pack.py` | 韩网图包跨 N5 与 N4.5 两本增量；套图保组并复用 `pack_import_core.py` | 默认计划和 `--validate` 均不改正式数据/资产，但都会覆盖写 `output/` 报告，校验还会写 `validation.json`；`--apply` 会先备份并隔离确认重复源图，再写新增资产、逐个临时替换两本法典与总索引，普通异常时尝试回滚，整体不是崩溃安全的跨文件原子事务 |
| `backfill_pack_image_prompts.py` | 图包类（`type:"pack"`）法典套图的逐图负面 / 角色词：从原图参数读出，与顶层不同的写进 `images[]`，整组核对过的词条标 `perImagePrompts:true`；封面参数与顶层不符、正向与 `rawTag` 不符或原图读不出的整组跳过并报告；顺带把旧套图备注首行（「……取封面。」）换成现行措辞；不碰画风词典等人工整理书。现行两个图包导入器已直接写这些字段，本工具补改版前的数据，可重跑 | 默认只写计划报告 `output/pack-image-prompts/`；`--apply` 先备份再写 `site/data/<书>.json`，写完复跑须零改动 |
| `import_wof_artist_strings.py` | W.O.F 分区写入合并册 `artist_nai45_personal`，系列身份和媒体仍用 `artist_nai45_strings`；只替换 W.O.F 分区 | 默认扫描和 `--update-existing` 预演不改正式数据，但会覆盖写 `output/` 报告；`--validate` 只读；更新另加 `--apply` 才先备份并写正式数据/资产 |

## 🔒 已用完 · 一次性历史导入（禁止直接重跑）

这些是来源专用的一次性工具，**目标数据后来经过合并/迁移/手工维护，直接重跑会复活旧册或覆盖现状**。确需重导先改造流程（见对应 decisions）。

| 文件 | 当年用途 | 为什么不能重跑 |
| --- | --- | --- |
| `import_artist_excel_strings.py` | 多卷画师 Excel → 旧「Nai4.5Full个人单画师收藏」 | 三册已合并为 `artist_nai45_personal`（见本地私有文档 `docs/decisions/合并NovelAI4.5单画师词典.md`），重跑会加回独立旧册 |
| `import_wps_artist_excel_strings.py` | WPS DISPIMG 画师工作簿 → 旧「4.5画师收录」 | 同上 |
| `import_composition_style_excel.py` | 构图风格工作簿 → `composition_style` | 一次性导入已完成，现状手工维护 |
| `attic/migrate_asset_prefix.py` | suozhang_r18 图片前缀统一迁移 | 已用完（见本地私有文档 `docs/decisions/合并版与图片前缀.md`），仅留档 |
| `attic/merge_nai45_artist_books.py` | 画师串词典并入 v4.5 画师词典 | 已用完（见本地私有文档 `docs/decisions/法典重归类.md`），重跑会报「已经合并过」并退出；仅留档 |
| `attic/merge_nai45_community_packs.py` | 两本 4.5 社区图包并成 `nai45_community_pack` | 已用完（同上），重跑自动退出；收藏兼容靠 `ATLAS_FAVORITE_OWNER_MIGRATIONS`，不是 aliases；仅留档 |

## 🧪 测试

- Vue 面板交错操作回归。用 `node tools/community_hub_preview.mjs --admin --nsfw-zone --port 0` 启动本机演示库，Playwright CLI 打开打印出的回环首页，按 `playwright-cli run-code --filename=submissions-ui/composer-session-smoke.pw.js` 的方式依次运行同目录的 `revision-access-smoke.pw.js`、`report-draft-smoke.pw.js`、`account-sync-smoke.pw.js`、`relay-guard-smoke.pw.js` 和 `lifecycle-smoke.pw.js`。可在预览命令追加 `--dist` 复验打包版。另起带 `--feedback` 的演示库运行 `admin-ui/feedback-retry-smoke.pw.js`，核对同记录替换、不同记录隔离和跨页公开状态。这些脚本只在本机演示库使用，投稿和反馈全流程会改动本次内存数据。
- 全站联动在同一类本机演示库运行。`submissions-ui/panel-loading-smoke.pw.js` 挂起面板，核对 Vue 并行、首次样式失败和重开。`visibility-linkage-smoke.pw.js` 验跨页屏蔽、改级、撤回、最近浏览和画师样张。`relay-review-smoke.pw.js` 验跨页改稿、切换、清空、延迟确认与正常重试。`favorites-linkage-smoke.pw.js`、`account-isolation-smoke.pw.js` 验跨页整理、撤销、换号和归属隔离。`composer-continuity-smoke.pw.js` 验前进、关区与批量读取。另在独立的 `--admin --nsfw-zone --feedback` 预览运行 `admin-ui/linkage-smoke.pw.js`，核对审核保存、反馈回执、征集切换和参数复检。脚本都限定回环地址，使用演示账号与合成数据。
- Node · 绘集作品数据：`test_community_work_stats.mjs`（ci）用内存 D1/R2 核对查看、提示词复制、公开列表批量读取、分区、账号及本机凭据、计数限流与缺表降级。`community_hub_preview.mjs --admin --port 0` 在临时库启用作品计数和匿名统计，`playwright-cli run-code --filename=submissions-ui/work-stats-smoke.pw.js` 仅在本机预览投审演示套图，核验公开卡片、作者列表与详情。

- 本机体验社区返图可运行 `node tools/community_hub_preview.mjs --admin --returns-demo --port 0 --open`。`--returns-demo` 增加四篇虚构常规稿和 `/demo/garden.png` 参数图，拖图试询问，点《冬日小镇》看同串与返图。可加 `--dist` 复测打包版，关闭进程即清空演示库。
- `test_community_composer.mjs` 用合成 PNG 字段、JPEG/WebP EXIF 字节和 multipart 检查角色原始序号、模型识别、逐图草稿、两种授权和手动回填。
- 作品间返图的离线检查均在 ci。`test_community_return_matching.mjs` 用合成词验证去画风、78% 边界、同串平级、通知及事件白名单，`test_community_return_composer.mjs` 验草稿选择、拆合、重试和编辑，`test_community_return_sources.mjs` 用真实处理器与内存 D1/R2 验发布、补标、分区、合并与撤回。不读取生产投稿。
- `node tools/test_community_return_samples.mjs` 回放 `fixtures/community_return_samples.json` 的七组人工标注，纳入 ci。公开样本用代号保留词序、下划线、重复关系和命中画风段，不含作品 ID、原词或账号。可传入本机同结构 JSON 对照，勿提交原稿。`shouldAsk` 表示人工期望，`baseline` 只记录当时逐图词数与诊断分。1 组返图目前漏问，6 组模板创作不应触发。通过表示分数可复现且未误问模板。改规则时先核对原文回放，再决定是否更新分数基线。
- `python tools/verify_community_return.py --works` 在临时预览库验证两篇社区作品的投稿、审核、互链、同串、通知及解除关联，可加 `--dist` 验打包版，截图写入 `--out-dir`。同下文投稿浏览器回归，`submissions-ui/composer-returns-smoke.pw.js` 用回环预览验证多来源、逐张与手机操作。

- `verify_community_codex.py` 用独立 Chrome 和本机内存投稿夹具，逐次核对侧栏开合、焦点隔离和浏览器历史，失败时附本机脚本与样式错误路径（不含查询）。该脚本还验证普通法典不加载绘集组件、顶栏入口、精选与分类树、手机分类筛选与清除、侧栏原图参数开关与征集话题联动、旧链接同图、喜欢、收藏迁移、撤回后刷新和故障重试。还检查排序保焦、跨宽度与卸载时投稿入口唯一、作者返图历史、分区撤权及屏蔽恢复后计数。模拟接口提供 `view=meta`，聚焦回归按模块常量推进夹具时钟越过缓存和冷却期。桌面与手机视口证据在 `output/playwright/community-hub/`。
- `verify_community_main_surfaces.py [--out-dir 目录]` 在临时 Chrome 与本机只读法典预览中验桌面、手机的双态入口、选书器、动态、全站零结果和中转站，记录各动作的 API 请求、截图及汇总。投稿器只打开确认，测试期间不送稿。
- `verify_community_composer.py` 用独立 Chrome 与回环夹具验证普通法典和全站零结果页拖粘图片时不打开面板、从「更多」打开查参后可拖图读取、在广场拖粘可开投稿草稿。另验中转站、输入框和弹层的拖粘行为、话题标签、套图与拆条重试、作者草稿、撤回和快审按键。截图默认位于 `output/playwright/community-composer/`。
- `verify_community_return.py` 使用一次性的本地服务与独立 Chrome，验证例图返图、同画师归组、精选、逐图角色词、改说明重审及撤回。`--atlas` 使用本地真实画师词典，`--works` 走作品间返图，`--style` 用内存样本验证两版画师词典的入口、作者主页、分享和收藏、调整展示范围及手机投稿。这三个选项分开运行，都可加 `--dist`。默认截图在 `output/playwright/community-return/`。测试结束关闭所启进程。
- 本机试用返图分流可运行 `node tools/community_hub_preview.mjs --style-demo --atlas --dist --port 0`。可选 `--style-pair <本地 JSON>` 加载两篇常规区已公开样本，在「投稿审核 → 多画风」并排查看。使用演示账号、稿件编号和内嵌 WebP 展示图。可选 `--style-index <本地 style_returns 目录>` 将词典索引装入内存。预览关闭后试改记录清空。内嵌于项目 `output/` 的工作树也能只读挂载本体的法典数据和图片。

测试文件也属于全量台账，按子系统分组；运行组合由被改功能的完成标准或对应 Playbook 决定。

- 新增主站业务面板默认用 Vue 3，入口选择、构建登记和回归步骤见[接入指南](../submissions-ui/README.md)。
- **界面文案与语言表**。修改后运行 `node admin-ui/check-ui-language.cjs`。普通检查只读，需现有 Vue 构建依赖。`--json` 输出缺译及重点变更。`--record-checkpoint` 会显式更新候选对照基准，先逐项确认变化，不能当作母语审核凭证。主站合并时自动读取词表。完成构建后运行 `node tools/test_ui_language.mjs`。
- **改了主站脚本、`site/index.html` 或首页样式，提交前从仓库根运行 `node admin-ui/build-site.mjs`。** 线上首页引用的是它合并出来的 `site/assets/dist/`，不跑的话改动不会上线，`site_bundle` 检查也会失败。菜单 5 会自动先跑它。
  - 产物、清单 `site/assets/dist.json` 和首页里的引用、版本号一起提交。文件名带内容指纹，`_headers` 让浏览器存 1 年。
  - 已推送版本的文件换下来后再留 7 天，给还开着旧页面的人按需加载用，过期的在下次生成时清掉。
  - 首页 `<meta name="site-version">` 是网页版本号（日期加指纹），显示在「更多」菜单的「关于本站」下方。
  - 合并分支时 `dist/`、`dist.json` 或首页引用冲突，任选一边后重新运行即可。
  - 改到主站绘集筛选、反馈中心、屏蔽管理、收藏管理、收藏备份、中转站、账号或投稿面板源码时，先跑下面的 `--submissions`，再合并主站脚本。
- 后台运行 `node admin-ui/build.mjs`，主站运行 `node admin-ui/build.mjs --submissions`，之后 `node admin-ui/build-site.mjs`。后台输出 `site/assets/admin2/generated/admin.js`。主站面板入口、挂载函数、产物、合并分块和离线范围统一登记在 `admin-ui/panels.json`，校验在 `admin-ui/panels.mjs`。`admin-ui/panels.generated.json` 记录构建摘要，和源码、变更过的 `site/assets/community/generated/` 脚本一同提交。`--check` 只读离线，`--force` 用已装依赖，默认过期会运行 `npm ci`。`test_panel_registry.mjs` 在无依赖临时副本核对漏登、越界、重复、变动范围和产物完整性，`test_publish_entrypoints.py` 用模拟命令覆盖 Windows 批处理。
- 反馈中心可运行 `python tools/verify_ui.py --only "feedback panel responsive|feedback session"`，加 `--dist` 复测线上合并脚本。使用隔离浏览器，表单、公开进度和剪贴板按测试夹具模拟。另跑 `node tools/test_atlas_access_runtime.mjs` 核验撤权、迟到回执和复制保护。
- 屏蔽管理运行 `python tools/verify_ui.py --only "blocking access and storage|browse result bar"`，加 `--dist` 复测合并版。隔离浏览器通过同源文档模拟跨窗口存储，验证分级变化、分页、写锁等待、焦点和暂停。运行 `python -m unittest tools.test_build_local_edition` 检查本地版的屏蔽面板和共享运行时。
- 两个投稿面板的浏览器回归单独运行。以 `node tools/community_hub_preview.mjs --admin --nsfw-zone --port 0` 启动一次性本机内存库，Playwright CLI 打开终端给出的共创 URL，再从仓库根执行 `playwright-cli run-code --filename=submissions-ui/entry-smoke.pw.js`。进入绘集应只加载 `hub.js` 与共享运行时，打开投稿或我的投稿才增加各自的界面脚本。属于源码版的 `entry`、`recovery` 两项要在未加 `--dist` 的预览上运行。同目录的 `composer-fields` 验模型菜单、话题、说明折叠、草稿、选区和输入法，`composer-touch` 验缩略图点选、移除和图片上限，`composer-delivery` 验逐图模型确认、限额、逐张重试和游客认领。`loading`、`list`、`editor`、`account`、`access`、`layout`、`recovery`、`lifecycle` 各有同后缀脚本，覆盖打开时的加载顺序、整卡操作和预读、编辑与慢请求、切号与修改审、分级和历史、触屏下的卡片留白与复审按钮大小、断网重试、试投全流程。脚本只接受回环地址并使用独立浏览器上下文。最后一项实际写入本机临时库，退出预览即清空。布局截图在 `output/playwright/my-submissions/`。
- 账号中心沿用上面的本机预览。运行 `playwright-cli run-code --filename=submissions-ui/account-login-smoke.pw.js`，依次把 `login` 换成 `recovery`、`sync`、`profile`、`security`、`layout`、`bridge` 和 `history`，验证加载重试、快照覆盖复核、头像裁剪、换邮箱与注销确认、手机按钮、跨面板返回和慢网首屏历史。最后一组主动延迟绘集数据或登录脚本，检查返回只关窗、前进重开、刷新和二次返回。脚本用独立浏览器上下文拦截账号请求。给预览命令加 `--dist` 可复测合并脚本。`account-smoke.pw.js` 仍是投稿管理的跨账号检查。
- 收藏管理使用 `python tools/preview_server.py --offline` 的只读预览。Playwright CLI 先打开对应的 `http://127.0.0.1` 本机地址，再运行 `playwright-cli run-code --filename=submissions-ui/favorites-loading-smoke.pw.js` 和 `playwright-cli run-code --filename=submissions-ui/favorites-manage-smoke.pw.js`。前者覆盖延迟、返回、断网重试与加载范围，后者用隔离访客资料核对桌面和窄屏操作、跨页删夹回焦、半选与撤销。两组都可复测 `--offline --dist` 及本地发行包的静态站点，禁止指向编辑服务或生产站。
- 收藏备份与恢复沿用这个离线预览。Playwright CLI 起始页用回环地址的 `/favicon.ico`，本地发行包用 `/favicon.ico?edition=1`。执行 `playwright-cli run-code --filename=submissions-ui/backup-smoke.pw.js`，仅在 127.0.0.1 用独立桌面和触屏上下文测试按需加载、真实 JSON 下载、模拟剪贴板、V1 合并、V2 覆盖、返回和本地版社区项保留。源码与 `--dist` 都可测，禁止指向编辑服务或生产。 在线版的测试用未登录响应模拟 `/api/account/me`，从备份进入登录后返回，验证只退出一层。
- `community_hub_preview.mjs --merge-demo --port 0` 在 `--admin` 的样本外，另种一位作者的三篇多图投稿（5 + 4 + 3 张，最早那篇没关联账号），在新后台合成 12 张套图看效果。图和提示词读本机 `enter_codex` 的数据、缩图与原图，缺文件时启动报错。
- `node tools/test_community_merge_backend.mjs` 用内存 R2 和 SQLite 验证合并与拆回、旧链接、喜欢去重、来源锁和冲突回滚，不联网、不写生产。
- `community_hub_preview.mjs --feedback --port 0` 在下文共创预览的内存 D1 与 R2 里补入反馈、修改审、受保护的待复检图和待入典样本。双击 `单项工具/后台反馈预览.bat` 或选菜单 22 会先检查构建，再打开反馈页。各页共用演示口令，退出进程后清空。
- `community_hub_preview.mjs --ai-demo --feedback --nsfw-zone --port 0` 在回环内存库模拟审核与翻译两类执行进程，入口 `/admin#models`、`/admin#translations`，也可给后台反馈预览传 `--ai-demo`。只在显式演示时载入 `ai-demo.mjs`，不会读取真实密钥、调用供应商或计费。Playwright CLI 在后台页依次运行 `admin-ui/models-smoke.pw.js` 和 `admin-ui/translations-smoke.pw.js`，检查增删改、顺序、测试、历史恢复、开启翻译、改译名、访客灯箱与原文复制。加 `--dist` 验打包版。
- `community_hub_preview.mjs --picks-demo --port 0` 也包含反馈预览的样本，另从本机常规图包只读选取缩图和提示词，在内存库构造演示投稿、套图、精选和喜欢，缺少相应素材时跳过。给同一个后台预览 bat 传 `--picks-demo` 可直达精选管理。演示署名与计数均为模拟。
- `playwright-cli run-code --filename=admin-ui/picks-smoke.pw.js` 只在下述全新的 `--feedback` 预览运行。拦截大列表和失败请求，检查跨页预览、切筛选保留、超过百篇的批量保存和重试，再对本机内存库两篇固定演示稿交换精选，核对公开列表和刷新结果后复原。
- 后台浏览器回归单独运行。启动一个全新的 `--feedback` 预览，用 Playwright CLI 打开终端所列的本机后台地址，再从仓库根执行 `playwright-cli run-code --filename=admin-ui/feedback-smoke.pw.js`。按同样方式运行 `shell-smoke.pw.js`、`submission-smoke.pw.js`、`review-smoke.pw.js` 和 `pagination-smoke.pw.js`，分别核对登录导航与页面切换、跨页编辑与改判、连续审核与撤回、分页与批量上限。这五组拦截 API 写请求。最后的 `merge-smoke.pw.js` 在本机内存库实际合并并拆回同一账号的三篇合成稿，检查封面、参数、旧链接、喜欢去重和来源锁。每个脚本都使用独立的浏览器上下文，只接受 `127.0.0.1` 的 `/admin`。

- Python · 工程自检：`test_run_project_checks.py` 验零用例、缺输入/运行时、跳过、超时、结果汇总、环境清理、路径及证据边界；使用合成临时文件。`test_project_audit_entrypoints.py` 在 Windows 用假 Python 验工程自检入口的退出码、GBK 恢复与总菜单动作委托；不运行真实发布或生产命令，不代替实体控制台键盘交互。公开 CI 仅运行 runner 的 ci/windows 两组，运行结果和已知基线缺口同时保留；main 默认尾段、公共搜索、渲染契约、统计只读权限、匹配工具与中转站缓存/存储协调回归纳入 ci，VM 模块测试由白名单显式传入所需 Node 参数；共创适配、审核刷新、实时分享、旧收藏迁移、投稿后端、入典与离线包覆盖进入 ci。真实搜索数据采样与旧实现比较保留在 baseline，不可比较时为 BLOCKED。CI 按 `requirements.txt` 安装项目测试依赖。

- Node · 匿名产品统计：`test_site_analytics.mjs`（显式关闭工厂、独立本地版与 DNT/GPC 零发送、内存队列、限频、超时、无重试/标识/持久化）；`test_site_metrics_backend.mjs`（真实内存 SQLite migration、同源、字节上限、严格字段枚举、未迁移 disabled、原子全站限额、保留期与已认证聚合报表）；`test_site_metrics_hooks.mjs`（实际复制、分享、导出与结果模块回放，异步渲染后通知，旧列表、取消与失败排除）；`test_site_search_observation.mjs`（800ms 前清空/历史提前返回、导航及结果更新取消、无效回调、换书取消与迟到译名、指定来源的目录验证、故障查空保护、首批撤权重试与三个作用域的有效完成）；`test_site_metrics_production.mjs`（独立只读权限/到期、不能进入管理员接口、保留期清理边界及无关表不变）。只读源码和内存夹具，不联网、不写用户存储或生产；不代替真实 Pages Functions 与浏览器验收。均在 ci 档。
- 首屏预算。`test_performance_budget.mjs` 只读首页和本地资源，按文件统计规范化字节、gzip 和请求数。首屏 JS gzip 达 305 KiB 提醒，超过 320 KiB 失败，其余硬上限独立生效。菜单 5 在构建后直接运行。`performance_budget.py` 为 quick、ci 和菜单 23 共用的结果校验模块，读取同一脚本的输出，提醒与剩余字节写入检查报告。详见[首屏预算](../docs/经验/性能深审.md#01-首屏预算与监控可用性)。
- 性能监控与防回退。`test_site_performance.mjs` 在 ci 用假时钟、内存 SQLite 验证匿名区间、取消、限额、读写开关和报表隔离。`test_verify_performance.py` 在 ci 用合成数据和临时站点验证实际 gzip、提醒、拦截与多轮中位数门槛。CI 不读本地法典，不启动测速浏览器。
- SQL · 匿名统计清理：`site_metrics_maintenance.sql` 只删除过期统计日聚合和全站限频桶，不碰互动/投稿/反馈表；执行即改指定 D1，本地/远端必须显式区分，远端需要另行授权。流程见私密运维文档 `docs/运维/匿名产品统计上线与回滚.md`。
- Node · 单卡统计 `test_card_metrics.mjs` 使用合成发布、内存 SQLite 和模拟浏览器，核对公开卡片过滤、隐私开关、按日累加、只读分页和清理。独立库迁移在 `migrations-cards/`，使用 `wrangler.cards.jsonc` 显式区分本地和远程，不能用这份配置部署 Pages。
- Worker · `site-metrics-maintenance/worker.js` 与同目录 `wrangler.jsonc`：统计过期清理的独立 Cron Worker；沿用原时刻，分别清理互动库的匿名产品统计和单卡库的过期日汇总及分钟桶，不删除社区业务数据；无公开 HTTP 维护接口，不随菜单程序发布自动部署。须核对目标配置并取得生产授权。

- Python · 导入与数据：`test_apply_pack_names.py`、`test_backfill_pack_image_prompts.py`、`test_import_docx_codex.py`、`test_import_nai5_artist_dictionary.py`、`test_import_nai5_single_artist_webp.py`、`test_import_nai5_community_pack.py`、`test_import_mengshen_korean_pack.py`、`test_import_wof_artist_strings.py`、`test_pack_import_core.py`、`test_clean_nai_default_tags.py`、`test_preserved_display_policy.py`、`test_pack_character_prompts.py`、`test_suozhang_char_prompts.py`。
- Node · 默认尾段：`test_nai_default_tags.mjs`；Python/JS 共用 `fixtures/nai_default_tags.json`，覆盖重复尾段、混序、NAI reset、前文原样保留与 main 实际加载；`test_nai_default_tags_community.mjs` 验证在线共创适配器的主正向与逐图正向归一，以及真实 fetchCodex 接线。两个用例均在 ci 档。
- Python · 匹配与编辑：`test_codex_update_match.py`、`test_suozhang_r18_merge_match.py`、`test_import_suozhang_models.py`、`test_import_suozhang.py`、`test_edit_server.py`、`test_nai_api_review_server.py`。
- Node · 本地编辑器目录调序：`test_category_order.mjs`（真实节点与图片列表排序、组内原序、实际过滤链接线、收藏 / 全站搜索排序边界、空目录、旧书原序、分级及缓存失效；仅内存夹具，不写用户数据）。
- Python · 本地版：`test_build_local_edition.py`（在临时目录核对生成站点边界，用 Node VM 链接实际离线入口，验证绘集接入、筛选及渲染占位接口不联网，不运行 PyInstaller）。
- Python · UI 测试驱动：`test_verify_ui.py`（本机浏览器高位端口及冲突处理、旧网址双端服务启动失败时释放监听、冻结回放隔离、绘集资源错误诊断、CDP 离开确认/刷新新文档等待，以及 PASS/FAIL/SKIP/BLOCKED 汇总、界面状态与结果状态不串用、必需夹具缺失与 CLI 退出码；合成夹具，不启动浏览器）。`verify_ui.py --only "mobile lightbox"` 覆盖手机原生连续阅读：动效开启的用例仍名为 `mobile lightbox interruptible gestures`，以真实触摸验证正文回顶同滑露图、松手惯性跨边界、收图后同滑继续阅读、反向、按钮起滑及滚动中断、多图与触摸生命周期；相邻用例验证收放入口、横滑、无图与桌面归位。不把桌面无头浏览器结果当真机流畅度证据。统计只读回归使用固定时钟，另验 token 到期前后边界；匹配工具测试兼容直接运行与 `python -m unittest`。
- Node · 换书动效中断：`test_codex_view_restore.mjs` 回放 `view-render.js` 的实际过渡函数，验证隐藏文档导致 ready/finished 拒绝时不产生未处理错误、转场重叠仅清理自己的样式，创建失败仍能换书，且正文渲染失败仍向上传递；仅合成 Promise/DOM，不需要浏览器。
- Python · tag 中文对照：`test_build_tag_zh.py`（查表键夹具、隐藏字符、缩写不串义、候选一致、译名优先级、分片确定性与旧分片清理）、`test_translate_tag_zh.py`（假接口核对漏号和无译名、权限失败即停、内容二分到单条及首批全拦后继续、持久拦截记录去重及下轮排除、中断保留记录、服务失败不进入拦截名单、Google 官方地址及 Hydrogen 参数、凭据按需读取且配置不落密钥；不读真实凭据或调用渠道）；Node 侧对应 `test_tag_zh.mjs`，两边共用 `fixtures/tag_zh_keys.json`。
- Node · 详情权重上色：`test_prompt_weights.mjs`（NAI `N::…::`、`{}` / `[]` 与 SD `(…:N)` 的标记位置和加权 / 减权方向；tag 名里的圆括号、转义括号与 tag 内数字不当权重）。
- Python · 画师样张索引：`test_build_artist_index.py`（画师名夹具、去重顺序、书名推版本）；Node 侧对应 `test_artist_core.mjs`（倍率、索引归一、拆解兜底与跳过自身），两边共用 `fixtures/artist_keys.json`。
- Python · 画风数据：`test_build_artist_styles.py`（来源指纹、原 ID 唯一性、评分样图归属、目录/旧名/邻居引用、只读计划、schema 2 迁入、根文件最后替换、不可变分片及并发保护；合成临时数据，不读私密缓存）；对应生成器 `build_artist_styles.py` 与命名覆盖库 `artist_style_labels.py`。
- Node · 画风分类：`test_artist_style.mjs`（v5 展示目录连续排序、组内 post、全部页今日首卡阅读定位、先筛后每人选卡、评分样图和版本分片）；`test_artist_style_counts.mjs`（全部页去重计数、访问受限差额、安全备用图与目录锁、规范标题与测高缓存、随机浏览同人记录及编辑/虚拟视图边界）；`test_artist_style_loading.mjs`（正式数据源、分批序列化指纹和排序一致性、错配回退、虚拟页冷启动返回目录、超时和失败重试）；`test_related_directory_route.mjs`（实际浏览动作、旧路径与来源建议保留精确筛选）。均使用合成输入，不读真实词典。集中自检用 `python tools/run_project_checks.py --profile artist_styles`；上述回归及延迟详情已纳入 ci。
- Node · 法典开头：`test_codex_head.mjs`（分级条数、整本接手和取消、迟到的开头、词条对象复用、排期过期回退与适用条件）。

  v5 真实画师书的全部页、单画师各层和本书搜索先按访问权限、关键词 / 精确目录、NEW 与个人屏蔽筛选，再为每位已识别单画师保留一张合格来源卡；画风串和未知身份条目原样保留。展示计数与受限差额按去重卡数，原 JSON / 书目条数不改；规范标题不随例图来源改变，随机浏览近期记录按同人合并。收藏、全站搜索与本地编辑仍保留具体来源条目；详情、收藏键和深链继续使用原 ID，侧栏个人屏蔽计数沿用原口径。
- Node · 延迟详情：`test_codex_view_restore.mjs` 回放主站视图入口和受控计时器，检查换书、切图和关闭后旧深链回调失效。对照旧版需使用配套的完整源码和测试脚本，只读代码与合成状态。
- Python · 更新样图索引：`test_build_updates_index.py`（更新批次与书内样张共用抽样、成人书自动抽图与解锁标记、公开书排除成人词条、指定样图及失效回退、可见计数门控）。
- R2 联合验证：`test_publish_data_r2_v2.py`、`test_r2_connection_pool.py`、`test_data_release.mjs`、`test_r2_data_compat.mjs` 验现役 v2/dual、条件写/ABA/部分激活、连接复用/代理/不完整响应、跨语言协议、旧 URL/Range/CORS 与精确版本读取；`--profile r2_integration` 集中运行相关旧回归和新检查，不联网生产。`workers/r2-data-compat/worker.js` 为只读薄兼容 Worker，仅路由 `/data/*`；`config.example.jsonc` 为占位示例，生产部署配置以 `workers/r2-data-compat/wrangler.jsonc` 为准；独立测试包装器不进入生产 bundle。
- 本地 SQLite 联验与独立测试桶的合成发布都使用 `fixtures/r2_acceptance_registry.json`。本地按夹具引用提供模拟媒体 HEAD，不核验真实图片和私有登记。测试桶只处理固定合成对象，不代表正式域核验。真实发布和菜单没有切换登记文件的参数。
- R2 验证工具边界：`test_verify_r2_cas_integration.py`、`test_verify_r2_reading_browser.py` 仅用合成目录验证 fresh output、拒绝复用、外部路径与重解析点，保留旧报告/日志；不启动浏览器、不接生产。
- Python · 本地体检与恢复。`test_lint_data.py` 和 `test_data_backup.py` 用合成书目、登记、图片与临时目录核对异常、读写边界、清单和完整恢复。和索引生成器测试一起进入 ci，不需要真实素材。Windows 的 `test_project_audit_entrypoints.py` 另核对菜单、退出码和 936。独立操作包含发信实测、四种密钥设置、账号库迁移和历史屏蔽功能预览，未挂常用菜单。
- Python · 发布与安全：`test_build_share_index.py`、`test_sync_r2.py`、`test_card_images.py`、`test_publish_data_r2.py`、`test_publish_safety.py`、`test_publish_entrypoints.py`（隔离 BAT）、`test_publish_program.py`（模拟 Git 和范围确认）、`test_publish_takedowns.py`（私有登记、历史核验与证据绑定的合成夹具）、`test_favorites_origin_migration_browser.py`、`test_python_tool_safety.py`、`test_lint_docs.py`。
- Node · 首屏加载：`test_module_preload.mjs`（`index.html` 的 modulepreload 正好是合并脚本的首屏文件，首屏源码模块都已打进去、按需面板没有混进首屏，兼测启动提示交还与混版恢复）、`test_site_bundle.mjs`（首页还原、按需样式指纹、旧文件保留与过期、版本号；在临时 Git 仓库里跑）、`test_panel_styles.mjs`（内存 DOM 与受控计时器验证慢样式、超时、失败重试、真实加载与展示时限）、`test_initial_codex.mjs`（`init()` 与首屏预热共用的选书规则）、`test_image_queue.mjs`（卡片图片调度：可见先下限并发、屏外后下、撤队与取消、缓存直通、卡住让位）、`test_card_tier.mjs`（卡片小图档、横幅封面选档与网址）、`test_note_templates.mjs`（备注模板跨语言还原、今日画师名单与天数）。Python 侧对应 `test_codex_note_pack.py`（无损打包/幂等/还原、分享索引兼容）。首屏预热的认领与取消、内联配置、大书后台校验、线程不可用时的原字节回退见 `test_data_source.mjs`。`module_preload` 属于 quick 和 ci。ci 另含 `site_bundle` 产物核对和 `panel_styles`。合并脚本规则另跑 `node tools/test_site_bundle.mjs`。
- Node · 数据与路由：`test_entry_aliases.mjs`（同书套图合并的收藏、深链、分享门控与社区首次返回合图映射）、`test_data_source.mjs`、`test_data_proxy.mjs`、`test_r2_proxy.mjs`、`test_share_backend.mjs`、`test_codex_route_compat.mjs`、`test_path_code.mjs`、`test_404_page.mjs`。
- Node · 社区绘集：`test_community_codex.mjs` 核对分级、真实封面与原序逐图参数（quick / ci），`test_community_refresh_runtime.mjs` 核对审核与视图返回竞态、未完成的收藏重建、来源失败数与详情失权撤回，`test_community_codex_backend.mjs` 核对实时分享和旧链接，`test_community_hub_backend.mjs` 核对投稿、授权、撤改、话题、活动与通知（ci）。`test_community_actions.mjs` 核对喜欢回滚、旧稿与管理凭据合并、筛选计数、编辑差异、分级与面板历史（quick / ci）。
- Node · 共创与后台：`test_admin_community_backend.mjs`、`test_admin_feedback_backend.mjs`、`test_community_backend_low_risk.mjs`、`test_community_frontend.mjs`、`test_community_frontend_low_risk.mjs`、`test_community_likes_backend.mjs`、`test_community_submit_backend.mjs`、`test_community_router_url.mjs`（旧链接跳到主站并复原同一张图，ci）。`test_community_rebuild.mjs` 以真实 handler、内存 R2 和内存 SQLite 的确定性交错验证撤回标记、失败修复与聚合条件写：已成功下架不被旧快照覆盖、首次创建、同毫秒同内容 ETag、重读重试、冲突耗尽错误传播及分页；纳入 runner 的 ci 组，不联网、不写生产，不替代真实 R2 平台验收。
- `node --test --test-reporter=tap tools/test_linkage_admin.mjs` 使用合成组件、SQLite 和内存存储验证新旧后台审核版本、空回执与混合批次读回、关联目标、逐图编辑、征集及反馈。与 `test_panel_styles.mjs` 一并进入 `ci`，不接生产。
- Node · 社区兼容。`test_community_nsfw_zone.mjs` 用内存数据库验证分区开关、投稿、展示、改投和后台。`test_community_preview_catalog.mjs` 用临时目录与模拟响应核对预览目录、投票隔离和精选。`test_model_taxonomy.mjs` 只用合成元数据检查模型分类、提示词解析和输入限制，三组均在 ci。
- Python · 历史查阅。`test_history_launcher.py` 用新建的临时目录、模拟请求和合成字节核对 v1 / v2 锁版、增量归档和多分片媒体还原，不发布归档。
- Node · 后台切换。`test_admin_retirement.mjs`（ci）核对两代审核入口、操作来源、共用反馈接口、停写和明确回切，仅读写内存。`admin-ui/public-sync-smoke.pw.js` 在本机联调预览的设置页用隔离浏览器验证待同步提示及手动重建。联调需 `--admin`。
- Node · 公开列表同步：`test_community_public_sync.mjs`（ci）用内存 R2、SQLite 与 `0013` 验证旧库兼容、延后确认、重建冲突、作者署名、撤回与分级、聚合写入结果不明、有界补建、普通轮询、旧缓存、缺绑定、分享和保护图。`test_store_transition.mjs` 同组核对停写期的账号注销、认领、投稿重放、喜欢和机审，并覆盖恢复后重试。`community_hub_preview.mjs --admin` 在演示库中启用同步跟踪，设置页可手动重建。
- Node · 记录存 D1：`test_d1_store.mjs` 验存储开关（r2 / freeze / d1）、停写、乐观锁、永久删除墓碑与重试、图片摘要查重、反馈分页与公开页，并对比改前改后每个后台操作的存储请求次数；`store-test-env.mjs` 让机审、共创广场、后台管理、投稿、账号五套接口测试带 `--store=d1` 再跑一遍（p1 / ci 的 `*_d1` 检查）。只用内存 R2 与 SQLite，不联网。
- Node · 新后台接口：`test_admin_v2_backend.mjs` 验 `/api/admin/v2`：没口令 401、开关不是 d1 时 409、总览计数、列表筛选排序分页与 LIKE 转义、重复图提示、所属账号拼接、搜索、关联 / 解除的各种拦截（别的账号下、注销中、已永久删除、不存在）、改 UID（占用、用过的号、超出范围、注销中、两人抢同一个号，改后登录和投稿归属不变）、法典词条编辑与清除、每个写操作留操作记录、机审结果五个分组（自动退回含作者请求复审、自动通过、转人工、改投 NSFW 区、被改判）的筛选计数与时间范围、已公开和已下架的稿也能退回，以及 USER_DB 0008 迁移前后数据不变、0009 补登记空出来的号。只用内存 R2 与 SQLite（p1 / ci）。
- Node · 投稿失败恢复：`test_community_submit_recovery.mjs` 用真实 handler、合成内存 R2 与 SQLite 验每个缩略图/原图写入点失败、写入已完成/晚到但响应失败、条件首建冲突、补偿失败、恢复清单失败及待审占位。纳入 ci 组；仅写内存，不扫描或清理历史对象，不联网，不替代真实 R2/D1 平台验收。
- Node · 主站浏览和结果。`test_browse_state.mjs` 检查目录、更新批次、撤权和换书请求接管。`test_view_results.mjs` 比较同步及分批可见数据、目录、筛选、屏蔽差额与完整有序结果。两项均进 quick 与 ci。目录调序、分级与撤权、收藏运行态、旧键、浏览器历史和本机恢复也进 ci。全部使用合成输入。
- `atlas-module-fixture.mjs` 是上述主站相关回归使用的内存辅助模块。通过 Node 原生 `module.registerHooks` 加载实际业务模块，仅为测试提供具名依赖和局部浏览器替身，装载后立即解除钩子。建议使用与 CI 相同的 Node 版本，见 `.github/workflows/project-checks.yml`。不进入页面和生产构建。
- Node · 主站状态与交互：`test_access.mjs`（四态评级 / 显式 NSFW 与 R18G 路径 / 虚拟来源总闸）、`test_atlas_access_runtime.mjs`（撤权清场、首书分段与取消、在途换书与反馈异步回写）、`test_browser_history.mjs`、`test_history_storage.mjs`、`test_edit_client.mjs`、`test_search_data.mjs`（含搜索条件、范围和旧链接恢复）、`test_search_directories.mjs`、`test_render_ui.mjs`、`test_modal_dismiss.mjs`、`test_modal_layers.mjs`（共享模态生命周期、顶层键盘归属、同一事件不连关下层与语义回焦）、`test_select_menu.mjs`（受控值、键盘/Tab、选项重绘回焦、外点、页面隐藏及销毁解绑）、`test_copy.mjs`、`test_beta_banner.mjs`、`test_local_ownership.mjs`、`test_resume_prompt.mjs`、`test_page_glow.mjs`（梦境动态背景与 `--page-wash` 几何防漂移、跟手收敛）、`test_card_depth.mjs`（卡片悬停立体的倾斜方向、宽高比收角、图片平移上限、按压与弹簧收敛）、`test_entry_links.mjs`（附属词条归属与拼词）、`test_masonry_viewport.mjs`（按列查找与逐条扫描一致、视口、手机密度、同宽实测与列保留、分批估高和布局输入失效、容器终态宽度锁／反向接管／收尾去重）、`test_skeleton_transition.mjs`。
- Node · 本机数据 P2：`test_favorites_replace_confirmation.mjs`（锁内精确损失对象、同数量换身份、备注与夹/关系变化、损坏原文门）、`test_settings_storage.mjs`（quick / ci 运行，设置保存先于 UI、读写/属性/静默故障、重试、多键补偿、侧栏历史、撤权不反写、顶栏和无结果区切换搜索范围）。`verify_local_data_p2.py --source baseline|fixed --baseline <P1提交> --out-dir output/<隔离目录> [--preview]` 用固定 Git 字节对照当前程序；固定版验证主站 V2 收藏，原先的独立广场客户端只在 Git 基线运行。只启动回环夹具/只读预览和独立 profile，自起自关，不接管真实用户存储，不调用生产 API。
- Node · 本机数据 P1：`test_community_favorites_store.mjs`（旧数字与字符串 ID、原始坏字节保留、迁移失败重试与 V2 备份恢复，ci）、`test_favorites_note_conflicts.mjs`（别名备注双方原文、备份去重、超预算拒写）、`test_tag_relay_compose.mjs`（等待另存时继续输入与重入）、`node --experimental-vm-modules tools/test_tag_relay_cache.mjs`（25/75ms 独立 renderer 缓存、方案/素材及 revision）。`verify_local_data_p1.py --source baseline|fixed --out-dir output/<隔离目录>` 对照运行 Chrome 安全断言；旧独立广场客户端只从指定历史提交读取，其余固定版用当前程序。仅回环资产夹具与隔离 profile，自起自关，不读写真实用户浏览器存储或生产接口。
- Node · 中转站保存故障（ci）：`test_tag_relay_compose.mjs` 另验仅 store 异常时的副本等待与真实 debounce 回调、未保存提示、确认期间的新输入、尾段与刷新活跃方案一致、对端后续选择及回滚状态操作门；`test_tag_relay_rollback.mjs` 验主键已写后 signal 与补偿均失败、错误元数据、已排队提交、配额裁剪及迁移入口，另有补偿成功对照。`verify_relay_review_fixes.py --source baseline|fixed --out-dir output/<隔离目录> [--preview]` 用固定 Git 基线和当前程序运行同组真实 Chrome 断言；只启动回环夹具、只读预览与独立 profile，自起自关，不接用户存储或生产 API。
- Node · 存储协调兼容与清空：`test_storage_uuid_fallback.mjs` 验 UUID 缺失、方法与属性拒绝在三条锁路径下的真实四类保存及中转站方案/历史 ID；`node --experimental-vm-modules tools/test_storage_fence.mjs` 验双 renderer 清空/删除信号、同页无事件且持有页空闲时恢复，以及外页未传播、读失败、错误 area 与离页清理。两者只用内存夹具；fence 测试的 `--baseline <提交>` 可用固定 Git 字节作红灯对照。
- Node · 收藏与中转站：`test_favorites_backup.mjs`、`test_favorites_runtime.mjs`、`test_favorites_origin_migration.mjs`、`test_favorites_origin_migration_real.mjs`（本机有 site/data 才跑：全部词条 × 全部历史键写法过一遍新网址找回）、`test_favorites_transfer.mjs`、`test_tag_relay_access.mjs`、`test_tag_relay_core.mjs`、`test_tag_relay_store.mjs`。
- 中转站复制与权限：`test_tag_relay_access.mjs` 保留真实模块导入，覆盖正向／负面／全部按钮的剪贴板文本、成品记录和权限守卫；使用内存 DOM、存储及剪贴板探针，不接系统剪贴板。纳入 `run_project_checks.py` 的 quick 与 ci，防止测试注入依赖掩盖生产漏导入。
- Node · 中转站文本编辑：`test_relay_text.mjs`（文本扫描、折叠与禁用守卫、输出去重、权重范围、绘集逐处释义）、`test_prompt_fragments.mjs`（选择 / 输入分隔、权重、句子位置、重复词、损坏尾段与原文保留）、`test_copy_fragments.mjs`（准确复制范围、成功收录与异步来源快照）、`test_tag_relay_v3.mjs`（保留的旧库迁移、片段身份、编译、历史与备份）、`test_tag_relay_v4.mjs`（三格式 × 两连接迁移逐字节比较、文本持久化、revision、GC、历史与备份）。仅使用内存夹具，不写用户方案存储；旧节点编辑器测试已随实现删除。
- Python · 中转站文本内核：`verify_relay_editor.py`（独立 Chrome profile、回环临时端口只服务内存夹具与真实 `site/assets`，断言镜像 CSS / 几何 / 实际字符落点、原生撤销、选区和拖放；`--only` 筛选用例）。写 `output/relay-plana-editor-20260921/browser-acceptance/` 截图及结果，`--out-dir` 可指定；不接用户浏览器、不写方案库，不替代真实系统输入法或实体手机验收。
- 浏览器 · 中转站面板。运行 `python tools/verify_ui.py --only "Tag relay"`，追加 `--dist` 复验合并脚本。覆盖响应式布局、格式与去重、成品复制恢复、菜单键盘操作、请求失败后保留编辑器重试和跨批收藏查找。使用临时浏览器与本地夹具。 Playwright CLI 在本机回环预览或独立发行包静态站打开后，运行 `playwright-cli run-code --filename=submissions-ui/relay-smoke.pw.js`。用临时访客验等待时输入、挂载后撤销重做、正负向复制、改名和备份导出恢复，阻断站外请求和业务 API。
- Node · 收藏夹 V2：`test_favorites_community_migration.mjs`（旧社区收藏与 V1 / V2 备份归一、备注 / 夹关系保留、双标记防复活、保存顺序与故障补偿重试；只用内存存储）、`test_favorites_library_core.mjs`、`test_favorites_library_store.mjs`、`test_favorites_backup_store.mjs`、`test_favorites_backup_v2.mjs`、`test_favorites_backup_ui.mjs`（加载实际预编译组件，模拟存储、历史和延迟回调，列入 CI）、`test_favorites_view.mjs`、`test_favorites_route.mjs`；浏览器模块测试加载器为 `favorites-library-test-loader.mjs`。
- Node · 收藏取件码：`test_favorites_pickup_backend.mjs`（后端路由、限流、一次性与前后端防漂移）；D1 用 `sqlite-d1-test-harness.mjs` 以 `node:sqlite` 模拟，喜欢后端测试共用。
- 浏览器 · 收藏容量。在 `node tools/community_hub_preview.mjs --admin --nsfw-zone --port 0` 的回环主站用 Playwright CLI 执行 `submissions-ui/account-capacity-smoke.pw.js`（模拟 429 和读回）、`submissions-ui/account-limits-smoke.pw.js`（合并容量、取消及超长备注）、`submissions-ui/backup-capacity-smoke.pw.js`（跨存储真实文件往返）。预览加 `--dist` 可复验合并版。仅隔离浏览器与本机模拟账号。
- Node · 首次关联。`test_favorites_link_capacity.mjs`（ci）用内存双端覆盖满库、云端超限、末页归属、逐键重开、连续拒写与回滚失败、旧标签、同 ID 异名夹、别名重验、读回前中断、换号和长备注。
- Node · 大库边界：`test_favorites_capacity.mjs`（ci）用冻结时钟、内存双端、SQLite 与内存 R2 核对完整文件、合并/覆盖预算、首次同步限流前后、断网、换号、锁竞争及回执追平，不联网、不访问真实收藏。
- Node · 账号与收藏同步：`test_accounts_backend.mjs`（验证码登录、库里只存摘要、Cookie 属性、一次性与输错上限、限流与全站发信上限、预览名单、会话、换邮箱、注销）、`test_account_submissions.mjs`（登录投稿、双凭据管理、并发认领、分页、两种注销方式与中途重试）、`test_favorites_sync_backend.mjs`（操作校验、重放、备注合并、收藏夹改名、删除优先、上限、分页、乐观锁、整份重拉、每天一份云端历史、删除标记清理、账号隔离）、`test_favorites_sync_client.mjs`（两台模拟设备经进程内 fetch 直连真实接口的全链路：首次合并、离线增删、断网续传、换账号、只用云端、退出保护、共创星标与快照覆盖恢复、2000 条分批）。`test_account_ui_state.mjs`（账号状态、投稿登录返回值、列表与认领的账号校验、分批注销）。后端与同步测试共用 `account-test-harness.mjs`（真实 `migrations-users/` SQL、内存 R2、假发信绑定、冻结时钟）；不联网，不替代分支预览上的真实登录验收。账号库迁移双击 `单项工具/账号数据库迁移.bat`。
- Node · `test_account_profile_backend.mjs` 用进程内真实账号接口、SQLite 和内存 R2 验证资料双设备同步、旧资料迁移、图片读写权限、并发、重置与注销期间的迟到上传。
- Node · 投稿 / 反馈防护：`test_submission_guards.mjs`（D1 原子限额与待审名额、D1 不可用时退回、公开反馈快照与推送回写的条件写）；R2 用 `memory-r2-test-harness.mjs`（etag、Headers/对象形式的 `onlyIf` 条件写及首次创建 `*`、可选模拟延迟与读后插入钩子），反馈/共创后台测试共用。共享夹具用递增 ETag，聚合交错测试另用内容哈希 ETag 覆盖同内容版本重复；两者均不是生产存储。
- Node · 投稿上传与每日篇数：`test_submission_upload.mjs`（25 张、单张 50 MB 边界、传坏与断点续传、重复提交只算一篇、残留清理不碰已投的稿、流式认参数与整张识别一致、账号 8 / 未登录 2、第 5 篇提醒；p1、ci）。合成图片、内存 R2 和 SQLite，不联网；本机看界面用 `community_hub_preview.mjs --admin --daily-limit`，后一个参数打开每日篇数。
- Node · 共创机审：`test_community_moderation.mjs`（机审接口 `/api/moderate/community` 的专用口令、三档开关与服务器心跳、只能取待审稿的图、作者改稿或撤回后旧结论返回 409、自动通过时替换默认分类、自动退回的作者回执、维护者后来退回 AI 通过或改判公开的稿时作者看到人工退回、转人工通知与延后推送、已公开稿改说明后不自动退回、服务器自行降档、每日篇数在迁移 `0008` 前后的行为；ci）。用内存 R2 与 `sqlite-d1-test-harness.mjs`（真实 `migrations/` SQL），不联网。服务器端审核程序不在本仓库。
- Node · 后台模型管理和绘集译文。`test_ai_models.mjs`、`test_community_zh.mjs`（p1、ci）共用 `ai-test-env.mjs`、内存 D1 / R2 和合成稿，验证渠道登记、按用途预检、版本冲突、两类服务隔离、译名读写、发送前登记、每日上限、自动停下与恢复、分片接口，以及灯箱和中文搜索取用分片。仅调用本地函数。
- Node · 管理后台设备登录。`test_admin_device.mjs`（p1、ci）使用内存 D1 验证同源请求、口令轮换、设备隔离、有效期和退出撤销。使用 `community_hub_preview.mjs --ai-demo --feedback --nsfw-zone --port 0` 打开本机后台后，用 Playwright CLI 执行 `admin-ui/device-smoke.pw.js`，检查关闭标签重开后免填、跨标签退出、受保护页面和手机布局。仅用演示账号。
- Node · 投稿编辑与修改审：`test_community_amendment.mjs` 验作者凭据、逐图提示词、上传清单、封面、退回重审、原稿继续公开、新旧版本冲突、看图与文字审核隔离、人工审和申诉。内存 D1 / R2，不联网。另在本机 `community_hub_preview.mjs --admin --nsfw-zone --dist --port 0` 的共创页用 Playwright CLI 运行 `submissions-ui/revision-smoke.pw.js`，触屏和桌面均会向该临时库试投，截图放在 `output/playwright/owner-revision-1226/`。

`__pycache__/` 是 Python 缓存，忽略。

### 工程风险专项回归

- `test_edit_server.py` 的 `StableEntryIdTest`：导入后删除最高号、删类/全删、计数缺失/落后、分隔符、历史前缀及事务失败的合成数据回归；定向类纳入 ci，完整编辑器与预览服务回归在 p2 组运行。`LocalStartupTest` 只用临时回环端口模拟脚本启动时的并发连接，编辑器和独立本地版共用同一服务类，不发送业务请求。
- `test_params_inflate_budget.mjs`：两份参数核心镜像、超限丢弃/错误流输出的累计预算、边界与取消/释放；仅合成 PNG 和流，不接媒体或网络。
- `test_feedback_pagination.mjs`、`test_feedback_pagination_ui.mjs`：全局稳定排序、游标版本冲突、旧记录可达、每请求正文预算，以及实际 admin 模块的翻页/刷新/迁移/取消/草稿保护；UI 测试需 `--experimental-vm-modules`，合成存储、DOM 和 fetch。
- `test_history_resume.mjs`、`test_tag_relay_rail.mjs`：实际历史/中转站脚本的完整恢复契约、虚拟视图的词条来源、未决导航、迟到回调、断点焦点和历史所有权；rail 另用实际 `ui-motion.js` 与受控 WAAPI 验证开合完成、取消、快速反向和布局锁释放；只用合成状态与受控时序。
- `run_project_checks.py --profile p2`：上述六项 P2 的定向检查与受影响的编辑器、后台、历史/收藏/模态回归；执行白名单和副作用以 `--profile p2 --list` 为准，新核心检查纳入 ci。
- `test_local_tool_transactions.py`：合成图片/JSON，验证配图各写入点故障、补偿失败、响应丢失、画师串版本冲突与备份；只写临时目录，不读真实数据。
- `test_strings_editor_state.mjs`：实际画师串编辑脚本配合合成 DOM/fetch，控制跨册迟到加载、失败加载、在途保存及后续编辑；不联网，不替代真实浏览器验收。
- `test_pei_editor_state.mjs`：实际配图编辑器脚本配合合成 DOM/FileReader/fetch，验证迟到载入及读取图片/上传期间切册的身份归属；不联网，不写真实图片。
- `test_moderation_concurrency.mjs`：真实投稿/反馈管理 handler 配合内存 R2，控制旧编辑、下架、撤回、索引首建与失败交错；不使用生产 binding，不替代真实 R2 平台并发验收。
- `test_record_store_edges.mjs`：分页合成 R2 核验逾五万历史记录/永久墓碑不阻塞待审、旧 JSON 损坏隔离、权威/I/O 严格失败及索引准备超时；只读写内存，不联网、不迁移生产。纳入 ci/p1/p2。
- `run_project_checks.py --profile p1`：集中运行上述用例及受影响的本地工具、投稿、反馈、喜欢、通知、聚合与列表回归；完整执行白名单与副作用以 `--profile p1 --list` 为准。上述新增核心回归同时纳入 `ci`。
- `test_frontend_loading_recovery.mjs`：实际 ES module 图的译名失败恢复、搜索首批与最终顺序、迟到来源/截止/取消/权限/release、主站和中转站重试接线；中转站另验隐藏/关闭/空白零请求、输入与正负栏按需加载、来源分片及迟到重画。Node 需 `--experimental-vm-modules`，合成 fetch/时钟，不联网；`verify_frontend_loading_recovery.py --only-relay` 用真实页面补验按需请求和故障恢复。
- `test_feedback_list_budget.mjs`、`test_feedback_list_client.mjs`：假 R2 分页、读正文预算、最新排序/版本冲突、加密缓存和 202 有界客户端续载；仅合成对象与口令。
- `test_benchmark_search_v1.mjs`：固定公共语义、数据摘要、采样分布、完整排序结果、冻结报告可比性、10% 回退判定、空数据及旧比较不可比闸门；写临时合成 JSON，不读取私密法典。

本机搜索基准可先把 `node tools/benchmark_search_v1.mjs` 的完整标准输出冻结到新的 `output/` 文件，再运行 `node tools/benchmark_search_v1.mjs --baseline-report <该文件>`。仅接受成功 JSON 或原始成功输出；失败/不完整报告不能充当基线。不同源码允许比较，但必须保留两端源码哈希；同源码重复测量只反映运行波动。比较前应停止并行重负载；失败日志必须保留，不反复重跑挑选绿色结果。历史 `--compare-legacy` 的不可比诊断仍独立保留。
- `test_publish_safety.py`：合成媒体缺失/可选原图、FakeR2 受控发布回滚交错、条件请求签名与未知结果；含隔离数据的默认计划模式，不读取真实配置、上传或激活。


## 永久下架记录

`data/image_takedowns.json` 是 Git 精确忽略的本地私有登记册，不纳入公开仓库；保存已核验的图片下架身份与完整字节 SHA-256，字段及私有备份边界见 `data/README.md`。菜单 4、真实同步、发布及历史切换已接入。未接入的导入工具仍需单独检查。

## 操作说明去向

- `codex_update_match.py` / `suozhang_r18_merge_match.py` 的基线回放、全局匹配、角色词收尾和应用门禁：读本地私有文档 `docs/经验/Word法典增量更新.md`。
- `sd_metadata_inspector.py` 的支持格式、隐写提取、tag 对照和图包公共契约：一般配图读本地私有文档 `docs/经验/配图与图包导入.md`，图包读 `docs/经验/统一图包类导入规范.md`。
- 其它脚本：先看本台账状态，再运行 `python tools/<脚本>.py --help`；没有对应 Playbook 且风险不明时只做预演或停止确认。

## 安全建议

- 不确定时先查本行的准确边界，再选明确标为只读的模式；不能从文件名、`plan`、`validate`、`check-only` 或“不带 `--apply`”猜默认副作用。
- `sync_r2.py` 的严格本地不写模式只有 `--dry-run`；配置完整时即便 dry-run 也会列举 R2 并探测本地缺失的必需媒体首字节。`--check-only` 只禁止上传与同步清单更新，仍可能回写法典 JSON 和 `media.json`；法典图片或画风串待上传都会返回 1。核对 `remote sync`、`strings sync` 和 `card sync` 三段的 `upload` / `fail`，卡片图的普通失败仅提示。默认模式会联系并写入 R2；运行前必须核对 `r2_config.json`，生产上传仍需明确授权。
- 写数据前先检查工作树和工具自己的差异报告；`site/data/`、`site/images/`、`originals/` 被 Git 忽略，不能只靠 `git status` 判断是否混入旧改动。
- 一次性导入器即使自带中止保护也不得绕过；需要复用时先把它改造成针对现行 schema 的新流程并重新审核。
- 工具生成 `output/` 不等于正式数据已应用，更不等于 R2 或 Pages 已发布。

> 归档脚本的配套测试跟着脚本一起进了 `tools/attic/`：`attic/test_merge_nai45_artist_books.py`、`attic/test_merge_nai45_community_packs.py`。它们不在上面的现役清单里，必须逐文件运行，不能把通配符当成台账登记。

## 共创程序回滚

从仓库根运行 `python tools/rollback/community/prepare.py output/community-rollback/bridge --verify`，目标须为新目录。工具从固定的 Git 提交导出旧页面及兼容后端，在本机以内存桶演练新旧版交替读写。开放新版投稿前先部署并保留兼容版本，后续程序回滚使用该部署。适用基线和验证步骤见[共创程序回滚](rollback/community/README.md)。

## 社区绘集旧稿展示图补传

实现位于 `backfill_community_webp.py`。仅在该项已授权的维护工作中使用，准备阶段会读取正式站，日常项目自检不调用。

- `python -B -m tools.backfill_community_webp --out output/<新目录>` 读取正式绘集公开列表，把本站 JPEG 按最长边 1100 px、WebP 80 生成到本地，并写 `plan.json`。有可读原图时从原图转。经本次授权后，同一命令追加 `--upload` 才会重核公开范围，并对正式 `novelai-strings` 条件首建 `.preview-q80.webp`，逐张核验后登记可用副本。受保护图留在原受保护前缀，登记只作用于公开展示图。原媒体与审核记录保留原键。

## 共创精选入典

- `import_community_nominations.py` 由「单项工具/共创精选入典.bat」或总控台更多工具 19 启动。审核页将已获作者单独署名入典许可的公开作品标为待入典；双击后输入后台口令，工具通过固定站点管理 API 只读取清单与原图，在 `output/community-nominations/` 生成逐图哈希、许可来源、角色及阻塞项报告。它创建或向专用的本地共创精选册增量追加，已有条目不覆盖。核对计划后输入 y，或显式传 `--apply`，才写本地书目、图包与媒体。若权利、哈希、原图、分级或参数不齐，先回审核页处理。应用前重新核对名单，保留修改前备份。书目正式发布仍由菜单 4 单独处理。
- `test_community_nominations.py` 用临时册和合成 PNG 验多图先后、角色、署名、授权、原图、重复执行及已失效的入典请求。 `test_community_hub_backend.mjs` 用内存 R2 验授权、幂等、作者回执、撤回、摘要、重复图、主题及通知合并，无生产请求。
- `community_hub_preview.mjs` 通过「单项工具/共创联调预览.bat」或总控台更多工具 20 启动。双击使用 `--atlas --open --port 0 --site-fonts` 打开共创；终端列出 V5 首屏画师的返图数量和灯箱直达链接。登录可填演示邮箱 `demo@example.com`，验证码在同一终端显示。账号投稿、认领、改撤与收藏同步走真实处理函数和本次进程独立的账号库。示例从同一画师的不同来源例图取材，以「本地演示」署名写入内存。`--atlas` 优先当前工作树书目，再找同级 `NovelAI-Tag` 的本地书目，只读该库的发布 JSON、缩图与原图；两处都没有时使用内置演示书目。直接运行 `node tools/community_hub_preview.mjs --port 0` 始终使用夹具供自动回归。演示审核口令 `community-demo`，两角色试投 PNG 位于 `/demo/return.png`。另挂机审接口 `/api/moderate/community`，演示机审口令写在脚本里，供本机跑机审程序联调；加 `--admin` 时投稿改存内存 D1、挂上新后台 `/admin`（同一演示口令），机审拨到「自动处理」，并种 11 篇机审结果演示稿，用来看「机审结果」页，另种同一账号（UID 10088）的 3 篇已公开稿，用来试「合并为套图」和「拆回」；投稿限频在预览里关闭。审核、投稿、喜欢等 Functions 写入仅在本次进程内存 R2 / SQLite；服务只监听回环，双击试玩时浏览器可加载与主站相同的 Google Fonts 样式和字库，省略 `--site-fonts` 时仅使用同源资源和系统字体，不读取云端配置、不发手机通知。需 Node 22.13+。
