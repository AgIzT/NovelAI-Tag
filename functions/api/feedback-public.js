'use strict';

import { err, json } from '../_lib.js';
import { readPublicFeedback } from '../_feedback.js';

export async function onRequestGet(context) {
  const { env } = context;
  if (!env.STRINGS_BUCKET) return err('服务端未绑定存储桶 STRINGS_BUCKET', 503);

  let index;
  try { index = await readPublicFeedback(env); }
  catch (error) { return err(error.message || '公开反馈暂时读不到，稍后再试', error.status || 503); }
  const items = index.items;
  const closed = items.filter(item => (
    item.progressStatus === 'completed' || item.progressStatus === 'declined'
  )).length;

  return json({
    ok: true,
    updatedAt: index.updatedAt,
    summary: {
      total: items.length,
      open: items.length - closed,
      closed,
    },
    items,
  });
}
