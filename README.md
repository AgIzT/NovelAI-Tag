# 法典图鉴 · NovelAI 提示词站点
![法典图鉴界面预览](image.png)

## 📚简介
[在线访问 → novelai.quicktagcloud.com](https://novelai.quicktagcloud.com/)

把社区大佬整理的 NovelAI 提示词「法典」做成 **图为主、点一下就复制** 的网页站点。
定位：**忠实复刻**这些法典，让萌新和休闲用户照着例图选词、一键复制到 NovelAI

## ✨ 特性
- 🖼️ **图为主瀑布流**
- 🔍 **中英实时搜索** + 中文可视化筛选器
- ⚖️ **SD 权重转换**
- 🧩 **主站按需加载**。普通法典首屏、瀑布流和灯箱由原生 ES 模块驱动。绘集筛选与头部、反馈中心、屏蔽管理、账号、收藏管理与备份、中转站和两个投稿面板按需共享 Vue 3。管理后台独立构建。
- ✏️ **本地编辑模式**：直接增删词条、调整分类和图片

「全站」同时搜索已解锁的法典和已公开的共创作品。「本书」只搜索当前打开的法典或社区绘集。关键词匹配标题、正向提示词和角色正向词，共创作品还匹配投稿人署名、创作说明和投稿标签。空格表示“同时满足”，双引号表示完整短语，`-词` 表示排除。点击“筛选”可按负面提示词、备注、作者、法典、类型、路径、图片或收藏状态查找。目录文字命中单独列在“相关目录”。

在「更多 → 拖图查参数」里可选择、拖入或粘贴 PNG、JPEG 或 WebP，在本机查看生成参数。切到社区绘集后，拖入或粘贴图片会打开投稿草稿。

## 🚀 本地使用与编辑（Windows）

当前发行版：**[法典图鉴本地版 v1.5.0](https://github.com/AgIzT/NovelAI-Tag/releases/tag/local-v1.5.0)**。

1. 前往 [GitHub Releases](https://github.com/AgIzT/NovelAI-Tag/releases)，下载最新的 `NovelAI-Tag-Local-YYYYMMDD.zip`
2. 完整解压 ZIP。
3. 双击 `法典图鉴本地版.exe`。如果 EXE 无法直接启动，可改用同目录的 `启动法典图鉴.bat`。
4. 浏览器会自动打开，编辑模式首次默认开启；可通过顶栏铅笔按钮切换编辑与展示模式。编辑模式下点击卡片可修改词条和图片；点击顶部法典名称，再从菜单底部进入“法典管理”，即可新建、修改或删除法典。
5. 关闭“法典图鉴本地版”的命令行窗口即可停止服务；下次继续双击同一个 EXE。

新增词条时选择 NovelAI / Stable Diffusion 图片，会自动读取并填入主正向、主负面及角色 Tag；需要一次加入多张图片时，使用结果栏的“批量导入”，预览并确认标题、分类与分级后再写入。

发行包内置一本可自由修改或删除的示例法典。法典数据保存在 `site/data/`，缩略图保存在 `site/images/`，原图保存在 `originals/`，保存前的自动备份位于 `output/edit-backups/`。本地版只监听本机地址，内容不会自动上传；迁移或备份时建议直接复制整个解压目录。

升级时先在旧版导出收藏 JSON、关闭旧版并备份整个目录。将新版解压到新目录，再复制旧版的 `site/data/`、`site/images/`、`originals/` 与 `output/edit-backups/` 到对应位置，保留新版 EXE 与 `site/assets/`。v1.0.0 的本机端口为 8769，新版为 18769；浏览器收藏和设置不会随目录复制迁移，请在新版导入收藏并重新选择设置。

## ☁️ 部署上线
**Cloudflare Pages** 直接发布仓库内的静态文件。Build command 留空，**Build output directory 填 `site`**。

正式站把应用代码部署到 Pages，把版本化法典 JSON、缩略图和原图发布到 Cloudflare R2。`site/data/` 是维护者本机的编辑真相，已被 Git 忽略；正式域优先直连 R2，Pages Preview 与公网直连故障时通过同源 Pages Function 读取同一个 R2 release。

源码工作区的维护入口在根目录 `法典图鉴.bat`，也可以双击 `单项工具/` 中的对应文件。选 `M 更多工具` 查看其他操作，按 `B` 返回。总控台可直接输入编号。

| 操作 | 执行内容 | 操作前要确认的事 |
|---|---|---|
| 4 发布数据 | 核对下架登记、同步图片、重建索引并切换 R2 数据版本，不提交 Git。 | 双格式发布依次切换两侧指针。中途失败先核对两侧实际版本，避免盲目重试。 |
| 5 发布程序 | 先检查 Git 暂存区，再核对后台、主站面板和主站脚本，按需安装锁定依赖并构建。确认后按清单提交改动并推送，触发 Pages 部署。 | 清单还包含已有的未推送提交。逐项核对分支和全部范围，有无关内容就回车取消。 |
| 6 回滚数据 | 显示两侧版本，选择 v1 或 v2，核验目标和媒体。确认后只把所选格式切回上一版。 | 另一侧保持原样。回滚不删除版本，也不能找回已删图片。 |
| 24 数据体检 | 只读核对本机数据、索引和媒体引用。 | 不连接正式服务，外链与线上版本需要另行核对。 |
| 25 数据灾备 | 可新建备份、校验已有副本或还原到独立目录。 | 选 1 仅备份数据、私有登记和媒体清单。要复制图片请选 2，保存到独立磁盘，再用 3 校验、4 演练还原。 |

备份含私有资料，请保存在非公开目录。浏览器收藏需在收藏面板另行导出。各工具的读写范围见[工具台账](tools/README.md)。

新增分类或合并书目等依赖新程序的数据，应先完成对应兼容测试并走菜单 5；确认正式域已返回新程序字节后，再运行菜单 4。当前发布工具不会强制执行这段顺序，维护者必须人工确认；无需等待完整浏览器缓存窗口，不依赖新程序的普通数据更新可直接发布。

仓库不再分发法典 JSON。自行部署需要提供自己的 `site/data/`，或配置等价的 R2 数据发布层与 `/data` 代理；仅克隆仓库直接发布到 GitHub Pages 不包含本站法典内容。本地版发行包仍内置独立示例数据，不受影响。

接入法典书目时，直接按 `codexes.json` 的数组顺序展示即可，对应本站的法典、画风、构图、图包四卷。`id` 用于稳定引用，`isDefault: true` 标记本站默认打开的书。

## 局部 Vue 开发

**新增主站业务面板默认用 Vue 3 单文件组件。** 先读[新面板接入指南](submissions-ui/README.md)，按功能选择现有组件或新增入口。首屏浏览、路由、弹层历史和共享数据沿用原生模块，普通法典首页无需加载 Vue。模块职责见[前端模块地图](site/assets/app/MODULE_MAP.md)。

主站面板与管理后台共用 JavaScript、Vue 3、Vite 和 `admin-ui/` 的依赖锁文件，分别预编译。主站各入口打开时通过 `loadVuePanel` 并行请求组件和共享运行时。本地源码预览也使用预编译好的 Vue 组件。双击预览会核对产物，过期时自动重建，首次重建可能需要联网。

| 功能 | 源码 | 从仓库根构建 | 产物 |
| --- | --- | --- | --- |
| 主站按需面板 | [submissions-ui/src/](submissions-ui/src/) 下各功能入口，名称和导出见 [entries 与 products](admin-ui/build.mjs) | `node admin-ui/build.mjs --submissions` | `site/assets/community/generated/` 下的组件和 `vue-runtime.js` |
| 管理后台 | `admin-ui/src/` | `node admin-ui/build.mjs` | `site/assets/admin2/generated/admin.js` |

双击 `单项工具/共创联调预览.bat` 或选择「更多工具 → 20」，点「投稿」即可试投图片，或把图片拖进社区绘集。从成功页或侧栏进入「我的投稿」，点击整张卡片查看、修改或撤回。桌面点顶栏登录，手机从「更多」登录。演示邮箱可填 `demo@example.com`，验证码显示在预览终端。预览使用本机临时存储，适合验证游客和演示账号的操作。

在 Windows 上双击 `单项工具/后台反馈预览.bat` 或选择总控台「更多工具 → 22 管理后台预览」。默认进入反馈页，可以通过导航切换到其他七页。需要 Node.js 22.13+，建议使用与 CI 相同的 Node 24。浏览器打开后输入演示口令 `community-demo`。预览使用本机内存数据库和模拟存储，关掉终端即清空。

上表两条命令都支持追加 `--check` 离线核对，不安装依赖。修改共享构建脚本或依赖锁时，同步核对两组产物。主站面板编译完还要运行 `node admin-ui/build-site.mjs` 生成带指纹的脚本和样式。Pages 直接发布 `site/`，源码、预编译产物、首页和合并产物要一起提交。

## 📁 目录结构
```
法典源/            法典 .docx 源文件（维护者本地目录；.docx 被 Git 忽略，不随仓库分发）
tools/
  convert.py       docx -> 网站数据(JSON)
  imgserver.py     本地配图服务
  sync_r2.py       图片同步到 R2
  publish_data_r2.py  版本化 JSON 发布到 R2
  preview_server.py  本地预览服务
admin-ui/          管理后台的 Vue 源码、浏览器回归用例和共用的构建脚本与锁文件
submissions-ui/    主站按需 Vue 面板的源码、接入指南和浏览器回归用例
site/              ← 部署的网站本体
  index.html       法典图鉴与社区绘集（/?c=community）
  strings.html     旧共创链接跳转，保留投稿与图片序号
  assets/          样式与脚本（app.js + ES Modules）
  data/            本地编辑源（Git 忽略；版本化发布到 R2）
  data-source.json 正式域名的 R2 数据入口
functions/         Cloudflare Pages Functions（R2 数据代理 / 投稿 / 反馈 / 喜欢后端）
法典图鉴.bat       ← 总控台（唯一入口，只做菜单，动作都委托给下面这些）
单项工具/          编辑器 / 配图 / 画师串编辑 / 转换法典 / 发布数据 / 发布程序 /
                   回滚数据 / 打包本地版 / 预览 / 本地后端测试 / 回归验证 / 数据体检 / 数据灾备 / 清理 / 数据库迁移
originals/ 与 site/images/ 是本地图片缓存，会同步到 R2。
```

## 工程自检

Windows 维护者可双击 `单项工具/工程自检.bat`；命令行使用 `python -B tools/run_project_checks.py --profile quick`。检查只运行显式白名单，默认报告写入 `output/project-audit/checks/` 下的独立运行目录，不会发布或部署。用 `python -B tools/run_project_checks.py --list` 查看检查范围、依赖和副作用；具体分组与用法见 [工具台账](tools/README.md)。

公开 CI 只覆盖无私密数据、无生产凭据的有限离线检查。PASS 仅表示所列检查通过；FAIL、SKIP、BLOCKED 和未执行范围单独报告，不能推断整个项目或生产环境通过验收。

## 📄 授权
**代码 MIT** 其他范围详见 [LICENSE](LICENSE) 的「授权范围说明」。

| 部分 | 授权 |
|---|---|
| 前端代码 / 样式 / 本地工具 | MIT |
| 词条原文与原始分类 | 归各**原编纂者**，本项目无权转授 |
| 配图 | 有标识的第三方贡献者；本项目生成筛选的 © AgIzT |
| 数据汇编结构（schema / 分类体系 / 稳定 ID / 目录树 / 分级） | 汇编作品 © AgIzT，未经许可不得再分发 |

**欢迎用本项目搭你自己的图鉴**

## 🙏 说明与致谢
- 法典 tag 内容版权归各位**原整理者**所有；本项目只忠实呈现其成果。
- 瀑布流界面参考了 [orilights/PixivCollection](https://github.com/orilights/PixivCollection)。
- tag 中文对照的词库来自 [zhulinyv/Auto-NovelAI-Refactor](https://github.com/zhulinyv/Auto-NovelAI-Refactor) 的 `danbooru_tags_full_zh.csv`（**GPL-3.0**，本项目按该许可使用并注明来源），标签体系与别名归 [Danbooru](https://danbooru.donmai.us/)；词库没有的长尾由 AI 机翻补齐，界面上单独标注，仅供参考。
