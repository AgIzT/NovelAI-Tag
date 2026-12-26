// 修改审始终携带修改版本，避免把上次读到的决定用在作者的新修改上。
import { D } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';

function setCount(n) {
  if (D.overview?.submissions) D.overview.submissions.amendments = Math.max(0, n);
}

export async function loadAmendments(signal) {
  const a = D.amendments;
  const revision = a.revision;
  a.loading = true;
  a.error = '';
  try {
    const data = await v2('amendments', {}, { signal });
    if (signal.aborted || a.revision !== revision || a.saving) return;
    a.items = data.items;
    a.loaded = true;
    setCount(data.total);
  } catch (error) {
    if (!signal.aborted) a.error = error.message;
  } finally {
    if (!signal.aborted) a.loading = false;
  }
}

export function decideAmend(item, decision, reason = '') {
  const a = D.amendments;
  const verb = decision === 'approve' ? '通过' : '退回';
  const index = a.items.indexOf(item);
  if (index < 0 || (decision === 'reject' && !reason.trim())) return;
  const label = verb + '「' + item.title + '」的修改';
  save(label, {
    ids: [item.id],
    apply() {
      a.revision++;
      a.saving++;
      a.items = a.items.filter(one => one.id !== item.id || one.amendment.id !== item.amendment.id);
      setCount(a.items.length);
    },
    revert() {
      a.revision++;
      a.saving--;
      if (!a.items.some(one => one.id === item.id)) a.items.splice(Math.min(index, a.items.length), 0, item);
      setCount(a.items.length);
    },
    request: () => v2Post('amendments/' + decision, { id: item.id, amendmentId: item.amendment.id,
      ...(item.amendment.artwork && { artworkReviewed: true }), ...(reason && { reason: reason.trim() }) }),
    done(data) {
      a.revision++;
      a.saving--;
      if (decision === 'approve') D.items.delete(item.id);
      if (!a.saving) {
        a.items = data.items;
        setCount(data.total);
      }
    },
  });
  toast('已' + label);
}
