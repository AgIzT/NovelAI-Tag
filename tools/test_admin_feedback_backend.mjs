import assert from 'node:assert/strict';

import { onRequestGet as getFeedback } from '../functions/api/admin/feedback.js';
import { onRequestPost as updateFeedback } from '../functions/api/admin/feedback-decide.js';
import { onRequestPost as deleteFeedback } from '../functions/api/admin/feedback-delete.js';
import { onRequestPost as submitFeedback } from '../functions/api/feedback.js';
import { onRequestGet as getPublicFeedback } from '../functions/api/feedback-public.js';
import {
  FEEDBACK_PROGRESS as BACKEND_FEEDBACK_PROGRESS,
  feedbackStatusForProgress,
} from '../functions/_feedback.js';
import {
  FEEDBACK_PROGRESS as FRONTEND_FEEDBACK_PROGRESS,
} from '../site/assets/app/feedback-progress.js';
import { renderFeedbackDetail } from '../site/assets/admin/editor.js';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { requireRecordIndex } from '../functions/_record-index.js';

const bucket = new MemoryR2();
const env = {
  STRINGS_BUCKET: bucket,
  ADMIN_TOKEN: 'test-token',
};

const EXPECTED_PROGRESS_BUCKETS = {
  unread: 'pending',
  accepted: 'pending',
  investigating: 'pending',
  in_progress: 'pending',
  verifying: 'pending',
  deferred: 'pending',
  completed: 'resolved',
  declined: 'ignored',
};
assert.deepEqual(
  Object.keys(FRONTEND_FEEDBACK_PROGRESS),
  Object.keys(BACKEND_FEEDBACK_PROGRESS),
  '前后端展示进度枚举必须一致',
);
for (const [progressStatus, bucketStatus] of Object.entries(EXPECTED_PROGRESS_BUCKETS)) {
  assert.equal(feedbackStatusForProgress(progressStatus), bucketStatus);
  assert.equal(FRONTEND_FEEDBACK_PROGRESS[progressStatus].status, bucketStatus);
  assert.equal(
    FRONTEND_FEEDBACK_PROGRESS[progressStatus].label,
    BACKEND_FEEDBACK_PROGRESS[progressStatus].label,
  );
  assert.equal(
    FRONTEND_FEEDBACK_PROGRESS[progressStatus].description,
    BACKEND_FEEDBACK_PROGRESS[progressStatus].description,
  );
}
for (const key of ['unread', 'in_progress', 'completed']) {
  assert.equal(BACKEND_FEEDBACK_PROGRESS[key].description, '', '进度条和状态已说明当前进度');
}
assert.equal(BACKEND_FEEDBACK_PROGRESS.accepted.description, '已经查看并纳入处理队列。');
assert.equal(BACKEND_FEEDBACK_PROGRESS.declined.description, '', '暂不采纳可能没有公开回复，不应指引用户查找原因');
const legacyOptOutDetail = renderFeedbackDetail({
  id: 'legacy-opt-out',
  status: 'pending',
  progressStatus: 'unread',
  type: 'site_bug',
  typeLabel: '站点 Bug / 使用问题',
  description: '历史记录曾写入不公开字段。',
  publicConsent: false,
  publicVisible: false,
  createdAt: 1000,
});
assert.match(legacyOptOutDetail, /id="feedbackPublicVisible" type="checkbox"/);
assert.doesNotMatch(legacyOptOutDetail, /feedbackPublicVisible"[^>]*disabled/);
assert.match(legacyOptOutDetail, /开启后主站会展示反馈内容、进度与回复/);
assert.doesNotMatch(legacyOptOutDetail, /反馈者已选择不公开|反馈者未选择不公开/);

function request(method, path, body) {
  const options = {
    method,
    headers: { authorization: 'Bearer test-token' },
  };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  return new Request(`https://admin.example.test${path}`, options);
}

async function readOk(response) {
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.ok, true, JSON.stringify(data));
  return data;
}

async function readError(response, expectedStatus) {
  const data = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(data));
  assert.equal(data.ok, false, JSON.stringify(data));
  return data;
}

function getContext(status) {
  return {
    env,
    request: request('GET', `/api/admin/feedback?status=${status}`),
  };
}

function updateContext(body) {
  return {
    env,
    request: request('POST', '/api/admin/feedback-decide', body),
  };
}

function deleteContext(body) {
  return {
    env,
    request: request('POST', '/api/admin/feedback-delete', body),
  };
}

