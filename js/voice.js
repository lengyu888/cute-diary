import { formatDuration, toLocalDateTimeInput } from './constants.js';

// 权限请求可能在弹窗关闭之后才返回，过期流也必须立刻释放。
export async function recordVoice(show, notify) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    notify('当前环境无法录音，可用系统录音后添加音频文件。','warning');
    return;
  }
  let stream, recorder, file, url, timer, closed = false, hasClip = false;
  let stopRecording, confirmDiscard;
  const hidden = () => { if (document.hidden) stopRecording?.(); };
  const stopTracks = () => stream?.getTracks().forEach(track=>track.stop());
  const release = () => {
    closed = true;
    clearInterval(timer);
    if (recorder && recorder.state!=='inactive') recorder.stop();
    stopTracks();
    if (url) URL.revokeObjectURL(url);
  };
  window.addEventListener('pagehide',release,{once:true});
  document.addEventListener('visibilitychange',hidden);
  try {
    const keep = await show({
      title:'录一段声音', message:'开始时会请求麦克风权限。切到其他标签页会结束录音，回来后可以试听。',
      beforeClose(value) {
        if (value || !hasClip) return true;
        stopRecording();
        confirmDiscard.hidden=false;
        confirmDiscard.querySelector('button').focus();
        return false;
      },
      mount(root,actions,finish) {
        root.innerHTML = `<div class="studio-fields" id="voicePanel">
          <strong role="status">准备就绪</strong>
          <div class="edit-line"><button id="startVoice">开始录音</button>
          <button id="pauseVoice" hidden>暂停</button><button id="stopVoice" hidden>结束录音</button></div>
          <audio controls hidden></audio>
          <div id="discardVoice" hidden><p>这段录音还没有加入日记，确定删除吗？</p>
            <div class="edit-line"><button id="keepListening">继续试听</button>
              <button id="deleteVoice">确认删除</button></div></div></div>`;
        const [start,pause,stop] = root.querySelectorAll('button');
        const player = root.querySelector('audio'), status = root.querySelector('strong');
        const keepBtn = actions.lastElementChild;
        keepBtn.disabled = true;
        confirmDiscard = root.querySelector('#discardVoice');
        root.querySelector('#keepListening').onclick=()=>{
          confirmDiscard.hidden=true;
          player.focus();
        };
        root.querySelector('#deleteVoice').onclick=()=>finish(null,true);
        const chunks = [];
        let elapsed=0, since;
        const duration = () => (elapsed + (since==null?0:performance.now()-since))/1000;
        function update() {
          status.textContent = (since==null?'已暂停':'录音中')+' · '+formatDuration(Math.floor(duration()));
        }
        function fail() {
          clearInterval(timer);
          stopTracks();
          hasClip=false;
          if (closed || !status.isConnected) return;
          status.textContent='录音未完成，请检查麦克风权限或添加已有音频文件。';
          pause.hidden = stop.hidden = true;
        }
        start.onclick = async () => {
          start.disabled = true;
          status.textContent='等待麦克风权限…';
          try {
            stream = await navigator.mediaDevices.getUserMedia({audio:true});
            if (closed || !start.isConnected) return stopTracks();
            if (document.hidden || document.body.classList.contains('locking')) return fail();
            recorder = new MediaRecorder(stream);
            recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
            recorder.onerror = fail;
            recorder.onstop = () => {
              clearInterval(timer);
              stopTracks();
              if (closed || !player.isConnected) return;
              if (!chunks.length) return fail();
              pause.hidden = stop.hidden = true;
              const type=(recorder.mimeType || chunks[0].type || 'audio/webm').split(';')[0].replace(/^video\//,'audio/');
              const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';
              const stamp=toLocalDateTimeInput(new Date()).replace(/[-:]/g,'').replace('T','-');
              file=new File(chunks,'录音-'+stamp+'.'+ext,{type});
              file.recordedSeconds = duration();
              player.src = url = URL.createObjectURL(file);
              player.hidden = false;
              status.textContent = '已录好 · '+formatDuration(Math.round(duration()));
              actions.firstElementChild.textContent='删除录音';
              keepBtn.disabled = false;
            };
            recorder.start(1000);
            hasClip = true;
            since = performance.now();
            start.hidden = true;
            pause.hidden = stop.hidden = false;
            update();
            timer=setInterval(update,500);
          } catch { fail(); }
        };
        pause.onclick = () => {
          if (recorder.state==='recording') {
            recorder.pause();
            elapsed += performance.now()-since;
            since=null;
            pause.textContent='继续录音';
          } else if (recorder.state==='paused') {
            recorder.resume();
            since=performance.now();
            pause.textContent='暂停';
          }
          update();
        };
        stop.onclick = stopRecording = () => {
          if (!recorder || recorder.state==='inactive') return;
          elapsed=duration()*1000;
          since=null;
          pause.disabled=stop.disabled=true;
          recorder.stop();
        };
      },
      buttons:[{label:'取消'},{label:'加入日记',value:true,variant:'btn-primary'}]
    });
    if (keep) return file;
  } finally {
    window.removeEventListener('pagehide',release);
    document.removeEventListener('visibilitychange',hidden);
    release();
  }
}
