import { isKorean, t, fillUi } from './ui-language.js';

// 仅处理账号、投稿接口的固定错误提示。未知提示保持原文，回复和输入不提供给本函数。
export function uiServiceMessage(message) {
  if (!isKorean() || typeof message !== 'string' || !message) return message;
  const fixed = t(message);
  if (fixed !== message) return fixed;
  const values = [];
  const key = message.replace(/\d+/g, number => '{' + (values.push(number) - 1) + '}');
  const text = t(key);
  return text === key ? message : fillUi(text, ...values);
}