function publicContext(targetEnv = env) {
  return {
    env: targetEnv,
    request: new Request('https://www.example.test/api/feedback-public'),
  };
}

function keysFor(status, id) {
  const key = `feedback/records/${id}.json`;
  if (bucket.objects.has(key)) {
    const envelope = JSON.parse(bucket.objects.get(key));
    return !envelope.deleted && envelope.status === status ? [key] : [];
  }
  return [...bucket.objects.keys()].filter(key => key.startsWith(`feedback/${status}/`) && key.endsWith(`/${id}.json`));
}

const id = 'feed0001';
await bucket.put(`feedback/pending/2026/07/${id}.json`, JSON.stringify({
  id,
  status: 'ignored',
  type: 'card_content',
  description: '这个词条的目录位置需要修正',
  contact: 'tester@example.test',
  context: {
    codex: { id: 'suozhang', title: '所长常规' },
    entry: { id: 'entry-1', title: '测试词条', path: ['人物', '发型'] },
    page: { url: 'https://private.example.test/secret?entry=1' },
  },
  publicConsent: false,
  publicVisible: false,
  createdAt: 1000,
}));

const initial = await readOk(await getFeedback(getContext('pending')));
assert.equal(initial.items.length, 1);
assert.equal(initial.items[0].status, 'pending', 'R2 目录状态应覆盖历史对象中的过期状态字段');
assert.equal(initial.items[0].progressStatus, 'unread');
assert.equal(initial.items[0].progressStatusLabel, '待查看');
assert.equal(initial.items[0].adminReply, '');
assert.equal(
  Object.prototype.hasOwnProperty.call(initial.items[0], 'publicConsent'),
  false,
  '管理端公开状态不再暴露或依赖反馈者授权字段',
);
assert.equal(initial.items[0].publicVisible, false);
assert.deepEqual(initial.items[0].context.entry.path, ['人物', '发型']);

const pendingKey = `feedback/records/${id}.json`;
const investigating = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'investigating',
  adminReply: '正在复现目录异常并核对影响范围。',
  publicVisible: true,
})));
assert.equal(investigating.status, 'pending');
assert.equal(investigating.progressStatus, 'investigating');
assert.equal(investigating.previousProgressStatus, 'unread');
assert.equal(investigating.item.progressStatusLabel, '调查中');
assert.equal(investigating.item.adminReply, '正在复现目录异常并核对影响范围。');
assert.ok(investigating.item.progressStatusUpdatedAt > 0);
assert.ok(investigating.item.replyUpdatedAt > 0);
assert.equal(investigating.item.publicVisible, true);
assert.ok(investigating.item.publicVisibleUpdatedAt > 0);
assert.deepEqual(keysFor('pending', id), [pendingKey], '进行中阶段切换应原位更新');

const publicInvestigating = await readOk(await getPublicFeedback(publicContext()));
assert.equal(publicInvestigating.summary.total, 1);
assert.equal(publicInvestigating.summary.open, 1);
assert.equal(publicInvestigating.summary.closed, 0);
assert.equal(publicInvestigating.items[0].id, id);
assert.equal(publicInvestigating.items[0].progressStatus, 'investigating');
assert.equal(publicInvestigating.items[0].adminReply, '正在复现目录异常并核对影响范围。');
assert.deepEqual(publicInvestigating.items[0].context, {
  codex: { id: 'suozhang', title: '所长常规' },
  entry: { id: 'entry-1', title: '测试词条', path: ['人物', '发型'] },
});
for (const privateField of [
  'contact', 'status', 'previousStatus', 'handledAction', 'notification',
  'publicConsent', 'publicVisible', 'cfRay', 'commitSha',
]) {
  assert.equal(
    Object.prototype.hasOwnProperty.call(publicInvestigating.items[0], privateField),
    false,
    `公开投影不得包含 ${privateField}`,
  );
}
assert.equal(
  Object.prototype.hasOwnProperty.call(publicInvestigating.items[0].context, 'page'),
  false,
  '公开上下文不得包含完整页面 URL',
);

const replyEdited = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'investigating',
  adminReply: '目录与词条内容均已完成排查。',
})));
assert.equal(replyEdited.item.status, 'pending');
assert.equal(replyEdited.item.progressStatus, 'investigating');
assert.equal(replyEdited.item.adminReply, '目录与词条内容均已完成排查。');
assert.equal(
  replyEdited.item.progressStatusUpdatedAt,
  investigating.item.progressStatusUpdatedAt,
  '只改回复不应重写进度更新时间',
);
assert.deepEqual(keysFor('pending', id), [pendingKey], '同阶段回复编辑应原位更新');

