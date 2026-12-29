import { formatFileSize, generateId } from './constants.js';
import { dayKey } from './catalog.js';
import { backupSnapshot, isEncrypted } from './storage.js';
import { exportArchive, readBackup } from './archive.js';
import { sameBlob } from './compare.js';

const MiB = 1024 ** 2;
const jsonSize = value => new Blob([JSON.stringify(value)]).size;
const format = 'cute-diary-volumes';

// 每篇日记和附件一起装卷。同卷共享的附件只打包一次，跨卷分别存储。
export function planVolumes(snapshot, mode, limit = 3800 * MiB) {
  if (snapshot.missing) throw new Error('请先补齐待恢复或缺失的附件');
  if (!snapshot.diaries.length) throw new Error('请先保存日记');
  const sizes = new Map(snapshot.records.map(r=>[r.id,
    (r.blob?.size || 0) + (r.thumbBlob?.size || 0) + (r.body?.size || 0) +
    (r.parts || []).reduce((sum,p)=>sum+p.size,0) + 2048]));
  const base = 8192 + jsonSize(snapshot.books);
  const groups = [];
  const rows = [...snapshot.diaries].sort((a,b)=>dayKey(a).localeCompare(dayKey(b)));
  for (const d of rows) {
    const year = mode === 'year' ? dayKey(d).slice(0,4) : '';
    const weight = seen => jsonSize(d) + 128 + d.media.reduce((n,m)=>n+(seen?.has(m.id)?0:sizes.get(m.id)),0);
    let group = groups.at(-1);
    if (!group || group.year!==year || group.bytes+weight(group.ids)>limit || group.ids.size+d.media.length>32760) {
      group = { year, diaries:[], ids:new Set(), bytes:base };
      groups.push(group);
    }
    group.bytes += weight(group.ids);
    if (group.bytes>limit || d.media.length>32760) {
      throw new Error('「'+(d.title || dayKey(d))+'」单篇及其附件超出本卷上限。请选择更大容量，或另存原视频后压缩。');
    }
    group.diaries.push(d);
    d.media.forEach(m=>group.ids.add(m.id));
  }
  if (groups.length>65534) throw new Error('卷数超出上限，请选择更大容量');
  const id = generateId('set');
  const meta = { format, id, total:groups.length, count:rows.length };
  const parts = groups.map(({diaries,ids,bytes,year},i)=>{
    const index = i+1;
    const file = 'cute_diary_'+id.slice(4,12)+'_'+index+'-of-'+groups.length+(isEncrypted()?'.cdiary':'.zip');
    return {
      file, bytes, year, count:diaries.length,
      snapshot:{ ...snapshot, diaries, records:snapshot.records.filter(r=>ids.has(r.id)),
        attachments:()=>snapshot.attachments({ only:ids }),
        volume:{ id, index, total:meta.total, count:meta.count } }
    };
  });
  return { parts, manifest:{ ...meta, files:parts.map(({file,count})=>({file,count})) } };
}

export async function readFiles(files, ask) {
  const parts=[];
  let password, manifest;
  for (const file of files) {
    if (/\.json$/i.test(file.name) && file.size<8*MiB) {
      const raw = JSON.parse(await file.text());
      if (raw.format===format) {
        if (manifest) throw new Error('请只选择一份分卷清单');
        manifest=raw;
        continue;
      }
    }
    const parsed=await readBackup(file,async()=>password ??= await ask());
    if (!parsed) return null;
    parts.push(parsed);
  }
  if (parts.length===1 && !parts[0].volume && !manifest) return parts[0];
  if (!parts.length) throw new Error('仅选择了清单，请同时选择备份卷文件');
  const common=parts[0].volume;
  if (!common || manifest && (manifest.id!==common.id || manifest.total!==common.total ||
      manifest.count!==common.count || manifest.files?.length!==common.total)) throw new Error('清单不符，请选择同一组分卷');
  const seen=new Set(), media=new Map(), diaries=new Map();
  for (const part of parts) {
    const v = part.volume;
    if (v?.id!==common.id || v.total!==common.total || v.count!==common.count || seen.has(v.index) ||
        part.encrypted!==parts[0].encrypted || JSON.stringify(part.books)!==JSON.stringify(parts[0].books) ||
        manifest && manifest.files[v.index-1]?.count!==part.diaries.length) throw new Error('分卷不匹配或有重复');
    seen.add(v.index);
    for (const d of part.diaries) {
      if (diaries.has(d.id)) throw new Error('跨卷日记重复');
      diaries.set(d.id,d);
    }
    for (const rec of part.mediaRecords) {
      const old=media.get(rec.id);
      if (old && (old.type!==rec.type || !await sameBlob(old.blob,rec.blob) ||
          !await sameBlob(old.thumbBlob,rec.thumbBlob))) throw new Error('共享附件内容不一致');
      media.set(rec.id,rec);
    }
  }
  const missingParts=Array.from({ length:common.total },(_,i)=>i+1).filter(i=>!seen.has(i));
  if (!missingParts.length && diaries.size!==common.count) throw new Error('分卷总篇数不符');
  return { ...parts[0], diaries:[...diaries.values()], mediaRecords:[...media.values()], missingParts,
    volume:missingParts.length ? common : null, completeSet:missingParts.length ? 0 : common.total };
}

