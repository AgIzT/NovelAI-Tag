<script setup>
import { computed, ref } from 'vue';
import { D } from '../state.js';
import Icon from '../shared/Icon.vue';
import { test, evidence, testState, inProgress, testLabel, purposes, eligible, usage, provider, channel } from './models.js';

const props=defineProps({item:Object,task:String,locked:Boolean});
const choice=ref('');
const options=computed(()=>Object.keys(purposes).filter(k=>k==='text'||eligible(props.item,k)));
const key=computed(()=>props.task || (options.value.includes(choice.value)?choice.value:
  usage(props.item.id).find(k=>options.value.includes(k)) || options.value.find(k=>k!=='text') || 'text'));
const relay=computed(()=>provider(channel(props.item.channel),key.value));
const online=computed(()=>D.modelManager.data.nodes.some(n=>n.role===relay.value?.role && n.online));
const pending=computed(()=>testState(props.item,key.value));
const last=computed(()=>evidence(props.item,key.value));
const busy=computed(()=>inProgress(last.value)||!!pending.value&&!pending.value.error);
const message=computed(()=>{
  if(busy.value)return '测试中…';
  if(pending.value?.error)return pending.value.error;
  if(!online.value)return '服务离线';
  const p=last.value;
  if(!p)return '';
  return testLabel(p)+(p.state==='done'&&p.elapsed!=null?' · '+p.elapsed+' ms':'');
});
</script>

<template>
  <div class="mm-probe" v-if="item.enabled && relay">
    <span class="mm-result" role="status" aria-live="polite" :class="{running:busy,pass:online&&!pending&&last?.code==='ok',fail:!busy&&message&&(!online||pending||last?.code!=='ok')}"
      :title="last?.finished_at&&!pending?new Date(last.finished_at).toLocaleString()+' · '+(last.actual||item.code):''">{{ message }}</span>
    <select v-if="!task" class="select" :value="key" :disabled="busy" @change="choice=$event.target.value" :aria-label="'测试用途 '+item.label">
      <option v-for="k in options" :key="k" :value="k">{{ purposes[k] }}</option>
    </select>
    <button class="btn sm mm-test" :disabled="locked || busy || !online" :title="'测试'+purposes[key]+'，只发送固定样例'" @click="test(item,key)">
      <Icon name="ping"/>{{ pending?.error && pending?.uncertain?'重试':'测试' }}
    </button>
  </div>
</template>
