'use strict';

/* 收藏同步的服务端规则。设备上传的是「本机做过的改动」（操作），服务端按到达顺序执行，
   每条操作取一个按用户递增的 seq；对象行记下最后一次改动的 seq，设备按 seq 拉取变化。
   收藏 / 收藏夹删除时记 cleared_seq，seq 不大于它的归属视为失效（见 migrations-users/0002）。
   写入用乐观锁：batch 第一句只在 seq 没被别的上传改动时成立，其余语句都以本次 push_id 为条件。 */

export const SYNC_LIMITS = Object.freeze({
  maxOps: 200,
  maxBodyBytes: 1024 * 1024,
  pullLimit: 1000,
  maxItems: 30000,
  maxFolders: 100,
  maxFolderName: 20,
  maxNote: 20000,
  maxKey: 400,
  snapshotDays: 7,
});
export const NOTE_SEPARATOR = '\n\n---\n\n';
export const OP_TYPES = Object.freeze([
  'item.put', 'item.del', 'note.set', 'folder.put', 'folder.del', 'member.put', 'member.del', 'presets.set',
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const RECEIPT_TTL_MS = 30 * DAY_MS;
const TOMBSTONE_TTL_MS = 180 * DAY_MS;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const PARAM_CHUNK = 90;
const RECEIPT_CHUNK = 15;
const SNAPSHOT_LEASE_MS = 10 * 60 * 1000;
const ACTIVE_ACCOUNT = 'EXISTS (SELECT 1 FROM users WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?)';
const OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const FOLDER_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const OP_SET = new Set(OP_TYPES);

function rows(result) {
  return Array.isArray(result && result.results) ? result.results : [];
}

function isoOrNull(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function beijingDay(now = Date.now()) {
  return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function validItemKey(value) {
  if (typeof value !== 'string' || value.length > SYNC_LIMITS.maxKey || CONTROL_RE.test(value)) return false;
  const separator = value.indexOf(':');
  return separator > 0 && separator < value.length - 1;
}

function folderName(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  if (!name || CONTROL_RE.test(name) || [...name].length > SYNC_LIMITS.maxFolderName) return '';
  return name;
}

function validFolderId(value) {
  return typeof value === 'string' && FOLDER_ID_RE.test(value) && value !== '_unsorted';
}

// 不合法返回 null。字段只取规则用得到的，其余丢掉。
export function validateOp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { type, opId } = raw;
  if (!OP_SET.has(type) || typeof opId !== 'string' || !OP_ID_RE.test(opId)) return null;
  const op = { type, opId };
  if (type.startsWith('item.') || type === 'note.set' || type.startsWith('member.')) {
    if (!validItemKey(raw.key)) return null;
    op.key = raw.key;
  }
  if (type === 'item.put') {
    op.addedAt = isoOrNull(raw.addedAt);
    const note = raw.note == null ? '' : raw.note;
    if (typeof note !== 'string' || note.length > SYNC_LIMITS.maxNote) return null;
    op.note = note;
  } else if (type === 'note.set') {
    if (typeof raw.text !== 'string' || raw.text.length > SYNC_LIMITS.maxNote) return null;
    if (!Number.isSafeInteger(raw.baseRev) || raw.baseRev < 0) return null;
    op.text = raw.text;
    op.baseRev = raw.baseRev;
  } else if (type === 'folder.put' || type === 'folder.del') {
    if (!validFolderId(raw.id)) return null;
    op.id = raw.id;
    if (type === 'folder.put') {
      op.name = folderName(raw.name);
      if (!op.name || !Number.isSafeInteger(raw.order) || raw.order < 0 || raw.order > 100000) return null;
      op.order = raw.order;
      op.createdAt = isoOrNull(raw.createdAt);
    }
  } else if (type.startsWith('member.')) {
    if (!validFolderId(raw.folderId)) return null;
    op.folderId = raw.folderId;
    if (type === 'member.put') op.addedAt = isoOrNull(raw.addedAt);
  } else if (type === 'presets.set') {
    if (!Number.isSafeInteger(raw.version) || raw.version < 1 || raw.version > 1000) return null;
    op.version = raw.version;
  }
  return op;
}

export function mergeNotes(current, incoming) {
  if (!current) return incoming;
  if (!incoming || incoming === current) return current;
  const wrapped = NOTE_SEPARATOR + current + NOTE_SEPARATOR;
  if (wrapped.includes(NOTE_SEPARATOR + incoming + NOTE_SEPARATOR)) return current;
  return current + NOTE_SEPARATOR + incoming;
}

async function selectIn(db, sql, binds, values) {
  const out = [];
  for (let index = 0; index < values.length; index += PARAM_CHUNK) {
    const chunk = values.slice(index, index + PARAM_CHUNK);
    const result = await db.prepare(`${sql} IN (${chunk.map(() => '?').join(', ')})`).bind(...binds, ...chunk).all();
    out.push(...rows(result));
  }
  return out;
}

function syncStateStatements(db, userId, now) {
  return [
    db.prepare(`INSERT INTO sync_state (user_id, updated_at) SELECT ?, ? WHERE ${ACTIVE_ACCOUNT}
      ON CONFLICT (user_id) DO NOTHING`).bind(userId, now, userId, userId),
    db.prepare(`
      SELECT seq, generation, purged_before_seq, presets_seeded, last_snapshot_day, live_items
      FROM sync_state WHERE user_id = ? AND ${ACTIVE_ACCOUNT}
    `).bind(userId, userId, userId),
  ];
}

function syncStateFromResult(result) {
  const row = rows(result)[0];
  if (!row) return null;
  return {
    seq: Number(row.seq), generation: Number(row.generation), purgedBeforeSeq: Number(row.purged_before_seq),
    presetsSeeded: Number(row.presets_seeded), lastSnapshotDay: String(row.last_snapshot_day || ''),
    // NULL 表示还没数过（迁移 0004 之前的账号）：上传时数一次再记下。
    liveItems: row.live_items == null ? null : Number(row.live_items),
  };
}

export async function loadSyncState(db, userId, now = Date.now()) {
  const [, state] = await db.batch(syncStateStatements(db, userId, now));
  return syncStateFromResult(state);
}

const itemFromRow = row => ({
  key: String(row.item_key), addedAt: row.added_at || null, note: String(row.note || ''),
  noteRev: Number(row.note_rev), deleted: Number(row.deleted) === 1, clearedSeq: Number(row.cleared_seq),
  seq: Number(row.seq),
});
const folderFromRow = row => ({
  id: String(row.folder_id), name: String(row.name), order: Number(row.sort_order), createdAt: row.created_at || null,
  deleted: Number(row.deleted) === 1, clearedSeq: Number(row.cleared_seq), seq: Number(row.seq),
});
const memberFromRow = row => ({
  key: String(row.item_key), folderId: String(row.folder_id), addedAt: row.added_at || null,
  deleted: Number(row.deleted) === 1, seq: Number(row.seq),
});
const memberId = (key, folderId) => `${key}\n${folderId}`;

/* ---- 云端现状（快照与恢复用） ---- */

export async function readLiveLibrary(db, userId, expectedState = null) {
  const [items, folders, memberships, current] = await db.batch([
    db.prepare('SELECT item_key, added_at, note FROM fav_items WHERE user_id = ? AND deleted = 0 ORDER BY seq').bind(userId),
    db.prepare(`
      SELECT folder_id, name, sort_order, created_at FROM fav_folders
      WHERE user_id = ? AND deleted = 0 ORDER BY sort_order, folder_id
    `).bind(userId),
    db.prepare(`
      SELECT m.item_key, m.folder_id, m.added_at FROM fav_memberships m
      JOIN fav_items i ON i.user_id = m.user_id AND i.item_key = m.item_key
      JOIN fav_folders f ON f.user_id = m.user_id AND f.folder_id = m.folder_id
      WHERE m.user_id = ? AND m.deleted = 0 AND i.deleted = 0 AND f.deleted = 0
        AND m.seq > i.cleared_seq AND m.seq > f.cleared_seq
      ORDER BY m.seq
    `).bind(userId),
    ...(expectedState ? [db.prepare(`SELECT 1 AS valid FROM sync_state
      WHERE user_id = ? AND seq = ? AND generation = ? AND ${ACTIVE_ACCOUNT}`)
      .bind(userId, expectedState.seq, expectedState.generation, userId, userId)] : []),
  ]);
  if (expectedState && !rows(current).length) return null;
  return {
    items: rows(items).map(row => ({ key: String(row.item_key), addedAt: row.added_at || null, note: String(row.note || '') })),
    folders: rows(folders).map((row, order) => ({
      id: String(row.folder_id), name: String(row.name), order, createdAt: row.created_at || null,
    })),
    memberships: rows(memberships).map(row => ({
      itemKey: String(row.item_key), folderId: String(row.folder_id), addedAt: row.added_at || null,
    })),
  };
}

// 收藏库形状，前端可直接交给 normalizeLibrary 和现有的恢复预览。
export function snapshotDocument(live, { day, seq, presetsSeeded, now = Date.now() }) {
  return {
    format: 'novelai-tag-favorites-library', version: 2,
    libraryId: `cloud-snapshot-${day}`, updatedAt: new Date(now).toISOString(),
    ...(presetsSeeded > 0 ? { presetsSeeded } : {}),
    items: live.items, folders: live.folders, memberships: live.memberships,
    cloudSnapshot: { day, seq },
  };
}

export function snapshotKey(userId, day) {
  return `users/${userId}/${day}.json.gz`;
}

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzipText(body) {
  const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

async function writeSnapshot(env, userId, state, now) {
  const bucket = env.USER_SNAPSHOTS;
  if (!bucket || typeof bucket.put !== 'function') return true;
  const day = beijingDay(now);
  const db = env.USER_DB;
  const live = await readLiveLibrary(db, userId, state);
  if (!live) return false;
  // 云端还是空的就不必留历史。
  if (!live.items.length && !live.folders.length) return true;
  const doc = snapshotDocument(live, { day, seq: state.seq, presetsSeeded: state.presetsSeeded, now });
  const body = await gzip(JSON.stringify(doc));
  const writeId = crypto.randomUUID();
  const lease = await db.prepare(`INSERT INTO account_snapshot_writes (user_id, write_id, day, expires_at)
    SELECT ?, ?, ?, ? FROM sync_state WHERE user_id = ? AND seq = ? AND generation = ? AND ${ACTIVE_ACCOUNT}
    RETURNING write_id`)
    .bind(userId, writeId, day, Date.now() + SNAPSHOT_LEASE_MS, userId, state.seq, state.generation, userId, userId).all();
  if (!rows(lease).length) return false;
  // 列表要显示的数字都放进元数据，列历史时不必逐份下载。
  // put 抛错时写入结果未知，保留租约供注销在到期后封住这个日期的对象。
  await bucket.put(snapshotKey(userId, day), body, {
    onlyIf: new Headers({ 'if-none-match': '*' }),
    httpMetadata: { contentType: 'application/gzip' },
    customMetadata: {
      seq: String(state.seq), items: String(live.items.length), folders: String(live.folders.length),
      bytes: String(body.byteLength), createdAt: String(now),
    },
  });
  await db.prepare('DELETE FROM account_snapshot_writes WHERE user_id = ? AND write_id = ?')
    .bind(userId, writeId).run();
  return true;
}

export function snapshotDays(now = Date.now()) {
  const days = [];
  for (let index = 0; index < SYNC_LIMITS.snapshotDays; index += 1) days.push(beijingDay(now - index * DAY_MS));
  return days;
}

export async function listSnapshots(env, userId, now = Date.now()) {
  const bucket = env.USER_SNAPSHOTS;
  if (!bucket || typeof bucket.list !== 'function') return [];
  const allowed = new Set(snapshotDays(now));
  const page = await bucket.list({ prefix: `users/${userId}/`, include: ['customMetadata'] });
  return (page.objects || []).map(object => {
    const day = String(object.key).split('/').pop().replace(/\.json\.gz$/, '');
    const meta = object.customMetadata || {};
    return {
      day, items: Number(meta.items) || 0, folders: Number(meta.folders) || 0,
      bytes: Number(meta.bytes) || Number(object.size) || 0, createdAt: Number(meta.createdAt) || 0,
    };
  }).filter(entry => DAY_RE.test(entry.day) && allowed.has(entry.day)).sort((a, b) => (a.day < b.day ? 1 : -1));
}

export async function readSnapshot(env, userId, day, now = Date.now()) {
  if (!DAY_RE.test(day) || !snapshotDays(now).includes(day)) return null;
  const bucket = env.USER_SNAPSHOTS;
  if (!bucket || typeof bucket.get !== 'function') return null;
  const object = await bucket.get(snapshotKey(userId, day));
  if (!object) return null;
  const body = object.body instanceof Uint8Array ? object.body : new Uint8Array(await new Response(object.body).arrayBuffer());
  return JSON.parse(await gunzipText(body));
}

/* ---- 上传 ---- */

function uniqueFolderName(name, selfId, folders) {
  const taken = new Set();
  for (const folder of folders.values()) if (!folder.deleted && folder.id !== selfId) taken.add(folder.name);
  if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const suffix = ' ' + n;
    const base = [...name].slice(0, SYNC_LIMITS.maxFolderName - suffix.length).join('').trimEnd();
    if (!taken.has(base + suffix)) return base + suffix;
  }
}

// 纯逻辑：在已读出的对象上按顺序执行操作，返回每条结果和需要写回的行。
export function planPush(ops, loaded, state) {
  const { items, folders, members, receipts } = loaded;
  let liveItems = loaded.liveItems;
  let liveFolders = [...folders.values()].filter(folder => !folder.deleted).length;
  let counter = state.seq;
  let presetsSeeded = state.presetsSeeded;
  const results = [];
  const receiptRows = [];
  const touch = (row, seq) => { row.seq = seq; row.dirty = true; };
  const itemLive = key => { const row = items.get(key); return !!row && !row.deleted; };
  const folderLive = id => { const row = folders.get(id); return !!row && !row.deleted; };
  const memberLive = member => {
    if (!member || member.deleted) return false;
    const item = items.get(member.key);
    const folder = folders.get(member.folderId);
    return !!item && !item.deleted && !!folder && !folder.deleted
      && member.seq > item.clearedSeq && member.seq > folder.clearedSeq;
  };

  for (const op of ops) {
    if (receipts.has(op.opId)) {
      results.push({ opId: op.opId, ...receipts.get(op.opId), duplicate: true });
      continue;
    }
    const seq = ++counter;
    let result = { status: 'ignored' };
    if (op.type === 'item.put') {
      let row = items.get(op.key);
      if (row && !row.deleted) {
        if (op.addedAt && (!row.addedAt || op.addedAt < row.addedAt)) { row.addedAt = op.addedAt; touch(row, seq); }
        // 云端已有这条：带回云端的备注，设备据此合并，不覆盖别的设备写的备注。
        result = { status: 'applied', noteRev: row.noteRev, note: row.note };
      } else if (liveItems >= SYNC_LIMITS.maxItems) {
        result = { status: 'limit' };
      } else {
        if (!row) {
          row = { key: op.key, addedAt: null, note: '', noteRev: 0, deleted: true, clearedSeq: 0, seq: 0 };
          items.set(op.key, row);
        }
        row.deleted = false;
        row.addedAt = op.addedAt;
        row.note = op.note;
        row.noteRev += 1;
        touch(row, seq);
        liveItems += 1;
        result = { status: 'applied', noteRev: row.noteRev };
      }
    } else if (op.type === 'item.del') {
      const row = items.get(op.key);
      if (row && !row.deleted) {
        row.deleted = true;
        row.clearedSeq = seq;
        row.note = '';
        row.noteRev += 1;
        touch(row, seq);
        liveItems -= 1;
        result = { status: 'applied' };
      }
    } else if (op.type === 'note.set') {
      const row = items.get(op.key);
      if (row && !row.deleted) {
        if (op.text === row.note) result = { status: 'applied', noteRev: row.noteRev };
        else if (op.baseRev === row.noteRev) {
          row.note = op.text;
          row.noteRev += 1;
          touch(row, seq);
          result = { status: 'applied', noteRev: row.noteRev };
        } else {
          const merged = mergeNotes(row.note, op.text);
          if (merged.length > SYNC_LIMITS.maxNote) result = { status: 'limit' };
          else {
            if (merged !== row.note) { row.note = merged; row.noteRev += 1; touch(row, seq); }
            result = { status: 'merged', noteRev: row.noteRev, note: row.note };
          }
        }
      }
    } else if (op.type === 'folder.put') {
      let row = folders.get(op.id);
      if (row && row.deleted) result = { status: 'ignored', reason: 'deleted' };
      else if (!row && liveFolders >= SYNC_LIMITS.maxFolders) result = { status: 'limit' };
      else {
        const name = uniqueFolderName(op.name, op.id, folders);
        if (!row) {
          row = { id: op.id, name, order: op.order, createdAt: op.createdAt, deleted: false, clearedSeq: 0, seq: 0 };
          folders.set(op.id, row);
          liveFolders += 1;
          touch(row, seq);
        } else if (row.name !== name || row.order !== op.order) {
          row.name = name;
          row.order = op.order;
          touch(row, seq);
        }
        result = name === op.name ? { status: 'applied' } : { status: 'renamed', name };
      }
    } else if (op.type === 'folder.del') {
      const row = folders.get(op.id);
      if (row && !row.deleted) {
        row.deleted = true;
        row.clearedSeq = seq;
        touch(row, seq);
        liveFolders -= 1;
        result = { status: 'applied' };
      }
    } else if (op.type === 'member.put') {
      if (itemLive(op.key) && folderLive(op.folderId)) {
        const id = memberId(op.key, op.folderId);
        let row = members.get(id);
        if (!memberLive(row)) {
          if (!row) { row = { key: op.key, folderId: op.folderId, addedAt: null, deleted: true, seq: 0 }; members.set(id, row); }
          row.deleted = false;
          row.addedAt = op.addedAt;
          touch(row, seq);
        }
        result = { status: 'applied' };
      }
    } else if (op.type === 'member.del') {
      const row = members.get(memberId(op.key, op.folderId));
      if (memberLive(row)) {
        row.deleted = true;
        touch(row, seq);
        result = { status: 'applied' };
      }
    } else if (op.type === 'presets.set') {
      if (op.version > presetsSeeded) presetsSeeded = op.version;
      result = { status: 'applied' };
    }
    results.push({ opId: op.opId, ...result });
    receiptRows.push({ opId: op.opId, seq, result });
  }
  return {
    results, receiptRows, seq: counter, presetsSeeded, liveItems: Math.max(0, liveItems),
    dirtyItems: [...items.values()].filter(row => row.dirty),
    dirtyFolders: [...folders.values()].filter(row => row.dirty),
    dirtyMembers: [...members.values()].filter(row => row.dirty),
  };
}

async function loadForPush(db, userId, ops, state) {
  const receiptsRows = await selectIn(db, 'SELECT op_id, result FROM sync_receipts WHERE user_id = ? AND op_id',
    [userId], [...new Set(ops.map(op => op.opId))]);
  const receipts = new Map(receiptsRows.map(row => [String(row.op_id), JSON.parse(row.result)]));
  const pending = ops.filter(op => !receipts.has(op.opId));
  const itemKeys = new Set();
  const memberKeys = new Set();
  for (const op of pending) {
    if (op.key) itemKeys.add(op.key);
    if (op.type.startsWith('member.')) memberKeys.add(op.key);
  }
  const [itemRows, memberRows, countResult, folderResult] = await Promise.all([
    selectIn(db, `SELECT item_key, added_at, note, note_rev, deleted, cleared_seq, seq FROM fav_items
      WHERE user_id = ? AND item_key`, [userId], [...itemKeys]),
    selectIn(db, `SELECT item_key, folder_id, added_at, deleted, seq FROM fav_memberships
      WHERE user_id = ? AND item_key`, [userId], [...memberKeys]),
    // 在用条数平时直接用 sync_state 里记的；只有还没记过时才数一次（会读全部收藏）。
    state.liveItems == null
      ? db.prepare('SELECT COUNT(*) AS n FROM fav_items WHERE user_id = ? AND deleted = 0').bind(userId).all()
      : null,
    db.prepare(`SELECT folder_id, name, sort_order, created_at, deleted, cleared_seq, seq FROM fav_folders
      WHERE user_id = ?`).bind(userId).all(),
  ]);
  return {
    receipts,
    items: new Map(itemRows.map(row => { const item = itemFromRow(row); return [item.key, item]; })),
    members: new Map(memberRows.map(row => { const member = memberFromRow(row); return [memberId(member.key, member.folderId), member]; })),
    folders: new Map(rows(folderResult).map(row => { const folder = folderFromRow(row); return [folder.id, folder]; })),
    liveItems: state.liveItems == null ? Number(rows(countResult)[0] && rows(countResult)[0].n) || 0 : state.liveItems,
  };
}

// 返回 { results, seq, generation }，或 { resync } / { retry } / { inactive }。
export async function applyPush(env, userId, { generation, ops }, now = Date.now()) {
  const db = env.USER_DB;
  const state = await loadSyncState(db, userId, now);
  if (!state) return { inactive: true };
  if (generation !== state.generation) return { resync: true };
  const loaded = await loadForPush(db, userId, ops, state);
  const plan = planPush(ops, loaded, state);
  if (!plan.receiptRows.length) return { results: plan.results, seq: state.seq, generation: state.generation };

  const today = beijingDay(now);
  const firstToday = state.lastSnapshotDay < today;
  // 当天第一次上传前，先把改动前的云端状态存一份。
  if (firstToday && !await writeSnapshot(env, userId, state, now)) return { retry: true };

  const pushId = crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM sync_state WHERE user_id = ? AND last_push_id = ?)';
  const statements = [
    db.prepare(`
      UPDATE sync_state SET seq = ?, last_push_id = ?, presets_seeded = MAX(presets_seeded, ?),
        last_snapshot_day = MAX(last_snapshot_day, ?), live_items = ?, updated_at = ?
      WHERE user_id = ? AND seq = ? AND generation = ? AND ${ACTIVE_ACCOUNT}
    `).bind(plan.seq, pushId, plan.presetsSeeded, today, plan.liveItems, now, userId, state.seq, state.generation, userId, userId),
  ];
  for (const row of plan.dirtyItems) {
    statements.push(db.prepare(`
      INSERT INTO fav_items (user_id, item_key, added_at, note, note_rev, deleted, cleared_seq, seq, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT (user_id, item_key) DO UPDATE SET added_at = excluded.added_at, note = excluded.note,
        note_rev = excluded.note_rev, deleted = excluded.deleted, cleared_seq = excluded.cleared_seq,
        seq = excluded.seq, updated_at = excluded.updated_at
    `).bind(userId, row.key, row.addedAt, row.note, row.noteRev, row.deleted ? 1 : 0, row.clearedSeq, row.seq, now,
      userId, pushId));
  }
  for (const row of plan.dirtyFolders) {
    statements.push(db.prepare(`
      INSERT INTO fav_folders (user_id, folder_id, name, sort_order, created_at, deleted, cleared_seq, seq, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT (user_id, folder_id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order,
        created_at = COALESCE(fav_folders.created_at, excluded.created_at), deleted = excluded.deleted,
        cleared_seq = excluded.cleared_seq, seq = excluded.seq, updated_at = excluded.updated_at
    `).bind(userId, row.id, row.name, row.order, row.createdAt, row.deleted ? 1 : 0, row.clearedSeq, row.seq, now,
      userId, pushId));
  }
  for (const row of plan.dirtyMembers) {
    statements.push(db.prepare(`
      INSERT INTO fav_memberships (user_id, item_key, folder_id, added_at, deleted, seq, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT (user_id, item_key, folder_id) DO UPDATE SET added_at = excluded.added_at,
        deleted = excluded.deleted, seq = excluded.seq, updated_at = excluded.updated_at
    `).bind(userId, row.key, row.folderId, row.addedAt, row.deleted ? 1 : 0, row.seq, now, userId, pushId));
  }
  for (let index = 0; index < plan.receiptRows.length; index += RECEIPT_CHUNK) {
    const chunk = plan.receiptRows.slice(index, index + RECEIPT_CHUNK);
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO sync_receipts (user_id, op_id, seq, result, created_at)
      SELECT column1, column2, column3, column4, column5 FROM (VALUES ${chunk.map(() => '(?, ?, ?, ?, ?)').join(', ')})
      WHERE ${guard}
    `).bind(...chunk.flatMap(row => [userId, row.opId, row.seq, JSON.stringify(row.result), now]), userId, pushId));
  }
  statements.push(db.prepare('SELECT last_push_id FROM sync_state WHERE user_id = ?').bind(userId));
  const written = await db.batch(statements);
  const last = rows(written[written.length - 1])[0];
  if (!last || String(last.last_push_id) !== pushId) return { retry: true };
  if (firstToday) await maintain(db, userId, now);
  return { results: plan.results, seq: plan.seq, generation: state.generation };
}

// 每个用户每天一次：清理 180 天前的删除标记，记下清理到的 seq；顺带清掉 30 天前的回执。
// 只走删除标记的部分索引（迁移 0004），读的是已删除的行，不扫全部收藏。
// 归属先删：挂在已删除收藏 / 收藏夹上的归属，seq 必小于那条删除标记的 seq，所以清理点取三张表删除标记的最大 seq 即可。
async function maintain(db, userId, now) {
  const cutoff = now - TOMBSTONE_TTL_MS;
  const oldItems = 'SELECT item_key FROM fav_items WHERE user_id = ? AND deleted = 1 AND updated_at < ?';
  const oldFolders = 'SELECT folder_id FROM fav_folders WHERE user_id = ? AND deleted = 1 AND updated_at < ?';
  try {
    await db.batch([
      db.prepare(`
        UPDATE sync_state SET purged_before_seq = MAX(purged_before_seq,
          COALESCE((SELECT MAX(seq) FROM fav_items WHERE user_id = ? AND deleted = 1 AND updated_at < ?), 0),
          COALESCE((SELECT MAX(seq) FROM fav_folders WHERE user_id = ? AND deleted = 1 AND updated_at < ?), 0),
          COALESCE((SELECT MAX(seq) FROM fav_memberships WHERE user_id = ? AND deleted = 1 AND updated_at < ?), 0))
        WHERE user_id = ?
      `).bind(userId, cutoff, userId, cutoff, userId, cutoff, userId),
      db.prepare('DELETE FROM fav_memberships WHERE user_id = ? AND deleted = 1 AND updated_at < ?').bind(userId, cutoff),
      db.prepare(`DELETE FROM fav_memberships WHERE user_id = ? AND item_key IN (${oldItems})`).bind(userId, userId, cutoff),
      db.prepare(`DELETE FROM fav_memberships WHERE user_id = ? AND folder_id IN (${oldFolders})`).bind(userId, userId, cutoff),
      db.prepare('DELETE FROM fav_items WHERE user_id = ? AND deleted = 1 AND updated_at < ?').bind(userId, cutoff),
      db.prepare('DELETE FROM fav_folders WHERE user_id = ? AND deleted = 1 AND updated_at < ?').bind(userId, cutoff),
      db.prepare('DELETE FROM sync_receipts WHERE created_at < ?').bind(now - RECEIPT_TTL_MS),
    ]);
  } catch (error) {
    console.error(JSON.stringify({ message: 'favorites sync maintenance failed', error: String(error && error.message) }));
  }
}

/* ---- 拉取 ---- */

// since 为 0 表示整份拉取。游标落后于已清理的删除标记、或数据库换过代，返回 { resync }。
export async function readChanges(env, userId, { since, generation, limit = SYNC_LIMITS.pullLimit }, now = Date.now()) {
  const db = env.USER_DB;
  // 游标和这批行取自同一 D1 事务，避免并发上传时回包先看到行、后推进游标。
  const [, stateResult, itemResult, folderResult, memberResult] = await db.batch([
    ...syncStateStatements(db, userId, now),
    db.prepare(`SELECT item_key, added_at, note, note_rev, deleted, cleared_seq, seq FROM fav_items
      WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`).bind(userId, since, limit),
    db.prepare(`SELECT folder_id, name, sort_order, created_at, deleted, cleared_seq, seq FROM fav_folders
      WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`).bind(userId, since, limit),
    db.prepare(`SELECT item_key, folder_id, added_at, deleted, seq FROM fav_memberships
      WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`).bind(userId, since, limit),
  ]);
  const state = syncStateFromResult(stateResult);
  if (!state) return { inactive: true };
  if (since > 0 && (generation !== state.generation || since < state.purgedBeforeSeq || since > state.seq)) {
    return { resync: true, generation: state.generation };
  }
  const lists = [rows(itemResult), rows(folderResult), rows(memberResult)];
  // 某张表取满 limit 时，只能确定它最后一行之前的变化都已取到。
  let cutoff = Infinity;
  for (const list of lists) if (list.length >= limit) cutoff = Math.min(cutoff, Number(list[list.length - 1].seq));
  const seqs = lists.flatMap(list => list.map(row => Number(row.seq))).filter(seq => seq <= cutoff).sort((a, b) => a - b);
  if (seqs.length > limit) cutoff = seqs[limit - 1];
  const keep = row => Number(row.seq) <= cutoff;
  const more = cutoff !== Infinity;
  return {
    generation: state.generation,
    cursor: more ? cutoff : state.seq,
    more,
    presetsSeeded: state.presetsSeeded,
    items: lists[0].filter(keep).map(itemFromRow),
    folders: lists[1].filter(keep).map(folderFromRow),
    memberships: lists[2].filter(keep).map(memberFromRow),
  };
}
