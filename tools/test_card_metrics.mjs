import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SqliteD1, readMigrations, readMigrationsFrom } from './sqlite-d1-test-harness.mjs';
import { onRequest as receive } from '../functions/api/card-metrics.js';
import { onRequestGet } from '../functions/api/site-metrics.js';
import { onRequest as report } from '../functions/api/site-metrics/report.js';
import { parseCardBatch } from '../site/assets/card-metrics-contract.js';
import { cardDay, cardDate, firstCardDay } from '../functions/_card_time.js';
import { cleanCardMetrics } from './site-metrics-maintenance/worker.js';
import { createCardQueue } from '../site/assets/app/card-queue.js';

const cfg = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')).env;
const dbs = cfg.production.d1_databases;
assert.equal(dbs.filter(db => db.binding === 'CARD_DB').length, 1);
assert.equal(new Set(dbs.map(db => db.database_id)).size, dbs.length);
assert.ok(!cfg.preview.d1_databases?.some(db => db.binding === 'CARD_DB'));
assert.equal(cfg.preview.vars.CARD_METRICS_ENABLED, 'false');
const maintenance = JSON.parse(await readFile(new URL('./site-metrics-maintenance/wrangler.jsonc', import.meta.url), 'utf8'));
assert.equal(maintenance.d1_databases.find(x => x.binding === 'CARD_DB').database_id, dbs.find(x => x.binding === 'CARD_DB').database_id);

const origin = 'https://cards.example.test';
const db = new SqliteD1(await readMigrationsFrom('migrations-cards', '0001_card_activity.sql'));
const community = new SqliteD1(await readMigrations('0005_site_metrics.sql'));
const now = Date.parse('2026-12-31T16:00:00Z');
assert.equal(cardDate(cardDay(now - 1)), '2026-12-31');
assert.equal(cardDate(cardDay(now)), '2027-01-01');
assert.equal(cardDate(firstCardDay(Date.parse('2027-04-01T00:00:00+08:00'))), '2027-01-02');

function fakeBooks() {
  const books = [{ id:'a' }, { id:'b' }, { id:'c', nsfw:true }, { id:'d', dataUrl:'external' }];
  const index = Object.fromEntries(books.map(({id}) => [id,{id,shareable:true}]));
  const e = {id:'e', shareable:true};
  const docs = {
    'codexes.json':books, 'share-index.json':{schema:1,codexes:index},
    'share/a.json':{schema:1, id:'a', shareable:true, entries:{ e, old:e, hidden:{id:'hidden',shareable:false}, titleOnly:{id:'titleOnly',titleOnly:true} }},
    'share/b.json':{schema:2, id:'b', shareable:true, bucketHash:'sha256-mod',buckets:1,bucketIds:['00']},
    'share/b/00.json':{schema:2, id:'b', bucket:'00', shareable:true, entries:{ e }},
  };
  const digest = data => createHash('sha256').update(data).digest('hex');
  const objects = new Map();
  const files = {};
  let identity = 'r2-cas-v2\n';
  for (const name of Object.keys(docs).sort()) {
    const bytes = Buffer.from(JSON.stringify(docs[name]));
    const hash = digest(bytes);
    objects.set('data/objects/sha256/'+hash.slice(0,2)+'/'+hash+'.json',bytes);
    files[name] = { sha256:hash, size:bytes.byteLength };
    identity += name+'\0'+hash+'\0'+bytes.byteLength+'\n';
  }
  const contentHash = digest(identity);
  const release = 'r2-'+contentHash;
  const manifest = 'data/v2/releases/'+release+'/manifest.json';
  objects.set(manifest,Buffer.from(JSON.stringify({contentHash,files,release,schemaVersion:2})+'\n'));
  objects.set('data/v2/current.json',Buffer.from(JSON.stringify({
    schemaVersion:2,release,contentHash,manifest,publishedAt:'2026-12-31T00:00:00Z',operationId:'0'.repeat(32),
  })));
  const calls=[];
  return { release,objects,calls, async get(key) {
    calls.push(key);
    const body=objects.get(key);
    return body ? {body,size:body.byteLength} : null;
  }};
}

