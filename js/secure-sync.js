import { generateId, escapeHtml as esc, formatDate, formatTime } from './constants.js';
import { isEncrypted, getMeta, setMeta, verifyHandlePermission, libraryRevision } from './storage.js';
import { exportArchive } from './archive.js';

export function encryptedSync({ lock, active, notify, record, broadcast }) {
  const binding = () => getMeta('encryptedFile');
  let pending, running, generation=0;
  let message='';
  function stop() {
    generation++;
    pending=undefined;
  }
  async function render() {
    const root=document.getElementById('encryptedSync');
    if (!root || !isEncrypted()) return;
    const state=await binding();
    const supported=typeof window.showSaveFilePicker==='function';
    root.innerHTML=`<h3>加密文件自动备份</h3>
      <p>${supported?'仅在页面打开、已解锁且有写入权限时，自动更新全部手账的 .cdiary 文件。请另外保留独立副本，修改密码后需重新绑定。':'当前浏览器不支持文件授权，请使用加密下载。'}</p>
      ${state ? `<p>${esc(state.handle.name)} · ${state.enabled?'已启用':'已暂停'}　${state.time?'上次写入 '+formatDate(state.time)+' '+formatTime(state.time):'尚未写入'}</p>` : ''}
      <p role="status" id="sealedStatus">${esc(message)}</p>
      ${supported?`<div class="backup-btn-row">
        <button id="sealedBind" class="btn btn-paper btn-sm">${state?'更换文件':'绑定加密文件'}</button>
        ${state?`<button class="btn btn-paper btn-sm" id="sealedRetry">授权并重试</button>
        <button class="btn btn-paper btn-sm" id="sealedPause">${state.enabled?'暂停':'恢复'}自动备份</button>
        <button class="text-action" id="sealedRemove">解除绑定</button>`:''}</div>`:''}`;
    for (const btn of root.querySelectorAll('button')) btn.onclick=async()=>{
      try {
        if (btn.id==='sealedRetry') {
          if (!await verifyHandlePermission(state.handle,true)) throw new Error('未获得加密文件写入权限');
          return request(true);
        }
        let value = null;
        if (btn.id==='sealedBind') {
          const handle=await window.showSaveFilePicker({ suggestedName:'cute_diary_auto.cdiary',
            types:[{description:'加密备份',accept:{'application/octet-stream':['.cdiary']}}] });
          value={handle,enabled:true,token:generateId('sealed')};
        } else if (btn.id==='sealedPause') value={...state,enabled:!state.enabled};
        stop();
        await lock(async()=>{
          const latest=await binding();
          if (latest?.token!==state?.token || !active()) throw new Error('绑定已变化，请重新打开面板');
          await setMeta('encryptedFile',value);
        });
        message='';
        broadcast();
        await render();
        if (value?.enabled) request(true);
      } catch(err){if(err.name!=='AbortError') notify(err.message,'warning');}
    };
  }
  async function write(manual) {
    const task=generation;
    const valid=()=>active() && task===generation && isEncrypted();
    const state=await binding();
    if (!state || !valid() || (!manual && (!state.enabled || state.revision===await libraryRevision()))) return;
    if (!await verifyHandlePermission(state.handle)) throw new Error('请在备份面板重新授权');
    message='正在写入加密文件…';
    await render();
    const stream=await state.handle.createWritable();
    const check=()=>{ if(!valid()) throw new Error('本次加密备份已中止'); };
    try {
      // 在 close 提交之前，覆盖操作仅发生在浏览器的临时文件里。
      check();
      const result=await exportArchive({write:bytes=>{ check(); return stream.write(bytes); }});
      const latest=await binding();
      if (latest?.token!==state.token || latest.enabled!==state.enabled) throw new Error('绑定已变化');
      check();
      await stream.close();
      await setMeta('encryptedFile',{ ...state, revision:result.revision,time:Date.now() });
      await record(result.revision,'written');
      message='已写入加密文件';
    } catch(err) {
      await stream.abort().catch(()=>{});
      throw err;
    }
  }
  function request(manual=false) {
    if (!isEncrypted() || !active()) return;
    pending=!!pending || manual;
    if (!running) running=(async()=>{
      while (pending!==undefined && active()) {
        const force=pending;
        pending=undefined;
        try { await lock(()=>write(force)); }
        catch(err) {
          message='加密备份未完成，仍可手动导出。'+err.message;
          if (active()) notify(message,'warning',6000);
        }
        if (active()) await render();
      }
    })().finally(()=>{running=null;});
    return running;
  }
  return { render, request, stop, busy:()=>!!running };
}
