// 同一张表用于地址栏、标题、数据加载和组件切换。各页都共用一个 Vue 应用。
import overview from './pages/overview.js';
import review from './pages/review.js';
import feedback from './pages/feedback.js';
import settings from './pages/settings.js';
import ai from './pages/ai-results.js';
import models from './pages/models.js';
import accounts from './pages/accounts.js';
import plaza from './pages/plaza.js';
import Overview from './pages/Overview.vue';
import Review from './pages/Review.vue';
import FeedbackInbox from './feedback/FeedbackInbox.vue';
import Settings from './pages/Settings.vue';
import AiResults from './pages/AiResults.vue';
import Models from './pages/Models.vue';
import Translations from './pages/Translations.vue';
import translations from './pages/translations.js';
import Accounts from './pages/Accounts.vue';
import Plaza from './pages/Plaza.vue';

export const pages = {
  overview: { ...overview, component: Overview },
  review: { ...review, component: Review },
  ai: { ...ai, component: AiResults },
  models: { ...models, component: Models },
  translations: { ...translations, component: Translations },
  feedback: { ...feedback, component: FeedbackInbox },
  accounts: { ...accounts, component: Accounts },
  plaza: { ...plaza, component: Plaza },
  settings: { ...settings, component: Settings },
};

export const knownPage = name => Object.hasOwn(pages, name) ? name : 'overview';
export const route = () => knownPage(location.hash.slice(1));
