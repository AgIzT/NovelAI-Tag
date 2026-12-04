import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { importStatements } from '../functions/_store.js';

// 投稿、反馈记录的存储开关测试夹具。TEST_STORE=d1 时，接口测试改用建好记录表、开关拨到 d1 的内存 D1；
// 默认 r2，旧测试照原样跑。
// 项目检查清单不给子进程传环境变量，所以也认命令行参数 --store=d1。
export const TEST_STORE = process.env.TEST_STORE === 'd1' || process.argv.includes('--store=d1') ? 'd1' : 'r2';

// 只建记录表和开关：其它表（限频、名额、点赞）缺席时各功能照旧回落，和旧测试不绑 D1 时一致。
export const STORE_MIGRATION = await readMigrations('0009_submissions_feedback.sql');

export function storeDb(mode = TEST_STORE, extraSql = '') {
  const db = new SqliteD1([STORE_MIGRATION, extraSql].join('\n'));
  db.sqlite.prepare("UPDATE store_settings SET value = ? WHERE name = 'community_store'").run(mode);
  return db;
}

// r2 下什么都不加，保持旧测试的 env 不变。
export function storeEnv() {
  return TEST_STORE === 'd1' ? { COMMUNITY_DB: storeDb() } : {};
}

// 按当前开关放一条现成记录：r2 写旧状态目录，d1 直接进表。
export async function seedRecord(env, kind, status, record, { key, revision = 1 } = {}) {
  if (TEST_STORE === 'd1') {
    await env.COMMUNITY_DB.batch(importStatements(env, kind, { id: record.id, status, revision, record }));
    return;
  }
  await env.STRINGS_BUCKET.put(key || `${kind}/${status}/${record.id}.json`, JSON.stringify(record));
}
