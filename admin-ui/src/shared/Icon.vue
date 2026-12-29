<script>
// 后台常用的线性图标。由外层控件提供名称。
const paths = {
  models: 'M3 7l9-5 9 5-9 5zM3 7v10l9 5 9-5V7M12 12v10',
  shield: 'M12 3l8 3v6q0 6-8 10-8-4-8-10V6zM9 12l2 2 4-5',
  tag: 'M3 4h9l9 9-8 8-10-10zM8 8h.1',
  translate: 'M3 5h13M9 3v2M6 9q1 5 7 7M13 6q-1 6-10 11M13 21l4-11 4 11M14 18h6',
  ping: 'M2 12h5l3-8 4 16 3-8h5',
  up: 'M12 19V5M5 12l7-7 7 7',
  down: 'M12 5v14M5 12l7 7 7-7',
  overview: 'M3 4a1 1 0 0 1 1-1h6v10H3zM14 3h6a1 1 0 0 1 1 1v4h-7zM3 17h7v4H4a1 1 0 0 1-1-1zM14 12h7v8a1 1 0 0 1-1 1h-6z',
  review: 'M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 3h8v4H8zM8.5 13.5l2.5 2.6 5-5.2',
  ai: 'M6 7h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM12 7V3m-2 0h4M8.5 12v2M15.5 12v2M1 12v3m22-3v3',
  feedback: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-6 4v-4.8A3 3 0 0 1 3 15V7a3 3 0 0 1 3-3Zm1 6h10M7 14h6',
  accounts: 'M10 4a4 4 0 1 0 0 8 4 4 0 1 0 0-8ZM3 21a7 6 0 0 1 14 0M17 4.5a4 4 0 0 1 0 7M19 15a6 6 0 0 1 3 5',
  star: 'M12 2.4 15 8.6l6.8 1-4.9 4.8 1.15 6.8L12 18l-6.05 3.2 1.15-6.8-4.9-4.8 6.8-1z',
  settings: 'M4 6h6M16 6h4M4 12h1m6 0h9M4 18h8m6 0h2M10 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM5 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm7 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
  external: 'M14 3h7v7M21 3 10 14M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  theme: 'M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10Z',
  sun: 'M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  keys: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M9 15h6',
  logout: 'M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5',
  panel: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16',
  menu: 'M3 6h18M3 12h18M3 18h18',
  search: 'M3 10.5a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0ZM16 16l5 5',
  close: 'm6 6 12 12M6 18 18 6',
  prev: 'm15 5-7 7 7 7',
  next: 'm9 5 7 7-7 7',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  check: 'm4 12 5 5L20 6',
  image: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM3 16l5-5 4 4 5-6 4 5M8 7h.1',
  images: 'M7 3h14v14H7zM3 7v14h14M7 14l5-5 3 3 2-2 4 4',
  heart: 'M12 21C9 18 2 14 2 8.5 2 3 9 1.5 12 6c3-4.5 10-3 10 2.5C22 14 15 18 12 21Z',
  large: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  small: 'M3 3h4v4H3zM10 3h4v4h-4zM17 3h4v4h-4zM3 10h4v4H3zM10 10h4v4h-4zM17 10h4v4h-4zM3 17h4v4H3zM10 17h4v4h-4zM17 17h4v4h-4z',
  topic: 'M3 8h5l12-5v16L8 14H3zM8 8v6m-3 0 1.5 7h4L9 15',
  undo: 'M9 4 3 10l6 6m-6-6h11a7 7 0 0 1 7 7v2',
  plus: 'M4 12h16M12 4v16',
  minus: 'M4 12h16',
};
</script>

<script setup>
defineProps({ name: String });
</script>

<template>
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path :d="paths[name]" /></svg>
</template>
