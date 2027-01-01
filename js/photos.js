import { formatFileSize } from './constants.js';
import { getMediaRecord } from './storage.js';
import { sameBlob } from './compare.js';

export async function repeatedPhoto(file,state) {
  for (const ref of state.editorMedia) {
    if (ref.type!=='image' || ref.size!==file.size) continue;
    const rec=state.editorPendingRecords.get(ref.id) || await getMediaRecord(ref.id);
    if (await sameBlob(rec?.blob,file)) return true;
  }
  return false;
}

export async function editPhoto(show,source) {
  const image = new Image();
  const urls = new Set();
  const urlFor = blob => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    return url;
  };
  try {
    image.src = urlFor(source.blob);
    await image.decode();
    const {naturalWidth:w,naturalHeight:h} = image;
    if (!w || !h || w*h>40000000) throw new Error('图片尺寸过大或无法解码，已保留原件');
    let output, seq=0;
    const use = await show({
      title:'调整照片',
      message:'原件 '+formatFileSize(source.blob.size)+'。调整后为静态图，会移除拍摄信息。保存日记后才会替换原件。',
      mount(root,actions) {
        root.innerHTML = `<div class="studio-fields">
          <img id="photoPreview" alt="调整后的照片">
          <div class="edit-line"><button id="rotatePhoto">顺时针旋转 90°</button>
          <select id="photoQuality" aria-label="照片压缩质量">
            <option value="">原尺寸 · 无损旋转</option>
            <option value="92">高清 · 92%</option>
            <option value="78">均衡 · 78%</option>
            <option value="55">省空间 · 55%</option>
          </select></div><output id="photoEstimate"></output></div>`;
        const preview=root.querySelector('img'), quality=root.querySelector('select');
        const note=root.querySelector('output'), accept=actions.lastElementChild;
        let turns=0;
        function draw() {
          const version=++seq;
          accept.disabled=true;
          if (!turns && !quality.value) {
            preview.src=image.src;
            note.value='原图 · '+w+' × '+h;
            return;
          }
          note.value='正在生成预览…';
          const canvas=document.createElement('canvas');
          canvas.width=turns%2?h:w;
          canvas.height=turns%2?w:h;
          const ctx=canvas.getContext('2d');
          if (!ctx) { note.value='浏览器无法处理此照片'; return; }
          ctx.translate(canvas.width/2,canvas.height/2);
          ctx.rotate(turns*Math.PI/2);
          ctx.drawImage(image,-w/2,-h/2);
          canvas.toBlob(blob=>{
            if (version!==seq || !preview.isConnected) return;
            if (!blob) { note.value='生成失败，已保留原图'; return; }
            if (preview.src!==image.src) { URL.revokeObjectURL(preview.src); urls.delete(preview.src); }
            preview.src=urlFor(blob);
            output=blob;
            note.value=canvas.width+' × '+canvas.height+' · '+formatFileSize(blob.size)+
              (blob.size>=source.blob.size?'（体积没有减小）':'');
            accept.disabled=false;
          },quality.value?'image/webp':'image/png',Number(quality.value)/100);
        }
        root.querySelector('button').onclick=()=>{ turns=(turns+1)%4; draw(); };
        quality.onchange=draw;
        draw();
      },
      buttons:[{label:'保留原图'},{label:'使用此图',value:true,variant:'btn-primary'}]
    });
    if (!use || !output) return;
    const name = (source.name || '照片').replace(/\.[^.]+$/,'') + (output.type==='image/webp'?'.webp':'.png');
    return new File([output],name,{type:output.type});
  } finally { urls.forEach(url=>URL.revokeObjectURL(url)); }
}