// 分组未变也必须核对回复版本。另一页保存后，旧的公开操作不能覆盖新值。
const staleReply = { id, action: 'update', sourceStatus: 'pending', progressStatus: 'investigating',
  expectedEditVersion: investigating.item.editVersion || '', adminReply: '过时的公开回复', publicVisible: true };
const conflict = await updateFeedback(updateContext(staleReply));
assert.equal(conflict.status, 409, '同组的旧公开操作应拒绝');
const conflictData = await conflict.json();
assert.equal(conflictData.code, 'FEEDBACK_CHANGED');
assert.equal(conflictData.item.adminReply, replyEdited.item.adminReply);
assert.ok(replyEdited.item.editVersion && replyEdited.item.editVersion !== investigating.item.editVersion);
const unchanged = await readOk(await getPublicFeedback(publicContext()));
assert.equal(unchanged.items[0].adminReply, replyEdited.item.adminReply);
assert.equal(Object.hasOwn(unchanged.items[0], 'editVersion'), false, '管理版本不应在公开页出现');
// 首次成功而回执丢失，重复同一请求只读回结果并修复公开投影。
const replayed = await readOk(await updateFeedback(updateContext({ ...staleReply, adminReply: replyEdited.item.adminReply })));
assert.equal(replayed.item.editVersion, replyEdited.item.editVersion);

const completed = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'completed',
  adminReply: '目录与词条内容均已修正并验证。',
})));
assert.equal(completed.item.status, 'resolved');
assert.equal(completed.item.progressStatus, 'completed');
assert.equal(completed.item.previousProgressStatus, 'investigating');
assert.equal(completed.item.previousStatus, 'pending');
assert.equal(completed.item.handledAction, 'resolve');
assert.equal(keysFor('pending', id).length, 0);
assert.equal(keysFor('resolved', id).length, 1);

const reopenedByOldClient = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'resolved',
  targetStatus: 'pending',
  adminReply: '重新打开，等待下一轮处理。',
})));
assert.equal(reopenedByOldClient.item.status, 'pending');
assert.equal(reopenedByOldClient.item.progressStatus, 'accepted');
assert.equal(reopenedByOldClient.item.previousStatus, 'resolved');
assert.equal(reopenedByOldClient.item.handledAction, 'reopen');
assert.equal(reopenedByOldClient.item.handledAt, 0);
assert.equal(keysFor('resolved', id).length, 0);
assert.equal(keysFor('pending', id).length, 1);

const deferred = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'deferred',
})));
assert.equal(deferred.item.status, 'pending');
assert.equal(deferred.item.progressStatus, 'deferred');
assert.equal(deferred.item.adminReply, '重新打开，等待下一轮处理。');
assert.equal(keysFor('pending', id).length, 1);

const declined = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'declined',
  adminReply: '评估后决定不处理，原因已记录。',
})));
assert.equal(declined.item.status, 'ignored');
assert.equal(declined.item.progressStatus, 'declined');
assert.equal(declined.item.adminReply, '评估后决定不处理，原因已记录。');
assert.equal(declined.item.handledAction, 'ignore');
assert.equal(keysFor('pending', id).length, 0);
assert.equal(keysFor('ignored', id).length, 1);

const publicDeclined = await readOk(await getPublicFeedback(publicContext()));
assert.equal(publicDeclined.summary.closed, 1);
assert.equal(publicDeclined.items[0].progressStatusLabel, '暂不采纳');
assert.equal(publicDeclined.items[0].progressDescription, '');
assert.equal(publicDeclined.items[0].adminReply, '评估后决定不处理，原因已记录。');

const ignoredList = await readOk(await getFeedback(getContext('ignored')));
assert.equal(ignoredList.items[0].status, 'ignored');
assert.equal(ignoredList.items[0].progressStatus, 'declined');
assert.equal(ignoredList.items[0].previousStatus, 'pending');

const beforeWrongSource = bucket.objects.get(`feedback/records/${id}.json`);
const wrongSource = await readError(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'resolved',
  progressStatus: 'accepted',
  adminReply: '不会写入',
})), 409);
assert.match(wrongSource.error, /状态已变化/);
assert.equal(bucket.objects.get(`feedback/records/${id}.json`), beforeWrongSource, '状态不匹配只修公开投影，不改记录');
assert.equal(keysFor('ignored', id).length, 1);

