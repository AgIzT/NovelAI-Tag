<script setup>
import { ref, watch } from 'vue';

const props = defineProps({ view: Object });
const emit = defineEmits(['select', 'more', 'reload']);
const list = ref(null);
const more = ref(null);

// 自动续页与手动加载共用入口。离开分组、请求出错或卸载后不再追页。
watch([more, () => props.view.loading], ([target, loading], _, onCleanup) => {
  if (!target || loading || !('IntersectionObserver' in window)) return;
  let active = true;
  const observer = new IntersectionObserver(entries => {
    if (active && entries.some(entry => entry.isIntersecting)) emit('more');
  }, { root: list.value });
  observer.observe(target);
  onCleanup(() => { active = false; observer.disconnect(); });
}, { flush: 'post' });

// 只在选择变化时滚动列表，保存回执不会打断阅读，手机单栏也不滚动整页。
watch([list, () => props.view.item?.id], () => {
  const box = list.value;
  const row = box?.querySelector('.fb-row.on');
  if (!row || box.scrollHeight <= box.clientHeight) return;
  const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
  if (top < 0) box.scrollTop += top;
  else if (top + row.offsetHeight > box.clientHeight) box.scrollTop += top + row.offsetHeight - box.clientHeight;
}, { flush: 'post' });
</script>

<template>
  <section ref="list" class="card inbox-list" aria-label="反馈列表">
    <div v-if="!view.loaded && !view.rows.length && view.error" class="empty" role="alert">
      反馈没有读出来：{{ view.error }}
      <div class="more"><button class="btn" @click="emit('reload')">重新读取</button></div>
    </div>
    <div v-else-if="!view.loaded && !view.rows.length" class="empty" role="status">正在读取…</div>
    <template v-else>
      <div v-if="!view.rows.length && !view.nextCursor" class="empty">没有反馈。</div>
      <button v-for="row in view.rows" :key="row.id" class="fb-row" :data-fb="row.id"
              :class="{ on: row.id === view.item?.id }" :aria-pressed="row.id === view.item?.id"
              @click="emit('select', row.id)">
        <div class="top">
          <span class="chip" :class="{ 'accent dot': row.stage === 'unread' }">{{ view.progress[row.stage][0] }}</span>
          {{ row.label }}<time>{{ row.time }}</time>
        </div>
        <p>{{ row.description }}</p>
        <small v-if="row.context?.entry?.title">{{ row.context.codex?.title }} › {{ row.context.entry.title }}</small>
      </button>
      <div v-if="view.error" class="more">
        <span class="muted" role="alert">没有加载出来：{{ view.error }}</span>
        <button class="btn" @click="emit('reload')">重试</button>
      </div>
      <div v-else-if="!view.loaded && view.loading" class="more muted" role="status">正在读取其余反馈…</div>
      <div v-else-if="view.nextCursor" ref="more" class="more" data-fb-more>
        <span v-if="view.loading" class="muted" role="status">正在加载…</span>
        <button v-else class="btn" @click="emit('more')">加载更多</button>
      </div>
    </template>
  </section>
</template>
