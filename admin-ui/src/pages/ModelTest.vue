<script setup>
import { computed } from 'vue';
import { D } from '../state.js';
import Icon from '../shared/Icon.vue';
import { test, evidence, testState, inProgress, testLabel, purposes, provider, channel } from './models.js';

const props=defineProps({item:Object,task:String,locked:Boolean});
const key=computed(()=>props.task || 'text');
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
    <button class="btn sm mm-test" :disabled="locked || busy || !online" :title="'测试'+purposes[key]+'，只发送固定样例'" @click="test(item,key)">
      <Icon name="ping"/>{{ pending?.error && pending?.uncertain?'重试':task?'验证审核':'测试' }}
    </button>
  </div>
</template>