const tooLong = await readError(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'ignored',
  progressStatus: 'declined',
  adminReply: 'x'.repeat(2001),
})), 400);
assert.match(tooLong.error, /最多 2000 个字/);

const conflictingStatus = await readError(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'ignored',
  targetStatus: 'ignored',
  progressStatus: 'completed',
})), 400);
assert.match(conflictingStatus.error, /冲突/);

const reopenedIgnored = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'ignored',
  progressStatus: 'accepted',
  adminReply: '重新打开，等待下一轮处理。',
})));
assert.equal(reopenedIgnored.item.status, 'pending');
assert.equal(reopenedIgnored.item.progressStatus, 'accepted');
assert.equal(reopenedIgnored.item.previousStatus, 'ignored');
assert.equal(reopenedIgnored.item.handledAction, 'reopen');
assert.equal(reopenedIgnored.item.adminReply, '重新打开，等待下一轮处理。');
assert.equal(keysFor('ignored', id).length, 0);
assert.equal(keysFor('pending', id).length, 1);

const legacyId = 'feed0002';
await bucket.put(`feedback/pending/2026/07/${legacyId}.json`, JSON.stringify({
  id: legacyId,
  type: 'suggestion',
  description: '希望增加一个新的筛选功能',
  createdAt: 2000,
}));
const legacyPublished = await readOk(await updateFeedback(updateContext({
  id: legacyId,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'accepted',
  publicVisible: true,
})));
assert.equal(legacyPublished.item.publicVisible, true, '缺少旧授权字段的历史反馈也应由维护者决定公开');
const legacyHidden = await readOk(await updateFeedback(updateContext({
  id: legacyId,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'accepted',
  publicVisible: false,
})));
assert.equal(legacyHidden.item.publicVisible, false);

const legacy = await readOk(await updateFeedback(updateContext({
  id: legacyId,
  action: 'resolve',
})));
assert.equal(legacy.item.status, 'resolved');
assert.equal(legacy.item.progressStatus, 'completed');
assert.equal(legacy.item.adminReply, '');
assert.equal(keysFor('pending', legacyId).length, 0);
assert.equal(keysFor('resolved', legacyId).length, 1);

const submissionBucket = new MemoryR2();
const submissionResponse = await submitFeedback({
  env: {
    STRINGS_BUCKET: submissionBucket,
    ADMIN_TOKEN: 'test-token',
  },
  request: new Request('https://www.example.test/api/feedback', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '127.0.0.1',
    },
    body: JSON.stringify({
      type: 'site_bug',
      description: '测试反馈内容已经超过十个字。',
      contact: '',
      context: { entry: { path: ['测试目录'] } },
    }),
  }),
  waitUntil() {},
});
const submissionData = await submissionResponse.json();
assert.equal(submissionResponse.status, 201, JSON.stringify(submissionData));
const submittedKey = [...submissionBucket.objects.keys()]
  .find(key => key.startsWith('feedback/records/') && key.endsWith('.json'));
assert.ok(submittedKey, '新反馈应写入 canonical 记录');
const submittedRecord = JSON.parse(submissionBucket.objects.get(submittedKey)).record;
assert.equal(submittedRecord.status, 'pending');
assert.equal(submittedRecord.progressStatus, 'unread');
assert.equal(submittedRecord.adminReply, '');
assert.equal(
  Object.prototype.hasOwnProperty.call(submittedRecord, 'publicConsent'),
  false,
  '新反馈不应再写入反馈者公开授权字段',
);
assert.equal(submittedRecord.publicVisible, false);
assert.equal(
  Object.prototype.hasOwnProperty.call(submittedRecord, 'ipHash'),
  false,
  '公开桶里的反馈记录不得持久化 IP 哈希',
);
assert.ok(submittedRecord.progressStatusUpdatedAt > 0);

const privateSubmissionBucket = new MemoryR2();
const privateSubmissionResponse = await submitFeedback({
  env: {
    STRINGS_BUCKET: privateSubmissionBucket,
    ADMIN_TOKEN: 'test-token',
  },
  request: new Request('https://www.example.test/api/feedback', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '127.0.0.2',
    },
    body: JSON.stringify({
      type: 'site_bug',
      description: '客户端即使提交旧公开授权字段也应被忽略。',
      contact: '',
      publicConsent: false,
      context: {},
    }),
  }),
  waitUntil() {},
});
const privateSubmissionData = await privateSubmissionResponse.json();
assert.equal(privateSubmissionResponse.status, 201, JSON.stringify(privateSubmissionData));
const privateSubmittedKey = [...privateSubmissionBucket.objects.keys()]
  .find(key => key.startsWith('feedback/records/') && key.endsWith('.json'));
