# 新增主站面板

**新业务面板默认用 Vue 3 单文件组件和 JavaScript。** 独立弹窗、抽屉、编辑器的操作区、可筛选列表都从这个目录开始。`submissions-ui` 沿用最早的投稿目录名，现由主站各业务共用。后台页面走 [admin-ui/src](../admin-ui/src/)，由后台独立构建。

先看功能属于谁。给现有面板加页签、子表单或确认步骤，优先在原组件树里扩展。需要单独打开、独立下载的业务界面，才加入口。首屏、瀑布流、灯箱和路由沿用原生模块。已有控件能处理的提示、简单确认直接复用。需要保留选区、输入法或撤销栈的输入框可以继续由浏览器管理。

## 先选一个相近的实现

| 场景 | 原生入口 | Vue 入口 | 值得沿用的做法 |
| --- | --- | --- | --- |
| 新建多步弹窗 | [账号](../site/assets/app/account-ui-dialog.js) | [mountAccount](src/account/entry.js) | 一个遮罩切换多页，关闭时取消请求和卸载，打开前核对会话 |
| 同一功能多个挂载点 | [收藏整理](../site/assets/app/favorites-panels.js) | [mountFavorites](src/favorites/entry.js) | 共享一次加载，各挂载点可独立取消，同一组件树接收新快照 |
| 表单需要打开就能输入 | [反馈](../site/assets/app/report.js) | [mountReport](src/report/entry.js) | 原生字段持续可用，Vue 接管校验、提交状态和进度，重试保留输入 |
| 已有页面局部增强 | [绘集](../site/assets/app/community-hub.js) | [mountHub](src/hub/entry.js) | Vue 更新筛选与头部，原生模块保管 URL、列表测量和滚动位置 |

其余入口按 [构建登记表](../admin-ui/build.mjs) 的 `entries` 和 `products` 查找。查跨模块状态和依赖时看[主站模块地图](../site/assets/app/MODULE_MAP.md)。

## 开始写组件前先找现成实现

- 账号和投稿的用户资料用 [Avatar.vue](src/Avatar.vue)。绘集的创作者数据结构见 [CreatorAvatar.vue](src/hub/CreatorAvatar.vue)。先检查已有组件能否接收当前数据。
- Vue 按钮可参考 [ActionButton.vue](src/account/ActionButton.vue)。原生按钮用 [setButtonBusy](../site/assets/app/ui-motion.js) 显示等待，调用方还要阻止重复提交。避免原生代码和 Vue 同时增删一个按钮的子节点。
- 原生单选菜单用 [createSelectMenu](../site/assets/app/select-menu.js)。动作菜单的方向键、Esc、Tab 和组字处理可参考 [bindRelayMenuKeys](../site/assets/app/tag-relay-action.js)。已有弹层内的确认步骤优先沿用该层，明确显示对象和取消动作。涉及覆盖与丢失范围时参考[备份确认](src/backup/Confirm.vue)。

## 接入一个独立面板

1. **分清状态归属。** 在 `site/assets/app/` 的业务模块接入打开动作，沿用已有数据源、访问检查、写入和跨页通知。Vue 组件负责表单、列表、校验、等待和错误状态。向组件提供当前可见的数据及动作回调。确需共用站内模块时，按现有 `@site/` 路径导入，让两边读到同一份状态。
2. **添加组件和挂载函数。** 在 `submissions-ui/src/` 下按功能建目录，放 `entry.js` 和 `.vue` 文件。导出命名的 `mount…` 函数，明确如何更新和释放视图。用 `createApp` 时保留 `unmount()`，用 `render` 时可传 `null` 清空。一起清理监听、计时器和订阅。
3. **登记编译结果。** 在 `admin-ui/build.mjs` 的主站 `entries` 登记入口名和源文件，在 `products` 登记生成文件名和挂载导出名。预编译器检查导出和共享的 `vue-runtime.js`，额外的产物或动态子包会使检查失败。专用 CSS 放在 `site/assets/` 下，沿用 [tokens.css](../site/assets/tokens.css) 和 [ui-kit.css](../site/assets/ui-kit.css)。
4. **接入按需加载。** 在用户打开时从原生入口调用 [loadVuePanel](../site/assets/app/vue-panel.js)。例如收藏整理使用 `loadVuePanel(() => import('../community/generated/favorites.js'))`。用静态可分析的路径，让打包器找到入口。组件和共享运行时并行请求，依据组件实际加载结果处理失败。普通法典首屏不静态引入 Vue、生成的组件或后台包。
5. **让样式和脚本一起准备。** 沿用 [lazy-styles.js](../site/assets/app/lazy-styles.js) 的 `loadStylesheet`。参照 `loadFavoritesLibraryStyles`，使用固定 id、字面量 `new URL('../favorites-library.css', import.meta.url)` 和对应的 `assets/favorites-library.css`。构建器据此生成 `panel-css` 指纹映射。展示等待结束时样式可能还在下载。重开时允许补拉，依赖完整样式的覆盖确认要等真实成功。
6. **核对使用范围。** 有离线需求时检查[本地版构建清单](../tools/build_local_edition.py)中的组件、依赖和在线功能替身，补[本地版用例](../tools/test_build_local_edition.py)。在线面板避免在离线版留下无效按钮。改了模块职责或依赖，同步更新模块地图。

