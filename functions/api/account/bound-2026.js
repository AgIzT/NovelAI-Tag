'use strict';

import { json } from '../../_lib.js';
import { accountsReady, readSession, serverError, sessionHeaders, signedOut, unavailable } from '../../_account.js';

// 本人在 2026 合订本里的位置：注册的页码和各篇投稿的编号。两样都没有时 card 为 null，前端什么都不显示。
export async function onRequestGet(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  try {
    const session = await readSession(env, request);
    if (!session) return signedOut();
    return json({ ok: true, userId: session.user.id, card: await readCard(env, session.user.id) }, 200, sessionHeaders(session));
  } catch (error) {
    return serverError('bound 2026 failed', error);
  }
}

async function readCard(env, userId) {
  const db = env.USER_DB;
  try {
    const [pages, works] = await db.batch([
      db.prepare('SELECT page FROM bound_2026_pages WHERE user_id = ?').bind(userId),
      db.prepare(`SELECT w.no FROM submission_owners s JOIN bound_2026_works w ON w.submission_id = s.submission_id
        WHERE s.user_id = ? ORDER BY w.no`).bind(userId),
    ]);
    const card = { page: pages.results[0]?.page ?? null, works: works.results.map(row => row.no) };
    return card.page || card.works.length ? card : null;
  } catch (error) {
    // 账号库还没建表时按没有卡处理。
    if (/no such table:\s*bound_2026_/i.test(String(error?.message || error))) return null;
    throw error;
  }
}
