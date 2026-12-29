import { json, validId } from '../_lib.js';
import { readImage } from '../_zh-source.js';

// 公开接口只读取当前作品当前图的译文，不接受任意提示词，不创建任务。
export async function onRequestGet({env,request}) {
  const q = new URL(request.url).searchParams;
  const id = q.get('id') || '', index=q.get('image') || '0';
  const empty = () => json({ok:true,fields:[],pending:false});
  if (!validId(id) || !/^\d{1,2}$/.test(index) || Number(index)>=25) return empty();
  try {
    const data=await readImage(env,id,Number(index));
    return data ? json({ok:true,...data},200,{'cache-control':'private, no-store'}) : empty();
  } catch {return empty();}
}