export function volumePanel(body, { rows, download, active, notify }) {
  const host=body.querySelector('#volumePanel');
  const unique=new Map(rows.flatMap(d=>d.media.map(m=>[m.id, m.size || 0])));
  const bytes=[...unique.values()].reduce((n,x)=>n+x,0);
  host.innerHTML=`<h3>大备份 · 分卷导出</h3>
    <p>全部手账的原附件约 ${formatFileSize(bytes)}。选择分卷方式后可估算每卷大小。${isEncrypted()?'每卷使用本机密码加密。':'各卷为明文 ZIP。'}清单只记录编号、文件名和篇数。</p>
    <div class="backup-btn-row"><select id="volumeMode" aria-label="分卷方式"><option value="year">按归属年</option>
    ${[256,512,1024,2048].map(n=>`<option value="${n}">每卷约 ${n} MB</option>`).join('')}</select>
    <button class="btn btn-paper btn-sm" id="planVolumes">生成分卷清单</button></div>
    <p class="studio-hint">共享附件随卷保存。按年分卷过大时继续拆分。请逐卷下载，导入时多选所有卷。分卷不含草稿、回收站和历史。</p>
    <div id="partList"></div>`;
  const list=host.querySelector('#partList'), mode=host.querySelector('select');
  mode.onchange=()=>list.replaceChildren();
  host.querySelector('#planVolumes').onclick=async e=>{
    const btn=e.currentTarget;
    btn.disabled=mode.disabled=true;
    list.textContent='正在核对附件…';
    try {
      const data=await backupSnapshot();
      const limit=mode.value==='year'?3800*MiB:Number(mode.value)*MiB;
      const plan=planVolumes(data,mode.value,limit);
      const available=()=>active(data.revision) && list.isConnected;
      if (!available()) throw new Error('内容已变化，请重新生成');
      const files=plan.parts;
      list.innerHTML=`<div class="review-line">估算合计 ${formatFileSize(files.reduce((n,p)=>n+p.bytes,0))}
        <button class="text-action" id="saveList">下载清单</button></div>`+
        files.map((p,i)=>`<div class="review-line"><span>${p.year}　${p.count} 篇 · 约 ${formatFileSize(p.bytes)}</span>
        <button class="text-action" data-part="${i}">下载第 ${i+1} 卷</button></div>`).join('');
      list.querySelector('#saveList').onclick=()=>download(new Blob([JSON.stringify(plan.manifest,null,2)],{type:'application/json'}),'cute_diary_volumes_'+plan.manifest.id.slice(4,12)+'.json');
      list.querySelectorAll('[data-part]').forEach(button=>button.onclick=async()=>{
        const p=files[button.dataset.part];
        button.disabled=true;
        try {
          if (!available()) throw new Error('数据已变化，请重新生成分卷');
          const result=await exportArchive({part:p.snapshot});
          if (!available()) throw new Error('数据已变化，请重新生成分卷');
          if (result.blob.size>limit) throw new Error('该卷超出容量，请调整上限');
          download(result.blob,p.file);
          button.textContent='重新下载第 '+(Number(button.dataset.part)+1)+' 卷';
        } catch(err) {notify(err.message,'error');}
        finally {button.disabled=false;}
      });
    } catch(err) {list.textContent=err.message;}
    finally {btn.disabled=mode.disabled=false;}
  };
}
