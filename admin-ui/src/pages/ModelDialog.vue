<script setup>
import { computed } from 'vue';
import { D } from '../state.js';
import Modal from '../shared/Modal.vue';
import { modules, purposes, roles, effortNames, changes, usage, channel, eligible, evidence, testLabel, confirm } from './models.js';

const s=computed(()=>D.modelManager);
const d=computed(()=>s.value.dialog);
const m=computed(()=>d.value.form);
const titles={edit:'模型设置',test:'测试模型',retire:'检查关联用途',enable:'启用模型',apply:'检查并应用配置',
  discard:'撤销模型草稿',restore:'恢复历史配置',calibrate:'确认校准',cancel:'撤销待确认版本',retry:'核对原请求'};
const labels={edit:'保存草稿',test:'开始测试',retire:'确认移出',enable:'确认启用',apply:'确认应用',discard:'撤销草稿',
  restore:'替换草稿',calibrate:'我已验证并批准',cancel:'确认撤销',retry:'沿用原编号重试'};
const report=computed(()=>s.value.data.probes.find(p=>p.id===d.value.opId));
const previous=computed(()=>d.value.kind==='test' && evidence(m.value,d.value.purpose));
const channels=computed(()=>s.value.data.channels.filter(c=>!d.value.key || c.scopes.includes(d.value.key)));
const replacements=k=>s.value.draft.models.filter(x=>x.id!==m.value.id && eligible(x,k));
const testCases={text:'必须回复本次指定的短标记。',review:'识别随机纯色色块并按约定格式返回。',adult:'只发送合成色块，验证专用看图渠道的输入和输出格式。',
  edit:'发送固定的风景说明，核对修改审的输出格式。',tags:'翻译两个短词，核对编号与中文。',sentence:'用两句固定样例验证编号、否定和上下文。'};
function close(){if(!s.value.busy)s.value.dialog=null;}
function useSeed(){Object.assign(m.value,channel(m.value.channel).seed);}
</script>

