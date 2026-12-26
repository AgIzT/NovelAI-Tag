import { animateUi, cancelUiMotion } from '@site/app/ui-motion.js';
import { prefersReducedMotion } from '@site/app/utils.js';

function rowsIn(view) {
  return [...view.querySelectorAll('li')].filter(row => !row.inert);
}

function snapshotBlockingList(list, rows) {
  const origin = list.getBoundingClientRect();
  return new Map(rows.map(row => {
    const rect = row.getBoundingClientRect();
    return [row, {
      left: rect.left - origin.left, top: rect.top - origin.top,
      width: rect.width, height: rect.height, opacity: Number(getComputedStyle(row).opacity),
    }];
  }));
}

function moveRows(list, rows, snapshots, motions) {
  const origin = list.getBoundingClientRect();
  const positions = rows.map(row => row.getBoundingClientRect());
  rows.forEach((row, index) => {
    const before = snapshots.get(row);
    const x = before ? before.left - (positions[index].left - origin.left) : 0;
    const y = before ? before.top - (positions[index].top - origin.top) : 4;
    if (!before || Math.abs(x) > .5 || Math.abs(y) > .5 || before.opacity < .99) {
      const animation = animateUi(row, [
        { opacity: before?.opacity ?? 0, translate: `${x}px ${y}px` },
        { opacity: 1, translate: '0 0' },
      ]);
      if (animation) motions.set(row, animation);
    }
  });
}

// Vue 按 key 更新真实清单。只为离场动画临时放回已卸载的行，下一次更新前收回。
export function createManagerMotion(mask, views) {
  const shell = mask.querySelector('.blocking-views');
  const exitingRows = new Map();
  let finishManagerMotion;

  function settle() {
    finishManagerMotion?.();
    for (const finish of [...exitingRows.values()]) finish();
  }

  function leaveBlockingRow(list, row, snapshot) {
    row.inert = true;
    row.setAttribute('aria-hidden', 'true');
    row.dataset.blockingExit = '';
    const button = row.querySelector('button');
    button.disabled = true;
    button.tabIndex = -1;
    delete button.dataset.removeWord;
    delete button.dataset.restoreEntry;
    if (!snapshot?.width || !snapshot.height) { row.remove(); return; }
    // 残影留在清单内离流；业务与焦点立即前进，不再保留能误触的删除入口。
    Object.assign(row.style, {
      position: 'absolute', left: `${snapshot.left}px`, top: `${snapshot.top}px`,
      width: `${snapshot.width}px`, height: `${snapshot.height}px`, maxWidth: 'none',
      margin: '0', boxSizing: 'border-box', pointerEvents: 'none',
    });
    list.append(row);
    const animation = animateUi(row, [
      { opacity: snapshot.opacity, translate: '0 0', scale: '1' },
      { opacity: 0, translate: '0 -4px', scale: '.97' },
    ], { duration: 160 });
    if (!animation) { row.remove(); return; }
    let timer;
    const finish = () => {
      if (exitingRows.get(row) !== finish) return;
      exitingRows.delete(row);
      clearTimeout(timer);
      cancelUiMotion(row);
      row.remove();
    };
    exitingRows.set(row, finish);
    timer = setTimeout(finish, 240);
    animation.finished.then(finish, finish);
  }

  function animateManagerChange(previousTab, currentTab, { oldHeight, oldOpacity, oldTranslate, motions }) {
    const previous = views[previousTab];
    const next = views[currentTab];
    const changedTab = previous !== next;
    const newHeight = shell.getBoundingClientRect().height;
    const shellStyle = shell.style.cssText;
    const previousStyle = previous.style.cssText;
    let timer;
    const finish = () => {
      if (finishManagerMotion !== finish) return;
      finishManagerMotion = null;
      clearTimeout(timer);
      for (const element of motions.keys()) cancelUiMotion(element);
      if (changedTab) previous.hidden = true;
      previous.style.cssText = previousStyle;
      shell.style.cssText = shellStyle;
    };
    finishManagerMotion = finish;
    const play = (element, frames, options) => {
      const animation = animateUi(element, frames, options);
      if (animation) motions.set(element, animation);
      return animation;
    };
    if (changedTab) {
      const direction = currentTab === 'entries' ? 1 : -1;
      previous.hidden = false;
      Object.assign(previous.style, { position: 'absolute', inset: '0 0 auto', pointerEvents: 'none' });
      const outgoing = play(previous, [
        { opacity: oldOpacity, translate: oldTranslate }, { opacity: 0, translate: `${-direction * 8}px 0` },
      ], { duration: 150, easing: 'ease-out' });
      play(next, [{ opacity: 0, translate: `${direction * 10}px 0` }, { opacity: 1, translate: '0 0' }]);
      outgoing?.finished.then(() => { if (finishManagerMotion === finish) previous.hidden = true; }, () => {});
    }
    if (Math.abs(oldHeight - newHeight) > .5) {
      play(shell, [{ height: `${oldHeight}px` }, { height: `${newHeight}px` }]);
    }
    if (!motions.size) { finish(); return; }
    shell.style.overflow = 'clip';
    timer = setTimeout(finish, 320);
    Promise.allSettled([...motions.values()].map(animation => animation.finished)).then(finish);
  }

  function change(previousTab, currentTab, motion, patch) {
    if (!motion || mask.hidden || !mask.classList.contains('show')) {
      settle();
      patch();
      return;
    }
    const same = previousTab === currentTab;
    const previous = views[previousTab];
    const list = previous.querySelector('ul');
    const focused = document.activeElement;
    const rows = same ? rowsIn(previous) : [];
    const index = rows.findIndex(row => row.contains(focused));
    const animate = !prefersReducedMotion() && !document.documentElement.classList.contains('motion-off');
    // 快切时要先取画面中的当前值，再结清旧轮。坐标相对清单，排除居中弹窗自身位移。
    const snapshots = animate && same ? snapshotBlockingList(list, rows) : null;
    const frame = animate && {
      oldHeight: shell.getBoundingClientRect().height,
      oldOpacity: getComputedStyle(previous).opacity,
      oldTranslate: getComputedStyle(previous).translate,
      motions: new Map(),
    };
    settle();
    patch();
    const retained = same ? rowsIn(previous) : [];
    if (snapshots) {
      for (const row of rows) {
        if (!row.isConnected) leaveBlockingRow(list, row, snapshots.get(row));
      }
      moveRows(list, retained, snapshots, frame.motions);
    }
    if (frame) animateManagerChange(previousTab, currentTab, frame);
    if (index >= 0) {
      const target = focused.isConnected && !focused.closest('[inert]') ? focused
        : retained[Math.min(index, retained.length - 1)]?.querySelector('button')
          || mask.querySelector(currentTab === 'words' ? '#blockingWordInput' : '#blockingEntriesTab');
      if (document.activeElement !== target) target.focus({ preventScroll: true });
    }
  }

  return { settle, change };
}
