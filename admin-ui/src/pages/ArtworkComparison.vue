<script setup>
import { computed } from 'vue';
import Photo from '../shared/Photo.vue';
import { promptsFor } from './parts.js';

const props = defineProps({ item: Object });
const versions = computed(() => [props.item, props.item.amendment.artwork].map(version => ({
  ...version, images: version.images.map((image, index) => ({ ...image, prompts: promptsFor(version, index) })),
})));
</script>

<template>
  <div class="amend-images">
    <section v-for="(version, side) in versions" :key="side">
      <b>{{ side ? '修改后' : '公开中' }} · {{ version.images.length }} 张</b>
      <details v-for="(image, i) in version.images" :key="i" :open="i === 0">
        <summary>图 {{ i + 1 }} {{ i === version.coverIndex ? '· 封面' : '' }}
          {{ side && !item.images.some(old => old.file === image.file) ? '· 新图' : '' }}
          {{ image.model || '未指定模型' }}</summary>
        <Photo :image="image" />
        <p><b>正向　</b>{{ image.prompts.prompt }}</p>
        <p v-if="image.prompts.negative"><b>负面　</b>{{ image.prompts.negative }}</p>
        <p v-for="(role, index) in image.prompts.characters" :key="index">
          <b>{{ role.label || '角色 ' + (index + 1) }}　</b>{{ role.prompt }}
          <template v-if="role.negative"><br>负面　{{ role.negative }}</template>
        </p>
      </details>
    </section>
  </div>
</template>