<template>
  <Modal id="modelDialog" class="mm-dialog" :title="titles[d.kind]" :busy="s.busy" @close="close">
    <div class="dlg-body stack">
      <template v-if="d.kind==='edit'">
        <label class="field">渠道
          <select class="select" v-model="m.channel" @change="useSeed">
            <option v-for="c in channels" :value="c.id" :key="c.id">{{ c.name }} · {{ roles[c.role] }}</option>
          </select>
        </label>
        <label class="field">上游模型 ID
          <input class="input" v-model="m.code" maxlength="80" list="aiNames" autocomplete="off" spellcheck="false" />
          <datalist id="aiNames"><option v-for="name in channel(m.channel)?.models" :key="name" :value="name"/></datalist>
          <small>可选已登记的型号，也可直接填写模型 ID。请勿粘贴地址或密钥。</small>
          <small v-if="channel(m.channel)?.priced && !channel(m.channel).priced.includes(m.code)" class="note amber">该型号尚无单价，可以先保存和测试。加入翻译顺序前请在「管理模型渠道」登记价格。</small>
        </label>
        <label class="field">显示名称<input class="input" v-model="m.label" maxlength="40" autofocus autocomplete="off" placeholder="例如 文字审核备用"/></label>
        <label class="field">思考强度<select class="select" v-model="m.effort"><option v-for="(name,k) in effortNames" :key="k" :value="k">{{ name }}</option></select></label>
        <label class="check" v-if="d.key"><input type="checkbox" v-model="d.join"/>加入「{{ modules[d.key][0] }}」的末尾</label>
        <small v-if="d.existing && usage(m.id).length">这次编辑会影响 {{ usage(m.id).map(k=>modules[k][0]).join('、') }}。仅想调整一项时可新增模型。</small>
      </template>
      <template v-else-if="d.kind==='test'">
        <div><strong>{{ m.label }} · {{ channel(m.channel)?.name }}</strong><small>{{ m.code }} · 思考强度 {{ effortNames[m.effort] }}</small></div>
        <label class="field">测试能力
          <select class="select" v-model="d.purpose" :disabled="d.sent || s.busy">
            <option v-for="k in ['text',...(channel(m.channel)?.scopes||[])]" :key="k" :disabled="k==='adult'&&/gemini/i.test(m.code)" :value="k">{{ purposes[k] }}</option>
          </select>
        </label>
        <div class="note plain">{{ testCases[d.purpose] }}仅测试当前模型，不切换备用。{{ s.data.demo?'本机模拟测试不会产生费用。':'执行服务将实际请求供应商一次，可能产生少量费用。' }}</div>
        <div role="status" v-if="d.sent || previous">
          <b>{{ d.sent?'本次测试':'上次测试' }} · {{ d.sent&&!report?'等待确认':testLabel(report || previous) }}</b>
          <small v-if="(report || previous)?.finished_at">上游报告型号 {{ (report || previous)?.actual || '未知' }} · {{ (report || previous).elapsed ?? '—' }} ms</small>
          <small v-if="d.sent">关闭后仍可在「测试与变更」查看。测试通过不自动取得审核校准资格。</small>
        </div>
      </template>
      <template v-else-if="d.kind==='retire'">
        <div>将{{ d.drop?'删除':'停用' }}「{{ m.label }}」。只修改草稿，既有审核记录和译文保留。</div>
        <div v-for="k of usage(m.id)" :key="k">
          <label v-if="s.draft.order[k].length===1" class="field">{{ modules[k][0] }} · 请指定替代模型
            <select v-if="replacements(k).length" class="select" v-model="d.replace[k]"><option v-for="x of replacements(k)" :key="x.id" :value="x.id">{{ x.label }}</option></select>
            <small v-else>暂时没有合适的替代，请先添加。</small>
          </label>
          <span v-else>{{ modules[k][0] }} · 其余模型按原次序前移</span>
        </div>
      </template>
      <template v-else-if="d.kind==='apply'">
        <div class="note plain">基于 v{{ s.base.version }} 提交，预检期间仍用原配置。请核对渠道和所有受影响的用途。</div>
        <div v-if="d.takeover?.length">确认采用下列{{ roles[d.takeover[0]] }}配置。服务按用途独立选取模型。</div>
        <div v-for="line in changes(s)" :key="line">{{ line }}</div>
        <div v-for="(list,k) in s.draft.order" :key="k"><b>{{ modules[k][0] }}</b>
          <small>{{ list.map(id=>s.draft.models.find(x=>x.id===id)?.label).join(' → ') || '未配置' }}</small>
        </div>
      </template>
      <template v-else-if="d.kind==='calibrate'">
        <div>{{ d.item.spec.label }} · {{ purposes[d.item.purpose] }} · {{ d.item.spec.code }}</div>
        <div class="note amber">此操作仅记录人工确认，不运行校准。请先按机审维护流程核对固定样本和对应分区的规则。其他用途仍须分别确认。</div>
      </template>
      <template v-else-if="d.kind==='enable'">启用「{{ m.label }}」后，还需要加入对应的调用顺序。</template>
      <template v-else-if="d.kind==='cancel'">取消服务器尚未确认的配置，不改变当前生效版本。</template>
      <template v-else-if="d.kind==='discard'">放弃这次所有未应用的变更，重新载入当前配置。</template>
      <template v-else-if="d.kind==='restore'">用 v{{ d.version.version }} 替换当前模型草稿，重新核对后才能应用。不会恢复被撤销的凭据。</template>
      <template v-else>将使用同一操作编号核对结果。若上次请求未送达，将继续提交。</template>
      <div v-if="d.error" role="alert" class="note amber">{{ d.error }}</div>
    </div>
    <template #footer>
      <button class="btn" :disabled="s.busy" @click="close">{{ d.sent?'完成':'取消' }}</button>
      <button v-if="!d.sent" class="btn" :class="['retire','discard','cancel'].includes(d.kind)?'danger':'primary'"
              :disabled="s.busy || (d.kind==='apply' && s.stale)" @click="confirm">{{ s.busy?'正在提交…':labels[d.kind] }}</button>
    </template>
  </Modal>
</template>
