import { loadStylesheet } from '../app/lazy-styles.js';

// 两个弹窗共用同一份历史记录。旧标签页可能已加载不导出这个键的 owner-records.js。
export const COMMUNITY_SUBMISSIONS_KEY = 'fadian-community-submissions-v1';

export function loadDialogStyles() {
  return loadStylesheet('communityDialogStyles', new URL('../community-composer.css', import.meta.url).href, 'assets/community-composer.css');
}