## 在等待和失败时也能操作

- 弹窗先通过 [modal.js](../site/assets/app/modal.js) 配置带唯一 id 的遮罩和返回行为，再等下载。复用 `configureMask`、`openMask`、`closeMask` 和焦点管理。普通弹窗占一层历史，页内切换不叠加空层。若像[投稿入口](../site/assets/app/community-actions.js)那样先等按钮请求、再开窗，等待前记下导航版本，导航已变化就放弃开窗。嵌入式区域和停靠栏按实际交互处理。
- 同一入口共享在途请求。加载失败后清除失败的请求记录，提供原地重试和关闭。遇到版本不兼容交给 [toastLoadFailure](../site/assets/app/page-version.js) 提示用户先保留输入。重试成功后聚焦可见控件，关闭后回到有效入口。
- 菜单先处理 Esc，Tab 能到下一个可用控件。输入法组字时暂停快捷键。手机用点按确认和取消。浏览器前进时先复核业务对象，失效时放弃恢复。
- 会话在关窗、换号、撤权或切换目标时失效。发请求、异步结果落地和执行确认动作前分别核对当前对象、权限及版本。过期回调不能重开面板、抢焦点或改写新草稿。写入回执不确定时先读回核对，避免重复提交。

## 构建与验证

命令在仓库根目录执行。主站组件先预编译再合并。中间的后台命令只在改动后台、共用的 `admin-ui/build.mjs` 或依赖锁时需要。

```sh
node admin-ui/build.mjs --submissions
node admin-ui/build.mjs
node admin-ui/build-site.mjs
```

三条命令都支持追加 `--check` 做离线核对。预览读原生源码时，Vue 部分仍要先预编译。Pages 原样发布 `site/`，提交时带上源码、相应的 `generated/`、首页、`site/assets/dist.json` 和 `site/assets/dist/` 产物。

- 新增独立入口时，把入口加入[首屏检查](../tools/test_module_preload.mjs)、[打包检查](../tools/test_site_bundle.mjs)和[面板加载回归](panel-loading-smoke.pw.js)。运行 `python -B tools/run_project_checks.py --profile quick` 和 `node tools/test_site_bundle.mjs`。样式重试另测 `node tools/test_panel_styles.mjs`。再对照[工具台账](../tools/README.md)跑相关业务检查。
- 用 `node tools/community_hub_preview.mjs --admin --nsfw-zone --port 0` 启动本机演示库。用 Playwright CLI 打开终端给出的 `127.0.0.1` 首页，执行 `playwright-cli run-code --filename=submissions-ui/panel-loading-smoke.pw.js`。给预览命令追加 `--dist`，在新地址复验合并版。用演示数据验证写入，避免连到真实账号。
- 验收覆盖首次打开、再次打开、脚本或样式首请求失败、慢网中关闭、重试后输入、返回与前进、键盘和手机窄屏。涉及账号或受限内容时增加第二个标签页，在等待期间换号、变更分级或撤回内容，核对界面和实际写入结果。
