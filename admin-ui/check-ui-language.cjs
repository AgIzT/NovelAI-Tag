/* 离线检查已登记的界面译文。仅遍历主站界面源码和本地 JSON。
   复用 Vue 工具链自带的解析器。node admin-ui/check-ui-language.cjs
   --json 输出机器可读报告，--record-checkpoint 显式记录本地候选稿的变更检测基准，不表示母语或发布审核通过。 */
const crypto = require('node:crypto')
const root = require('node:path').resolve(__dirname,'..')+'/'
const fs = require('fs'),path=require('path')
const babel=require('@babel/parser')
const vue=require('@vue/compiler-dom')
const cn=s=>/[\u3400-\u9fff]/.test(s)
const records=[], markup = new Map(), callErrors=[]
let file,src,block
const fmt=x=>x.replace(/\r\n/g,'\n')
const impl=(n,kind,value,extra={})=>{
  if(value&&cn(value)){
   const s=n.loc?.start?.offset??n.start, end=n.loc?.end?.offset??n.end
   const start=s+block
   const item={file,kind,start,end:end+block,value,ln:src.slice(0,start).split('\n').length,...extra}
   records.push(item)
  }
}
function walk(n,ctx,depth=0,parent=null,role='',calls=[],dims=[]){
 if(!n||typeof n!='object'||!n.type)return
 let kw={ctx,depth,direct:parent?.callee?.name || parent?.callee?.property?.name,
  sense:parent?.callee?.name==='uiText' && parent.arguments[1]?.type==='StringLiteral' ? parent.arguments[1].value : null,scope:(parent?.type||'')+'.'+role,fun:calls.at(-1),prop:dims.at(-1)}
 if(n.type==='CallExpression' && n.arguments[0]?.type==='StringLiteral' && !n.arguments.some(a=>a.type==='SpreadElement')){
   const key=n.arguments[0].value, fn=n.callee.name
   if(fn==='uiMsg'||fn==='uiCount'){
     const filled=n.arguments.length-1
     const ids=[...key.matchAll(/\{(\d+)\}/g)].map(m=>Number(m[1]))
     const valid=fn==='uiMsg' ? ids.length>0 && new Set(ids).size===filled && ids.every(i=>i<filled)
                       : filled===1 && key.split('{count}').length===2
     if(!valid)callErrors.push('检查参数数量 '+file+':'+src.slice(0,n.start+block).split('\n').length+' / '+key)
   }
 }
 if(n.type==='StringLiteral')impl(n,'s',n.value,kw)
 if(n.type=='TemplateLiteral'){
   const s=n.quasis.map((q,i)=>(q.value.cooked??q.value.raw)+(i<n.expressions.length?'{'+i+'}':'')).join('')
   impl(n,'t',s,{...kw,slots:n.expressions.map(e=>[e.start+block,e.end+block]),parts:n.quasis.map(q=>q.value.cooked||'')})
 }
 if(n.type==='ObjectProperty')dims=dims.concat(n.key.name||n.key.value)
 if(n.type==='VariableDeclarator')dims=dims.concat(n.id.name)
 if(n.type==='AssignmentExpression')dims=dims.concat(n.left.property?.name||n.left.name)
 if(n.type==='CallExpression'||n.type==='NewExpression')calls=calls.concat(n.callee.name||n.callee.property?.name)
 if(/Function|Method/.test(n.type))depth++
 for(const [k,sub]of Object.entries(n)){
  if(['loc','leadingComments','trailingComments','innerComments','tokens'].includes(k))continue
  if(Array.isArray(sub))sub.forEach(o=>walk(o,ctx,depth,n,k,calls,dims))
  else if(sub&&sub.type)walk(sub,ctx,depth,n,k,calls,dims)
 }
}
function script(s,offset,ctx){
 if(!cn(s))return
 block=offset
 try{walk(babel.parse(s,{sourceType:'module',allowReturnOutsideFunction:true}),ctx)}
 catch(e){
  try{walk(babel.parseExpression(s),ctx)}
  catch(err){throw Error('检查语法 '+file+' @ '+offset+': '+err.message)}
 }
}
const attrLang=['placeholder','title','aria-label','aria-description','alt','data-tooltip','data-tip','label','hint','loading-text','empty-text','subtitle','text','confirm-text','description']
function render(n,ctx,parent=null,region=''){
 block=0
 if(n.type===1){
  if(ctx==='html'){
    const id=n.props.find(x=>x.name==='id')?.value?.content
    if(id&&(/dialog|^section$|^aside$|^template$/i.test(n.tag)||/Panel|mask|layer|modal|settings|lightbox|toolbar|tooltip|overlay|picker|onboarding/i.test(id)))region=id
    if(['script','style'].includes(n.tag)){
      if(n.tag==='script'&&n.children[0]?.type===2&&!n.props.some(x=>x.value?.content==='application/json'))script(n.children[0].content,n.children[0].loc.start.offset,'inline')
      return
    }
  }
  for(const p of n.props){
   block=0
   if(p.type===6&&p.value&&cn(p.value.content)){
    impl(p,'a',p.value.content,{ctx,tag:n.tag,attr:p.name,region,safe:attrLang.includes(p.name),node:n.loc.start.offset})
   }
   if(ctx==='vue'&&p.type===7&&p.exp)script(p.exp.loc.source,p.exp.loc.start.offset,'bind')
  }
 }
 if(n.type===2&&cn(n.content))impl(n,'text',n.content.trim(),{ctx,tag:parent?.tag,node:parent?.loc.start.offset,region})
 if(n.type===5&&ctx==='vue')script(n.content.loc.source,n.content.loc.start.offset,'interp')
 for(const q of n.children||[])render(q,ctx,n,region)
}
function add(name){
 file=name;src=fmt(fs.readFileSync(root+name,'utf8')); if (name.endsWith('.html')) markup.set(name,src)
 if(name.endsWith('.js'))script(src,0,'script')
 if(name.endsWith('.vue')){
   const doc=vue.parse(src,{parseMode:'sfc',isNativeTag:()=>true})
   for(const n of doc.children){
    if(n.tag==='script')script(n.children[0].content,n.children[0].loc.start.offset,n.props.find(p=>p.name==='setup')?'setup':'normal')
    if(n.tag==='template')render(n,'vue')
   }
 }
 if(name.endsWith('.html')){
   const doc=vue.parse(src,{parseMode:'html',isNativeTag:()=>true,onError:()=>{}})
   render(doc,'html')
 }
}
for(const name of ['site/index.html','site/404.html','site/assets/app.js','site/assets/beta-banner.js','site/assets/data-source.js','site/assets/data-release.js'])add(name)
for(const start of ['site/assets/app','site/assets/community','submissions-ui/src']){
 for(const f of fs.readdirSync(root+start,{recursive:true})){
  const name=f.replaceAll('\\','/')
  if(name.startsWith('generated/')||/^(edit|edit-core)\.js$/.test(name)&&start==='site/assets/app')continue
  if(/\.(js|vue)$/.test(name))add(start+'/'+name)
 }
}

