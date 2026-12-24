import { createApp, shallowRef } from 'vue';
import Login from './Login.vue';
import Privacy from './Privacy.vue';
import Account from './Account.vue';
import Merge from './Merge.vue';
import Snapshot from './Snapshot.vue';
import Profile from './Profile.vue';
import LogoutGuard from './LogoutGuard.vue';

const pages = {
  login: Login, privacy: Privacy, account: Account, merge: Merge,
  snapshot: Snapshot, profile: Profile, logout: LogoutGuard,
};

// 只有弹窗在 Vue 内。账号、同步和投稿始终由主站持有，视图只订阅快照。
export function mountAccount(panel, screen, props, bridge) {
  const model = shallowRef(bridge.read());
  const app = createApp(pages[screen], props);
  app.provide('account', { ...bridge, model });
  app.mount(panel);
  return {
    refresh() { model.value = bridge.read(); },
    unmount() { app.unmount(); },
  };
}
