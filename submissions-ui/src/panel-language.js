import { t, uiMsg, fillUi, hasUiGroup } from '../../site/assets/app/ui-language.js';

// Vue 挂载前已等到本面板的语言包或回退。整个确认面板沿用同一种语言，
// 即便“删除”“取消”已在基础包里，也不会把它们混进缺少风险说明的中文确认框。
const original = { uiText: key => key, uiMsg: fillUi };
const translated = { uiText: t, uiMsg };
export function panelLanguage(group) {
  return hasUiGroup(group) ? translated : original;
}
