<script setup>
import { panelLanguage } from '../panel-language.js';

const { uiText } = panelLanguage('hub');
defineProps({ notice: Object });
</script>

<template>
  <div class="hub-notice" :hidden="!notice" :class="notice && 'is-' + notice.kind"
    :role="notice?.kind === 'unavailable' ? 'alert' : notice?.kind === 'partial' ? 'status' : null">
    <template v-if="notice?.kind === 'unavailable'">
      <div class="hub-state-emblem is-danger" aria-hidden="true">
        <svg class="ai-ico hub-state-ico" viewBox="0 0 24 24" aria-hidden="true">
          <path class="ic-tint" d="M6.8 18.5H17.4a3.8 3.8 0 0 0-.1-7.6 5.3 5.3 0 0 0-10.2-.2 4.1 4.1 0 0 0-.3 7.8Z"/>
          <path d="M9.5 5.7A5.3 5.3 0 0 1 17.3 10.5a3.8 3.8 0 0 1 3.3 6.1"/>
          <path d="M16.4 18.5H6.8a4.1 4.1 0 0 1-.5-8.15"/>
          <path d="m3.5 3.5 17 17"/>
        </svg>
      </div>
      <span class="hub-state-kicker"><i aria-hidden="true"></i>{{ uiText('社区绘集 · 暂不可用') }}</span>
      <h2 class="hub-state-title">{{ uiText('共创内容暂时无法加载') }}</h2>
      <p class="hub-state-desc">{{ notice.reason || uiText('共创内容暂时无法更新，请稍后重试。') }}</p>
      <p class="hub-state-hint">{{ uiText('可能是网络波动或共创服务短暂繁忙，其它常规法典仍可照常浏览。') }}</p>
      <div class="hub-state-actions">
        <button type="button" class="hub-primary hub-state-btn ui-press" data-hub-retry>
          <svg class="ai-ico hub-retry-ico" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.35-5.65"/>
            <path d="M20 4.5v4.8h-4.8"/>
          </svg><span>{{ uiText('重新加载') }}</span>
        </button>
        <button v-if="notice.canReturn" type="button" class="hub-chip hub-state-btn ui-press" data-hub-return-atlas>{{ uiText('返回法典库') }}</button>
      </div>
    </template>
    <template v-else-if="notice?.kind === 'partial'">
      <div class="hub-notice-copy">
        <span class="hub-notice-ico" aria-hidden="true">
          <svg class="ai-ico hub-warn-ico" viewBox="0 0 24 24" aria-hidden="true">
            <path class="ic-tint" d="M10.3 4.4 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z"/>
            <path d="M10.3 4.4 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z"/>
            <path d="M12 9.2v4.6"/>
            <circle class="ic-solid" cx="12" cy="17.1" r="1.15"/>
          </svg>
        </span>
        <div class="hub-notice-text"><strong>{{ uiText('部分共创内容暂未加载') }}</strong><span>{{ notice.reason }}</span></div>
      </div>
      <button type="button" class="hub-chip hub-notice-retry ui-press" data-hub-retry>
        <svg class="ai-ico hub-retry-ico" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 12a8 8 0 1 1-2.35-5.65"/>
          <path d="M20 4.5v4.8h-4.8"/>
        </svg><span>{{ uiText('重试') }}</span>
      </button>
    </template>
    <template v-else-if="notice?.kind === 'empty'">
      <div class="hub-state-emblem is-accent" aria-hidden="true">
        <svg class="ai-ico hub-state-ico" viewBox="0 0 24 24" aria-hidden="true">
          <rect class="ic-tint" x="3.5" y="4.5" width="17" height="15" rx="3"/>
          <rect x="3.5" y="4.5" width="17" height="15" rx="3"/>
          <circle cx="9" cy="10" r="1.6"/>
          <path d="m5 17.5 4.6-4.5a1.5 1.5 0 0 1 2.1 0l2.8 2.8"/>
          <path d="m13.5 14.8 1.5-1.5a1.5 1.5 0 0 1 2.1 0l2.4 2.4"/>
        </svg>
      </div>
      <h2 class="hub-state-title">{{ notice.adult ? uiText('NSFW 区还没有公开作品') : uiText('广场还没有公开作品') }}</h2>
      <p class="hub-state-desc">{{ notice.adult ? uiText('NSFW 区只收登录账号的投稿。') : uiText('还没有可展示的共创作品，欢迎分享你的第一组提示词与例图。') }}</p>
      <div class="hub-state-actions">
        <button type="button" class="hub-primary hub-state-btn ui-press" data-open-submit>{{ uiText('＋ 投第一组作品') }}</button>
      </div>
    </template>
  </div>
</template>
