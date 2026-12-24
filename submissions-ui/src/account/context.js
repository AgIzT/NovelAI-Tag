import { inject, onScopeDispose, ref } from 'vue';

export function useAccount() {
  return inject('account');
}

export function isAccountPreview() {
  return ['localhost', '127.0.0.1'].includes(location.hostname)
    && Boolean(document.querySelector('meta[name="atlas-preview-accounts"][content="production"]'));
}

// 计时以实际截止时刻为准，手机切到邮箱再回来不多等。
export function useCountdown() {
  const left = ref(0);
  let timer;
  function stop() {
    clearInterval(timer);
    left.value = 0;
  }
  function start(seconds = 60) {
    stop();
    const until = Date.now() + Math.max(1, seconds) * 1000;
    const tick = () => {
      left.value = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      if (!left.value) stop();
    };
    timer = setInterval(tick, 500);
    tick();
  }
  onScopeDispose(stop);
  return { left, start, stop };
}