const privateSubmittedRecord = JSON.parse(privateSubmissionBucket.objects.get(privateSubmittedKey)).record;
assert.equal(
  Object.prototype.hasOwnProperty.call(privateSubmittedRecord, 'publicConsent'),
  false,
  '旧客户端提交 publicConsent 也不得重新形成公开门槛',
);
assert.equal(privateSubmittedRecord.publicVisible, false);

const unpublishedSubmission = await readOk(await getPublicFeedback(publicContext({
  STRINGS_BUCKET: submissionBucket,
})));
assert.equal(unpublishedSubmission.items.length, 0, '未获维护者确认的反馈不得出现在公开接口');

const hiddenFromPublic = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'accepted',
  publicVisible: false,
})));
assert.equal(hiddenFromPublic.item.publicVisible, false);
assert.equal((await readOk(await getPublicFeedback(publicContext()))).items.length, 0);

const republished = await readOk(await updateFeedback(updateContext({
  id,
  action: 'update',
  sourceStatus: 'pending',
  progressStatus: 'accepted',
  publicVisible: true,
})));
assert.equal(republished.item.publicVisible, true);
assert.equal((await readOk(await getPublicFeedback(publicContext()))).items.length, 1);

const deleted = await readOk(await deleteFeedback(deleteContext({
  id,
  status: 'pending',
})));
assert.equal(deleted.id, id);
assert.equal((await readOk(await getPublicFeedback(publicContext()))).items.length, 0);
assert.equal(keysFor('pending', id).length, 0);

const incrementalBucket = new MemoryR2();
const incrementalEnv = {
  STRINGS_BUCKET: incrementalBucket,
  ADMIN_TOKEN: 'test-token',
};
for (const [incrementalId, createdAt] of [['aaaaaaaa', 3000], ['bbbbbbbb', 4000]]) {
  await incrementalBucket.put(
    `feedback/pending/2026/07/${incrementalId}.json`,
    JSON.stringify({
      id: incrementalId,
      status: 'pending',
      type: 'suggestion',
      description: `公开索引增量更新测试 ${incrementalId}`,
      publicVisible: false,
      progressStatus: 'unread',
      createdAt,
    }),
  );
}
const incrementalUpdate = body => updateFeedback({
  env: incrementalEnv,
  request: request('POST', '/api/admin/feedback-decide', body),
});
// 首次升级只准备一次 canonical 目录；下面核验暖路径增量更新不扫描历史。
await requireRecordIndex(incrementalBucket, 'feedback');
for (const incrementalId of ['aaaaaaaa', 'bbbbbbbb']) {
  const listCallsBefore = incrementalBucket.listCalls;
  await readOk(await incrementalUpdate({
    id: incrementalId,
    sourceStatus: 'pending',
    progressStatus: 'accepted',
    publicVisible: true,
  }));
  assert.equal(
    incrementalBucket.listCalls - listCallsBefore,
    1,
    '公开索引增量更新除定位当前记录外不应扫描全部反馈分桶',
  );
}
await readOk(await incrementalUpdate({
  id: 'aaaaaaaa',
  sourceStatus: 'pending',
  progressStatus: 'investigating',
  adminReply: '只更新其中一条时，另一条公开反馈必须保留。',
}));
const incrementalPublic = await readOk(await getPublicFeedback(publicContext(incrementalEnv)));
assert.deepEqual(
  incrementalPublic.items.map(item => item.id).sort(),
  ['aaaaaaaa', 'bbbbbbbb'],
  '增量更新一条公开反馈不得覆盖索引中的其他反馈',
);
await readOk(await incrementalUpdate({
  id: 'aaaaaaaa',
  sourceStatus: 'pending',
  progressStatus: 'investigating',
  publicVisible: false,
}));
const incrementalAfterRemoval = await readOk(await getPublicFeedback(publicContext(incrementalEnv)));
assert.deepEqual(
  incrementalAfterRemoval.items.map(item => item.id),
  ['bbbbbbbb'],
  '撤回一条公开反馈不得移除其他公开反馈',
);

console.log('admin feedback memory flow: PASS');
