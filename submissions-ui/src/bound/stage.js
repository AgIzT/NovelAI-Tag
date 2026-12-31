import { createFace, drawBack, drawFront, FlatFace, H, isAuthor, loadCardFonts, W } from '@site/app/bound-card.js';

const TILT = 13;
const ease = x => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
const settle = () => new Promise(done => setTimeout(done));
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('motion-off');

// 一张能晃、能翻面的卡。贴图分步画，中间让出主线程，入站时不卡住瀑布流。
export function createStage(slot, button, card, width) {
  const dark = isAuthor(card), calm = still();
  const ratio = Math.min(2.5, Math.max(1.5, devicePixelRatio || 1));
  const pixels = Math.round(Math.min(1100, width * ratio));
  // 贴图按卡面实际像素选档，手机不必画 1.5 倍的大图。
  const scale = pixels > 1000 ? 1.5 : pixels > 700 ? 1.2 : 1;
  const sides = { front: { back: 0 }, back: { back: 1 } };
  let ready, played = false, frame = 0, born = 0, rest = 200, refresh = false, open = 0, gold = 0, spin = 0, spinTo = 0, held = false, dead = false;
  let tilt = [0, 0], aim = [0, 0];

  function mount(side, transform) {
    const canvas = document.createElement('canvas');
    canvas.width = pixels; canvas.height = Math.round(pixels * H / W);
    canvas.style.transform = transform;
    button.append(canvas);
    side.face = createFace(canvas);
    watch(side);
  }
  // 手机切到后台时可能收走显卡资源，换成平面卡，不留一块空白。
  function watch(side) {
    side.face.canvas.addEventListener('webglcontextlost', () => {
      if (dead) return;
      const canvas = side.face.canvas.cloneNode();
      side.face.canvas.replaceWith(canvas);
      side.face = new FlatFace(canvas);
      if (side.drawn) { side.drawn = false; draw(side); }
      if (calm) paint();
    });
  }
  function draw(side) {
    if (side.drawn) return;
    side.drawn = true;
    side.face.load((side.back ? drawBack : drawFront)(card, scale));
  }

  // 字体晚到时重画一遍。等展开动画走完，不在途中卡一下。
  function redraw() {
    refresh = false;
    for (const side of [sides.front, sides.back]) if (side.drawn) { side.drawn = false; draw(side); }
    if (calm) paint();
  }

  function paint() {
    const [x, y] = tilt, angle = spin * Math.PI / 180, turn = Math.sin(angle) * .8;
    button.style.transform = `rotateX(${-y * TILT}deg) rotateY(${x * TILT + spin}deg)`;
    const side = Math.cos(angle) < 0 ? sides.back : sides.front;
    draw(side);
    side.face.render({ dark, open, gold, back: side.back, tilt: [x * .5 + (side.back ? -turn : turn), y * .5] });
  }
  function tick(now) {
    if (born) {
      const seconds = (now - born) / 1000;
      open = ease(seconds / 2.6); gold = ease((seconds - 1.5) / 1.1);
      // 展开结束再画背面，动画途中不插大块绘制。
      if (seconds > 2.7) { open = gold = 1; born = 0; setTimeout(() => { if (!dead) draw(sides.back); }, rest); }
    }
    if (refresh && !born) redraw();
    if (!held) aim = [Math.sin(now / 2300) * .42, Math.cos(now / 3100) * .3];
    tilt = tilt.map((value, i) => value + (aim[i] - value) * (held ? .16 : .05));
    spin += (spinTo - spin) * .11;
    paint();
    frame = requestAnimationFrame(tick);
  }

  const move = event => {
    const box = slot.getBoundingClientRect();
    held = true;
    aim = [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height]
      .map(value => Math.max(-1, Math.min(1, value * 2 - 1)));
  };
  const leave = () => { held = false; };
  if (!calm) {
    slot.addEventListener('pointermove', move);
    for (const type of ['pointerleave', 'pointercancel']) slot.addEventListener(type, leave);
  }

  async function build() {
    const { late } = await loadCardFonts(card.name);
    late?.then(() => { if (dead) return; if (calm) redraw(); else refresh = true; });
    if (dead) return;
    mount(sides.front, 'translateZ(2.6px)');
    mount(sides.back, 'rotateY(180deg) translateZ(2.6px)');
    await settle();
    if (dead) return;
    draw(sides.front);
    await settle();
  }

  const isBack = () => spinTo / 180 % 2 === 1;
  return {
    prepare: () => ready ||= build(),
    // 第一次从头展开，换回来时接着放。wait 让第二张晚一点起，idle 是展开后隔多久画背面。
    play({ wait = 0, idle = 200 } = {}) {
      if (dead) return;
      if (calm) { open = gold = 1; paint(); return; }
      if (!played) { played = true; rest = idle; born = performance.now() + 120 + wait; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    },
    pause() { cancelAnimationFrame(frame); },
    isBack,
    flip(to = !isBack()) {
      if (to === isBack()) return;
      spinTo += 180;
      if (calm) { spin = spinTo; paint(); }
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(frame);
      slot.removeEventListener('pointermove', move);
      for (const type of ['pointerleave', 'pointercancel']) slot.removeEventListener(type, leave);
      for (const side of [sides.front, sides.back]) side.face?.release();
    },
  };
}
