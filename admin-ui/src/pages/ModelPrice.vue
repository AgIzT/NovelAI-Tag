<script setup>
import { computed } from 'vue';
import { open,priceInfo } from './models.js';

const props=defineProps({item:Object,locked:Boolean});
const price=computed(()=>priceInfo(props.item));
</script>

<template>
  <div v-if="price" class="mm-price">
    <button v-if="price.editable" class="mm-price-link" :disabled="locked" @click="open('price',{form:item})" :title="price.rates?'修改单价 · 输入和输出每百万 token 美元价':'选填，留空只统计 token'">
      {{ price.rates?'$'+price.rates[0]+' / $'+price.rates[1]:'设置单价' }}
    </button>
    <span v-else>{{ price.missing?'仅记用量':'渠道默认' }}</span>
  </div>
  <span v-else>—</span>
</template>
