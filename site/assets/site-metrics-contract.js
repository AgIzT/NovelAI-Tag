import { PERF_MAX_PER_BATCH, validPerformanceEvent } from './performance-contract.js';

export const MAX_SITE_METRIC_EVENTS = 16;

export const SITE_METRIC_DETAILS = Object.freeze({
  search_success: Object.freeze(['codex', 'site', 'favorites']),
  search_empty: Object.freeze(['codex', 'site', 'favorites']),
  copy_success: Object.freeze(['prompt', 'text']),
  community_return: Object.freeze(['shown', 'yes', 'no', 'skip', 'removed']),
  share_success: Object.freeze(['native', 'link']),
  export_success: Object.freeze(['favorites_json', 'favorites_text', 'favorites_recovery', 'relay_json']),
  frontend_error: Object.freeze(['runtime', 'syntax', 'promise', 'resource', 'clipboard', 'share', 'export', 'search_data']),
});

function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function validSiteMetric(name, detail) {
  if (name === 'diag1') return typeof detail === 'string' && detail.length <= 48
    && /^(?:old\.)?(?:page\.(?:code|resource)|(?:first|repeat)\.(?:boot|view|search)\.(?:type|reference|range|syntax|unknown|other|promise|resource)|search\.(?:zh_read|zh_timeout|zh_queue|book_read|book_stall|book_limit|book_process|community|external|partial|uncertain))$/.test(detail);
  return typeof name === 'string' && typeof detail === 'string'
    && Object.hasOwn(SITE_METRIC_DETAILS, name)
    && SITE_METRIC_DETAILS[name].includes(detail);
}

export function parseSiteMetrics(value, { performance = false } = {}) {
  if (!exactKeys(value, ['v', 'events']) || value.v !== 1
    || !Array.isArray(value.events) || !value.events.length
    || value.events.length > MAX_SITE_METRIC_EVENTS) return null;
  let count = 0;
  if (!value.events.every(event => exactKeys(event, ['name', 'detail'])
    && (validSiteMetric(event.name, event.detail)
      || (performance && validPerformanceEvent(event.name, event.detail) && ++count <= PERF_MAX_PER_BATCH)))) return null;
  return value.events.map(({ name, detail }) => ({ name, detail }));
}
