<script setup>
import { computed } from 'vue';
import { open,priceInfo } from './models.js';

const props=defineProps({item:Object,locked:Boolean});
const price=computed(()=>priceInfo(props.item));
</script>

<template>
  <div v-if="price" class="mm-price">
    <button v-if="price.editable" class="btn sm ghost" :disabled="locked" @click="open('price',{form:item})">
      {{ price.rates?'修改单价':'设置单价' }}
    </button>
    <span v-if="price.rates">输入 ${{ price.rates[0] }} · 输出 ${{ price.rates[1] }} / 百万 token</span>
    <span v-else-if="!price.editable">{{ price.missing?'等待翻译服务更新':'已使用渠道单价' }}</span>
  </div>
</template>