const sha = text => crypto.createHash('sha256').update(text).digest('hex').slice(0,20)
const srcDir = path.join(root,'site/assets/ui-locales/ko')
const reviewedFile = path.join(__dirname,'ui-review.ko.json')
const previous = fs.existsSync(reviewedFile) ? JSON.parse(fs.readFileSync(reviewedFile, 'utf8')) : {}
const loaded = {}, all = new Map(), references = new Map()
const raw = new Map(), pending=new Map()
const errors=[...callErrors], notices=[]
const review = { critical:{}, constants:{} }
const critical = /注销|删除|移除|清空|不再保留|不可撤销|无法撤销|覆盖|撤回|合并|恢复方式|恢复操作|开始新|隐私|匿名|公开|强制|授权|我同意|确认|退出|同意|同步方式|放弃|NSFW|R18G|18\s*岁|成年|成人|分级|未保存|丢失|验证码|永久|实名认证|更换邮箱/
const placeholders = text => (text.match(/\{[a-zA-Z0-9]+\}|\$[0-9]+/g)||[]).sort().join(' ')
const groups = ['base','help','account','compose','mine','relay','hub','tools','backup','library','blocking','events','report']
for (const g of groups) {
  const body = fmt(fs.readFileSync(path.join(srcDir,g+'.json'),'utf8')).trim()
  const data = JSON.parse(body)
  if (!data || Array.isArray(data) || !Object.keys(data).length || body!==JSON.stringify(data,null,2))
    errors.push('格式或重复键 '+g)
  loaded[g]=data
  for(const [key,value] of Object.entries(data)){
    if (typeof value!=='string' || !value.trim() || /[<>&"]/.test(value) || placeholders(key)!==placeholders(value))
      errors.push('译文内容或变量 '+g+' / '+key)
    if (all.has(key) && all.get(key)!==value) errors.push('同一原文存在不同译文，请标注用途 '+key)
    all.set(key,value)
    if(critical.test(key))review.critical[g+' / '+key]=sha(value)
  }
}
function addRaw(row){
  if(row.file.endsWith('404.html')||row.file.endsWith('beta-banner.js')||row.file.includes('ui-language-choice.js'))return
  if(!raw.has(row.file))raw.set(row.file,new Map())
  raw.get(row.file).set(sha(row.value),row)
}
function register(row,key,g){
  const location=row.file+':'+row.ln
  const from=references.get(key)||[]
  from.push(location);references.set(key,from)
  const selected=g?[g,...(g!=='report'?['base']:[])]:groups
  if(!selected.some(group=>Object.hasOwn(loaded[group]||{},key))){
    if(!pending.has(key))pending.set(key,{key,group:g||'按调用位置确认',sources:[]})
    pending.get(key).sources.push(location)
  }
}
function vueGroup(f){
  // 参考来源同时由新投稿和我的投稿渲染，公共副本必须在基础表里。
  if(/\/(ReturnSources\.vue|return-choice\.js)$/.test(f))return 'base'
  const dir=f.split('/')
  if(dir.length===3)return 'mine'
  return ({composer:'compose',favorites:'library'})[dir[2]]||dir[2]
}
function nativeGroup(file) {
  const name=path.basename(file)
  if(file.includes('assets/community/')){
    if (/^owner-records/.test(name)) return 'mine'
    if (/^(inspector|params-core|png-metadata)/.test(name)) return 'tools'
    return 'compose'
  }
  if (/^(account-|favorites-sync)/.test(name)) return 'account'
  if (/^favorites-(backup|origin|transfer|pickup)/.test(name)) return 'backup'
  if (/^favorites-(quick|library-core|panels)/.test(name)) return 'library'
  if (/^birthday-wall/.test(name)) return 'events'
  if (/^tag-relay/.test(name)) return 'relay'
  if (/^content-blocking/.test(name)) return 'blocking'
  if (/^community-hub/.test(name)) return 'hub'
  if (/^report/.test(name)) return null
  return 'base'
}
for (const row of records) {
  const f=row.file,k=row.value,where=f+':'+row.ln
  if(f==='site/404.html'||f==='site/assets/beta-banner.js')continue
  if(row.ctx==='html'){
    if(row.kind==='a'&&!row.safe)continue
    if(['法典','图鉴','简体中文','-背景','path:构图'].includes(k))continue
    const node=markup.get(f).slice(row.node).split('>',1)[0]
    if(!/data-(?:ui|l10n|report-ui)\b|^<title/.test(node))
      errors.push('未标注页面文案 '+where+' / '+k)
    const group=node.includes('data-report-ui')?'report':node.match(/data-l10n="(\w+)"/)?.[1]|| (node.includes('data-ui-open')?'help':'base')
    register(row,k,group)
    continue
  }
  if(row.ctx==='vue'&&(row.kind==='text'||row.safe)){
    errors.push('Vue 界面文案未登记 '+where+' / '+k)
    continue
  }
  const call=row.direct||row.fun
  if(['uiText','t','uiMsg','uiCount','tr'].includes(call)){
    const g=call==='tr'?'report':f.startsWith('submissions-ui/src/')?vueGroup(f):nativeGroup(f)
    register(row,(row.sense?row.sense+'|':'')+k,g)
  } else addRaw(row)
}
for (const [f,entries] of raw) {
  review.constants[f]=[...entries.keys()].sort()
  for (const [code,row] of entries)if(!previous.constants?.[f]?.includes(code))
    notices.push({source:f+':'+row.ln,text:row.value.slice(0,140)})
}
const changes=Object.keys(review.critical).filter(k=>review.critical[k]!==previous.critical?.[k])
const retired=Object.keys(previous.critical||{}).filter(k=>!Object.hasOwn(review.critical,k))
const baseline=process.argv.includes('--record-checkpoint')
if(baseline){
  if (pending.size||errors.length)throw Error('先处理缺译和结构问题，未覆盖基准')
  if(process.argv.includes('--json'))throw Error('不能在报告模式下改写复核基准')
  fs.writeFileSync(reviewedFile,JSON.stringify(review,null,2)+'\n')
  console.log('已保存待发布候选对照基准。仍需审核方确认语义。')
}
const report={
  summary:{language:'ko',groups:groups.length,keys:all.size,staticReferences:[...references.values()].reduce((s,v)=>s+v.length,0),
    referencedKeys:references.size,critical:Object.keys(review.critical).length,missing:pending.size,
    reviewChanged:changes.length+retired.length,newLiterals:notices.length,errors:errors.length},
  pending:[...pending.values()],changed:changes,retired,manualCheck:notices,errors
}
if(process.argv.includes('--json'))process.stdout.write(JSON.stringify(report,null,2)+'\n')
else if(!baseline){
  const r=report.summary
  console.log('韩语界面 | '+r.groups+' 组 | '+r.keys+' 个原文和用途 | '+r.staticReferences+' 处静态使用 | '+r.critical+' 项重点对照')
  console.log('缺译 '+r.missing+' | 重点变更 '+r.reviewChanged+' | 新增未标注文案或业务常量 '+r.newLiterals+' | 结构错误 '+r.errors)
  for(const row of pending.values())console.log('待补译',row.group,row.key,row.sources.join(', '))
  for(const item of changes)console.log('待复核',item)
  for(const item of retired)console.log('已移出重点清单',item)
  for(const item of notices)console.log('核对用途',item.source,item.text)
  for(const error of errors)console.error(error)
}
if(!baseline&&(errors.length||pending.size||changes.length||retired.length||notices.length))process.exitCode=1