const bucket = fakeBooks();
const env = {
  CARD_DB:db, COMMUNITY_DB:community, SITE_METRICS_ENABLED:'true', CARD_METRICS_ENABLED:'true',
  CARD_STARS_ENABLED:'true', ATLAS_DATA_POINTER:'v2/current.json', ATLAS_DATA_BUCKET:bucket,
  ATLAS_DATA_HOSTS:'cards.example.test', SITE_METRICS_READ_TOKEN:'a'.repeat(43),
  SITE_METRICS_READ_TOKEN_EXPIRES_AT:'2027-03-01T00:00:00Z',
};
const body = { v:1,r:bucket.release,a:[['a','e',2,1],['b','e',0,1]] };
const send = (value=body, opts={}) => receive({ env:{...env,...opts.env},
  request:new Request(origin+'/api/card-metrics'+(opts.suffix||''),{
    method:'POST',headers:{origin,'content-type':'application/json',...opts.headers},
    body:typeof value==='string'?value:JSON.stringify(value),
  })});
const get = (vars={},headers={}) => onRequestGet({env:{...env,...vars},request:new Request(origin+'/api/site-metrics',{headers})});
const read = (headers={}, auth=true) => report({env,request:new Request(origin+'/api/site-metrics/report',{
  headers:{'x-atlas-report':'card-daily-v1', ...(auth ? {authorization:'Bearer '+env.SITE_METRICS_READ_TOKEN}:{}),...headers},
})});
const totals = () => db.rows('SELECT book, entry, copies, adds FROM card_daily WHERE day = ? ORDER BY book',cardDay(now));
const realNow=Date.now;
try {
  Date.now=()=>now;
  for (const invalid of [null, {}, {...body,t:1}, {...body,v:2}, {...body,r:'old'}, {...body,a:[]},
    ...[[0],['a','e',0,0],['a','e',1,-1],['a','e',1.5,0],['a','e',17,0],['a','e',true,0],['a','','1',0],
      ['a','e',1,0,'text'],['book key','x',1,0]].map(row=>({...body,a:[row]})),
    {...body,a:[body.a[0],body.a[0]]}]) assert.equal(parseCardBatch(invalid),null);
  assert.equal((await get()).headers.get('x-atlas-cards'),'both');
  assert.equal((await get({CARD_STARS_ENABLED:'false'})).headers.get('x-atlas-cards'),'copy');
  for (const vars of [{CARD_DB:null},{ATLAS_DATA_BUCKET:null},{ATLAS_DATA_HOSTS:'*'},{CARD_METRICS_ENABLED:'false'},{SITE_METRICS_ENABLED:'false'}]) {
    assert.equal((await get(vars)).headers.get('x-atlas-cards'),null);
    assert.equal((await send(body,{env:vars})).status,403);
  }
  for (const headers of [{dnt:'1'},{'sec-gpc':'1'},{origin:'https://other.test'},{cookie:'test'},{referer:origin},{'sec-fetch-site':'cross-site'}])
    assert.equal((await send(body,{headers})).status,403);
  assert.equal((await send(body,{suffix:'?x=1'})).status,403);
  assert.equal((await send(body,{headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await send('x'.repeat(2049))).status,413);
  assert.equal((await send({...body,other:true})).status,400);
  assert.deepEqual(db.rows('SELECT * FROM card_window'),[]);
  assert.equal((await send(body,{env:{CARD_DB:new SqliteD1('')}})).status,503);
  assert.equal((await send({...body,r:'r2-'+'1'.repeat(64)})).status,204);
  assert.deepEqual(totals(),[]);
  const mixed={...body,a:[...body.a,['a','old',1,0],['a','hidden',1,0],['c','e',1,0],['d','e',1,0],['a','titleOnly',1,0],['unknown','e',1,0]]};
  assert.equal((await send(mixed)).status,204);
  assert.deepEqual(totals(),[{book:'a',entry:'e',copies:2,adds:1},{book:'b',entry:'e',copies:0,adds:1}]);
  const before=bucket.calls.length;
  assert.equal((await send(body,{env:{CARD_STARS_ENABLED:'false'}})).status,204);
  assert.deepEqual(bucket.calls.slice(before),['data/v2/current.json']);
  assert.deepEqual(totals().map(r=>[r.copies,r.adds]),[[4,1],[0,1]]);
  const broken=fakeBooks();
  broken.objects.delete('data/v2/current.json');
  assert.equal((await send(body,{env:{ATLAS_DATA_BUCKET:broken}})).status,503);
  assert.deepEqual(totals().map(r=>[r.copies,r.adds]),[[4,1],[0,1]]);
  db.sqlite.exec('UPDATE card_window SET batches=240');
  assert.equal((await send()).status,429);
  db.sqlite.exec('UPDATE card_window SET batches=100, actions=960');
  assert.equal((await send()).status,429);
  assert.equal((await read({},false)).status,401);
  assert.equal((await read({'x-atlas-day':'2027-01-02'})).status,400);
  assert.equal((await read({'x-atlas-day':'2026-11-31'})).status,400);
  assert.equal((await read({'x-atlas-after':'a/b/c'})).status,400);
  const reply=await (await read()).json();
  assert.equal(reply.day,'2027-01-01');
  assert.deepEqual(reply.totals,{cards:2,copies:4,adds:2});
  assert.equal(reply.next,null);
  assert.deepEqual(community.rows('SELECT * FROM site_metric_counts'),[]);
  const insert=db.sqlite.prepare('INSERT INTO card_daily VALUES (?,?,?,?,?)');
  for (let i=0;i<503;i++) insert.run(cardDay(now),'z','entry'+i,1,0);
  const p1=await (await read()).json();
  const p2=await (await read({'x-atlas-after':p1.next})).json();
  assert.equal(p1.totals.cards,505);
  assert.equal(p1.rows.length,500);
  assert.equal(p2.rows.length,5);
  assert.equal(p2.next,null);
  assert.deepEqual([...p1.rows,...p2.rows],totals());
  insert.run(firstCardDay(now),'a','e',1,0);
  for(let i=0;i<2003;i++)insert.run(firstCardDay(now)-1,'a','e'+i,1,0);
  assert.equal((await read({'x-atlas-day':cardDate(firstCardDay(now)-1)})).status,400);
  const cleanupDb={prepare(sql){return {bind(...values){return {async run(){
    return {success:true,meta:db.sqlite.prepare(sql).run(...values)};
  }}}}}};
  assert.equal((await cleanCardMetrics({CARD_DB:cleanupDb},now)).changedRows,2003);
  assert.equal(db.rows('SELECT count(*) n FROM card_daily')[0].n,506);
} finally { Date.now=realNow; }

let allowed=true;
const doc=Object.assign(new EventTarget(),{visibilityState:'visible'});
const calls=[];
const host=Object.assign(new EventTarget(),{
  document:doc,AbortController,Date,setTimeout,clearTimeout,
  async fetch(path,opts){calls.push([path,opts]);return {status:204}},
});
const q=createCardQueue(()=>allowed,host);
const ref=[body.r,'a','e'];
q.add(ref,false);q.add(ref,true);
assert.equal(calls.length,0);
doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));host.dispatchEvent(new Event('pagehide'));
assert.equal(calls.length,1);
assert.equal(calls[0][0],'/api/card-metrics');
const opts=calls[0][1];
assert.equal(opts.credentials,'omit');assert.equal(opts.referrerPolicy,'no-referrer');assert.equal(opts.keepalive,true);
assert.deepEqual(JSON.parse(opts.body),{v:1,r:body.r,a:[['a','e',1,1]]});
doc.visibilityState='visible';q.add(ref,true);allowed=false;q.flush();allowed=true;q.flush();
assert.equal(calls.length,1);
q.add(ref,false);q.clear();q.flush();
assert.equal(calls.length,1);
for (let i=0;i<16;i++) q.add(ref,false);
assert.equal(calls.length,2);
assert.deepEqual(JSON.parse(calls[1][1].body).a,[['a','e',16,0]]);
for (let i=0;i<7;i++){q.add(ref,true);q.flush()}
assert.equal(calls.length,6);
q.clear();
console.log('PASS card activity: public catalog, delivery, privacy, Beijing days, counts, limits, reports and cleanup');
