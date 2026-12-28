/* 首屏数据预热：与主模块图并行，把 指针 → manifest → 启动 JSON → 首屏那本法典 先拉下来。
   init() 要等 80 多个模块全部下完才开始取数据，慢线路上这段串行等待实测有数秒到十几秒；
   这里只依赖 data-source.js 和两个零依赖小模块，以 async 模块独立执行。应用之后读同一批对象时
   认领已经在飞的请求（data-source.js 的 prewarmDataFiles / loadObjectBytes），不重复下载、照常校验。
   拿不准的情况一律不预热，任何失败都静默放弃，应用照旧自己取。 */
import { prewarmDataFiles } from './data-source.js';
import { STYLE_BOOK_ID, headDataPath, headFitsVisit, pickInitialCodex, requestedCodexFromLocation, waitForHead } from './app/initial-codex.js';
import { isBirthday, BIRTHDAY_CODEX_ID } from './app/birthday.js';
import { NSFW_STORAGE_KEY } from './app/state.js';

// 关于资料可与书目同时下载，但不阻塞入口绑定和首张卡。
const BOOTSTRAP_FILES = ['codexes.json', 'media.json', 'about.json'];

function stored(key) {
  try {
    return globalThis.localStorage?.getItem(key) || '';
  } catch {
    return '';
  }
}

const allowNsfw = () => stored(NSFW_STORAGE_KEY) === '1';

async function prewarmFirstScreen() {
  // 内联启动脚本只在可直连公网 R2 的正式域写出 pointerPath；本地版、localhost、Pages 预览都不预热
  const boot = globalThis.__atlasBoot;
  if (!boot) return;
  if (boot.config) await boot.config.catch(() => null);
  if (!boot.pointerPath) return;

  const started = await prewarmDataFiles(BOOTSTRAP_FILES);
  const index = started['codexes.json'];
  if (!index) return;
  const requested = requestedCodexFromLocation();
  if (requested === 'community') return; // 在线书在 bootstrap 后注册，预热静态书会浪费首屏带宽。
  const codexes = JSON.parse(new TextDecoder().decode(await index));
  const meta = pickInitialCodex({
    codexes,
    requested,
    birthdayId: isBirthday() ? BIRTHDAY_CODEX_ID : '',
    // 与 access.js 的 isCodexLocked 同一判断：成人书在未开分级时视为锁定
    isLocked: codex => Boolean(codex?.nsfw) && !allowNsfw(),
  });
  // 外部数据源的书走自己的地址，不在 release 里
  if (!meta?.id || meta.dataUrl) return;
  // 只给可以用开头出图的访问错峰。定位词条、恢复滚动等仍直接要整本。
  if (headFitsVisit(globalThis.location, globalThis.history?.state)) {
    const path = headDataPath(meta.id, stored('fadian-artist-division'));
    const head = (await prewarmDataFiles([path]))[path];
    if (head) {
      // 普通错误仍预热整本。用户已切书取消了开头，就不用预热旧书。
      await waitForHead(head.catch(error => {
        if (error?.name === 'AbortError') throw error;
        return null;
      }));
      // HTTP/2 下 low 仍会分走入口脚本的带宽。主程序开始执行就放行，不必等首图。
      // 两个模块谁先到都可以。主程序加载异常时也不能无限占着预热任务。
      if (!boot.mainReady) {
        await waitForHead(new Promise(resolve => { boot.resumePrewarm = resolve; }), 3600);
        delete boot.resumePrewarm;
      }
      await prewarmDataFiles([`${meta.id}.json`, ...(meta.id === STYLE_BOOK_ID ? ['artist_styles.json'] : [])], { priority: 'low' });
      return;
    }
  }
  await prewarmDataFiles([`${meta.id}.json`]);
}

prewarmFirstScreen().catch(() => {});
