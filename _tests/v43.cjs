const assert = require('node:assert/strict');
const fs = require('node:fs');
const body='#diaryContent', primary='#confirmModalActions .btn-primary';
const rows=p=>p.evaluate(async()=> (await import('./js/storage.js')).getAllDiaries());
const saved=p=>p.waitForFunction(()=>document.querySelector('#draftStatus')?.textContent.includes('已保存'));
const review=async p=>{ await p.click('#settingsBtn'); await p.click('[data-tab=review]'); };
const save=async p=>{
  await p.click('#editorSaveTopBtn');
  await p.waitForSelector('#editorPage',{state:'detached'});
};
const png={name:'same.png',mimeType:'image/png',
  buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')};

module.exports = write => ({
  async offlineMigration43(p,url,ctx) {
    const pass='跨设备模拟2027';
    await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await ctx.setOffline(true);
    await p.reload();
    await p.click('#headerNewBtn');
    await p.uncheck('#autoPrompt');
    await p.click('#writerTemplate');
    await p.click('#newTemplate');
    await p.fill('#templateName','一朵花');
    await p.fill('#templateBody','路边的花开了吗？');
    await p.getByText('保存模板',{exact:true}).click();
    await p.getByText('模板已保存',{exact:true}).waitFor();
    await p.click('#writerTemplate');
    await p.locator('#templateList button').filter({hasText:'一朵花'}).click();
    await p.click('#defaultTemplate');
    await p.click('#starTemplate');
    await p.click(primary);
    await p.fill('#diaryTitle','离线的日记');
    await p.setInputFiles('#mediaFileInput',png);
    await p.fill('.photo-note','初开的山茶花');
    await ctx.grantPermissions(['microphone'],{origin:new URL(url).origin});
    await p.click('#recordVoice');
    await p.click('#startVoice');
    await p.waitForSelector('#pauseVoice');
    await p.waitForTimeout(700);
    await p.click('#stopVoice');
    await p.click(primary);
    await p.waitForSelector('[data-editor-preview="1"]');
    await save(p);
    await p.click('#memoryOptOut');
    await p.waitForSelector('#memoryOptOut[aria-pressed=true]');
    await review(p);
    await p.uncheck('#allowMemory');
    await p.click('#settingsModal .icon-close-btn');
    await p.click('#quickNote');
    await p.fill(body,'留到明天的随手记');
    await p.setInputFiles('#mediaFileInput',png);
    await p.fill('.photo-note','草稿图注');
    await p.click('#editorCancelBtn');
    await p.click(primary);
    await p.waitForSelector('#draftNotice');
    await p.click('#openBackupBtn');
    await p.check('#moveDrafts');
    await p.check('#movePrefs');
    await p.click('#exportMigration');
    await p.fill('#passwordValue',pass);
    await p.fill('#passwordRepeat',pass);
    const download=p.waitForEvent('download');
    await p.click('#passwordSubmit');
    const file=await download;
    const input={name:file.suggestedFilename(),mimeType:'application/octet-stream',buffer:fs.readFileSync(await file.path())};
    assert.ok(!input.buffer.includes('离线的日记') && !input.buffer.includes('初开的山茶花'));
    const fresh=await ctx.browser().newContext();
    fresh.setDefaultTimeout(12000);
    try {
      const next=await fresh.newPage();
      await next.goto(url);
      await next.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await fresh.setOffline(true);
      await next.reload();
      await next.click('#openBackupBtn');
      const choose=async selector=>{
        await next.setInputFiles(selector,input);
        await next.fill('#passwordValue',pass);
        await next.click('#passwordSubmit');
      };
      await choose('#trialInput');
      await next.locator('#trialResult').filter({hasText:'试恢复通过'}).waitFor();
      assert.match(await next.innerText('#trialResult'),/1 篇日记、2 个附件、1 篇草稿.*1 份自定义模板/);
      assert.equal((await rows(next)).length,0);
      await choose('#importInput');
      await next.click('#confirmModalActions .btn-danger');
      await next.getByText('跳过备份',{exact:true}).click();
      await next.getByRole('button',{name:'确认覆盖'}).click();
      await next.waitForSelector('#memoryOptOut[aria-pressed=true]');
      // 附件进入可见区域才加载原件，照片在录音之前。
      await next.locator('.voice-note audio').scrollIntoViewIfNeeded();
      await next.waitForFunction(()=>document.querySelector('.voice-note audio')?.readyState>=1);
      await next.locator('.voice-note audio').evaluate(e=>e.play());
      await next.waitForFunction(()=>document.querySelector('.voice-note audio').currentTime>0);
      assert.equal(await next.innerText('.photo-caption'),'初开的山茶花');
      assert.equal(await next.innerText('.view-content'),'路边的花开了吗？');
      await review(next);
      assert.equal(await next.isChecked('#allowMemory'),false);
      await next.click('[data-tab=album]');
      await next.selectOption('#albumType','audio');
      assert.equal(await next.locator('.album-strip button').count(),1);
      await next.click('#settingsModal .icon-close-btn');
      await next.click('#headerNewBtn');
      assert.equal(await next.inputValue(body),'路边的花开了吗？');
      assert.equal(await next.isChecked('#autoPrompt'),false);
      await next.click('#editorCancelBtn');
      await next.click('#draftNotice');
      await next.click('[data-resume]');
      await next.waitForSelector('#expandQuick');
      assert.equal(await next.inputValue(body),'留到明天的随手记');
      assert.equal(await next.inputValue('.photo-note'),'草稿图注');
    } finally { await fresh.close(); }
  },

  async health43(p) {
    await write(p,'原来的日记',true);
    const before=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const [d]=await db.getAllDiaries();
      const fields={title:'草稿',content:'位置',tags:[],mood:'',weather:'',date:d.date,quick:true,
        position:{start:1,end:1,top:0}};
      await db.writeDraft('unsaved',{time:Date.now(),fields,media:d.media,records:[],original:d},null);
      return db.getLibrary();
    });
    await p.click('#openBackupBtn');
    await p.click('#healthBtn');
    await p.locator('#healthResult').filter({hasText:'未发现'}).waitFor();
    assert.match(await p.innerText('#healthResult'),/1 篇草稿/);
    const check=async data=>{
      await p.setInputFiles('#trialInput',{name:'new.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    };
    await check({diaries:[{title:'外部日记',id:'different',date:'2026-04-01',content:'🌙'}]});
    await p.locator('#trialResult').filter({hasText:'试恢复通过'}).waitFor();
    await check({diaries:[{id:'broken',date:'2026-04-01',media:[{id:'lost',type:'audio'}]}]});
    await p.locator('#trialResult').filter({hasText:'试恢复失败'}).waitFor();
    assert.deepEqual(await p.evaluate(async()=> (await import('./js/storage.js')).getLibrary()),before);
    const report=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {trialRestore}=await import('./js/recovery.js');
      const {exportArchive,readBackup}=await import('./js/archive.js');
      const pass='only for local tests';
      await db.changePassword(null,pass);
      const snapshot=await db.getLibrary();
      const {blob}=await exportArchive({scope:{drafts:true}});
      const data=await readBackup(blob,()=>pass);
      const draft=data.migration.drafts[0];
      const result=await trialRestore(data);
      return [result,JSON.stringify(snapshot)===JSON.stringify(await db.getLibrary()),draft.fields.position,draft.fields.quick];
    });
    assert.match(report[0],/1 个附件、1 篇草稿/);
    assert.deepEqual(report.slice(1),[true,{start:1,end:1,top:0},true]);
  },

  async editing43(p) {
    await p.click('#headerNewBtn');
    await p.uncheck('#autoPrompt');
    await p.fill(body,'海风 🌊 海风');
    await p.locator(body).evaluate(e=>e.setSelectionRange(2,5));
    await p.click('#writerTemplate');
    await p.click(primary);
    const inserted=await p.inputValue(body);
    assert.ok(inserted.length>10);
    await p.click('#undoText');
    assert.equal(await p.inputValue(body),'海风 🌊 海风');
    assert.deepEqual(await p.locator(body).evaluate(e=>[e.selectionStart,e.selectionEnd]),[2,5]);
    await p.click('#redoText');
    assert.equal(await p.inputValue(body),inserted);
    await p.press(body,'Control+z');
    await p.click('#toggleFind');
    await p.fill('#findText','海风');
    await p.fill('#replaceText','晚风');
    await p.click('#nextHit');
    await p.click('#changeHit');
    assert.equal(await p.inputValue(body),'海风 🌊 晚风');
    await p.click('#undoText');
    await p.click('#changeAll');
    assert.equal(await p.inputValue(body),'晚风 🌊 晚风');
    await p.fill('#findText','晚风');
    await p.click('#textEnd');
    // 查找栏开着时继续写，光标不应跳回第一个匹配项并覆盖它。
    await p.keyboard.insertText('，');
    await p.keyboard.insertText('真好。');
    assert.equal(await p.inputValue(body),'晚风 🌊 晚风，真好。');
    assert.equal(await p.locator(body).evaluate(e=>e.selectionStart===e.value.length),true);
    assert.equal(await p.textContent('#hits'),'1 / 2');
    await p.click('#nextHit');
    assert.equal(await p.locator(body).evaluate(e=>e.selectionStart),0);
    await p.click('#prevHit');
    assert.equal(await p.locator(body).evaluate(e=>e.selectionStart),6);
    await p.click('#toggleFind');
    await p.fill(body,'春江潮水连海平\n'.repeat(180));
    await p.click('#textEnd');
    assert.ok(await p.locator(body).evaluate(e=>e.scrollTop>0 && e.selectionStart===e.value.length));
    await p.click('#textStart');
    await p.locator(body).evaluate(e=>{e.setSelectionRange(93,101); e.scrollTop=350;});
    await saved(p);
    await p.reload();
    await p.click('#draftNotice');
    await p.click('[data-resume]');
    assert.deepEqual(await p.locator(body).evaluate(e=>[e.selectionStart,e.selectionEnd,e.scrollTop]),[93,101,350]);
    await save(p);
    await p.waitForSelector('#readProgress');
    assert.match(await p.textContent('#readingNote'),/1260 字.*4 分钟/);
    await p.locator('#entryPage').evaluate(e=>e.scrollTop=e.scrollHeight);
    await p.waitForFunction(()=>document.querySelector('#readProgress').value>0.99);
    await p.click('#headerNewBtn');
    assert.equal(await p.isChecked('#autoPrompt'),false);
    assert.equal(await p.isVisible('#writingPrompt'),false);
  },

  async retry43(p) {
    await p.click('#quickNote');
    await p.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='drafts') {
          IDBObjectStore.prototype.put=put;
          throw new DOMException('草稿测试','QuotaExceededError');
        }
        return put.apply(this,args);
      };
    });
    await p.fill(body,'保住这行字');
    await p.waitForSelector('#copyDraft');
    assert.ok(await p.isVisible('#copyEntry'));
    await p.click('#retryDraft');
    await saved(p);
    assert.equal(await p.isVisible('#copyDraft'),false);
    await p.reload();
    await p.click('#draftNotice');
    await p.click('[data-resume]');
    assert.equal(await p.inputValue(body),'保住这行字');
    assert.ok(await p.isVisible('#expandQuick'));
  },

  async merge43(p,url,ctx) {
    await write(p,'共有标题',true);
    const other=await ctx.newPage();
    await other.goto(url);
    for(const tab of [p,other]) await tab.click('#detailEditBtn');
    await p.fill(body,'这边的内容');
    await other.fill(body,'另一页的内容');
    await save(other);
    await p.click('#editorSaveTopBtn');
    await p.click('#mergeBox summary');
    assert.equal(await p.inputValue('#mergedText'),'另一页的内容\n\n这边的内容');
    await p.fill('#mergedText','对照后的内容');
    await p.getByText('合并到编辑器',{exact:true}).click();
    await p.waitForFunction(()=>document.querySelector('#diaryContent').value==='对照后的内容');
    await save(p);
    assert.equal((await rows(p))[0].content,'对照后的内容');
    await other.reload();
    for(const tab of [p,other]) await tab.click('#detailEditBtn');
    await p.fill(body,'保留两份的副本');
    await other.fill(body,'保留两份的原文');
    await save(other);
    await p.click('#editorSaveTopBtn');
    await p.click(primary);
    await p.waitForSelector('#editorPage',{state:'detached'});
    const diaries=await rows(p);
    assert.equal(diaries.length,2);
    assert.equal(new Set(diaries.map(d=>d.media[0].id)).size,2);
    assert.ok(diaries.some(d=>d.content==='保留两份的副本'));
    assert.ok(diaries.some(d=>d.content==='保留两份的原文'));
  },

  async mediaRace43(p,url,ctx) {
    await write(p,'原图日记',true);
    await p.click('#detailEditBtn');
    await p.fill(body,'旧草稿中要保留的原图');
    await saved(p);
    const other=await ctx.newPage();
    await other.goto(url);
    await other.click('#detailEditBtn');
    await other.click('[data-remove-media]');
    await other.click('#confirmModalActions .btn-danger');
    await save(other);
    const report=await other.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const draft=await db.loadDraft((await db.getDrafts())[0].id);
      const {draftProblems}=await db.inspectLibrary();
      return [draftProblems,draft.records[0].blob.size,draft.records[0].id===draft.media[0].id];
    });
    assert.deepEqual(report,[0,png.buffer.length,true]);
    await p.bringToFront();
    await p.click('#editorSaveTopBtn');
    await p.waitForSelector('#mergeBox');
    await p.click(primary);
    await p.waitForSelector('#editorPage',{state:'detached'});
    assert.deepEqual((await rows(p)).map(d=>d.media.length).sort(),[0,1]);
    // 原件在首次自动保存前被移除，打开编辑器时保留的 Blob 仍能恢复。
    const preserved=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      await db.changePassword(null,'模拟密码123456');
      const original=(await db.getAllDiaries()).find(d=>d.media.length);
      const readOriginal=db.captureMedia(original.media);
      await db.changeDiary({expected:original,diary:{...original,media:[]}});
      const fields={title:'旧草稿',content:'刚写完',tags:[],mood:'',weather:'',date:original.date};
      await db.writeDraft('late',{time:Date.now(),original,fields,media:original.media,records:[]},null,readOriginal);
      const draft=await db.loadDraft('late');
      return [draft.records[0].blob.size,(await db.inspectLibrary()).draftProblems];
    });
    assert.deepEqual(preserved,[png.buffer.length,0]);
  },

  async parallelSave43(p,url,ctx) {
    await write(p,'两个标签页');
    const other=await ctx.newPage();
    await other.goto(url);
    await Promise.all([p,other].map(async(tab,i)=>{
      await tab.click('#detailEditBtn');
      await tab.fill(body,'第'+i+'个版本');
    }));
    await Promise.all([p,other].map(tab=>tab.locator('#editorSaveTopBtn').evaluate(e=>e.click())));
    const loser=await Promise.race([p,other].map(async tab=>{
      await tab.waitForSelector('#mergeBox');
      return tab;
    }));
    await loser.click(primary);
    await loser.waitForSelector('#editorPage',{state:'detached'});
    assert.deepEqual((await rows(p)).map(d=>d.content).sort(),['第0个版本','第1个版本']);
    await review(loser);
    await loser.click('#drawMemory');
    await loser.waitForSelector('#drawResult .memory');
    const active=loser===p ? other : p;
    await active.click('#memoryOptOut');
    await active.waitForSelector('#memoryOptOut[aria-pressed=true]');
    await loser.waitForSelector('#drawResult .memory',{state:'detached'});
    const visible=(await rows(p)).find(row=>!row.excludeMemory);
    await loser.click('#drawMemory');
    assert.match(await loser.textContent('#drawResult'),new RegExp(visible.content));
  },

  async quick43(p) {
    await p.click('#quickNote');
    assert.equal(await p.isVisible('#moodSelector'),false);
    assert.ok(await p.inputValue('#diaryDate'));
    await p.fill(body,'走到桥边');
    await p.fill('#tagInputInline','散步');
    await p.press('#tagInputInline','Enter');
    await p.click('#writerEmoji');
    await p.click('[data-icon="🥰"]');
    await p.click(primary);
    await p.click('#expandQuick');
    assert.ok(await p.isVisible('#moodSelector'));
    assert.equal(await p.inputValue(body),'走到桥边🥰');
    await save(p);
    const [d]=await rows(p);
    assert.deepEqual(d.tags,['散步']);
    await p.click('#headerNewBtn');
    await p.click('#resumeToday');
    await p.locator('#editorPage h2').filter({hasText:'编辑日记'}).waitFor();
    assert.equal(await p.inputValue(body),d.content);
    await p.click('#editorCancelBtn');
    await p.click('#headerNewBtn');
    await p.click('#keepBlank');
    await p.fill(body,'第二篇');
    await save(p);
    await p.click('#headerNewBtn');
    assert.equal(await p.locator('#todayTarget option').count(),2);
    await p.selectOption('#todayTarget',d.id);
    await p.click('#appendToday');
    await p.waitForFunction(()=>document.querySelector('#diaryContent').value.includes('【'));
    await p.keyboard.insertText('晚安');
    await save(p);
    const all=await rows(p);
    assert.equal(all.length,2);
    assert.match(all.find(row=>row.id===d.id).content,/走到桥边🥰\n\n【\d\d:\d\d】\n晚安/);
  },

  async photos43(p) {
    await p.click('#quickNote');
    await p.setInputFiles('#mediaFileInput',png);
    await p.waitForSelector('.photo-note');
    await p.fill('.photo-note','第一张');
    await p.evaluate(async()=>{
      const data=new DataTransfer();
      const blob=await (await fetch(document.querySelector('.uploaded-preview img').src)).blob();
      data.items.add(new File([blob],'剪贴板.png',{type:'image/png'}));
      document.querySelector('#diaryContent').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true}));
    });
    await p.getByText(/已有相同照片/).waitFor();
    await p.locator('.photo-note').last().fill('海边 <b>第二张</b>');
    await p.locator('[data-move="-1"]').last().click();
    assert.match(await p.locator('.photo-note').first().inputValue(),/海边/);
    const thumbs=p.locator('.uploaded-preview');
    await thumbs.first().dragTo(thumbs.last());
    assert.equal(await p.locator('.photo-note').first().inputValue(),'第一张');
    await p.locator('[data-edit-photo]').first().click();
    await p.click('#rotatePhoto');
    await p.selectOption('#photoQuality','78');
    await p.click(primary);
    await p.waitForSelector('[data-editor-preview="0"][title*=".webp"]');
    await save(p);
    await p.waitForSelector('.photo-caption');
    assert.equal(await p.locator('.photo-caption b').count(),0);
    await p.locator('#detailImagesGrid img').first().click();
    await p.dblclick('#modalContent img');
    await p.waitForSelector('#modalContent img[data-zoomed]');
    await p.click('#lightboxNext');
    assert.match(await p.textContent('#lightboxCaption'),/海边/);
    await p.click('#lightboxClose');
    const check=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {exportArchive,readBackup}=await import('./js/archive.js');
      const zip=await readBackup((await exportArchive()).blob);
      const json=db.parseBackupData(await db.buildBackupPayload());
      return [zip,json].map(d=>d.diaries[0].media.map(m=>[m.caption,m.mimeType]));
    });
    for(const items of check) assert.deepEqual(items,[['第一张','image/webp'],['海边 <b>第二张</b>','image/png']]);
  },
  async voice43(p,url,ctx) {
    await ctx.grantPermissions(['microphone'],{origin:new URL(url).origin});
    await p.click('#quickNote');
    await p.click('#recordVoice');
    await p.click('#startVoice');
    await p.waitForSelector('#pauseVoice');
    await p.waitForTimeout(800);
    await p.click('#pauseVoice');
    assert.match(await p.textContent('#voicePanel strong'),/暂停/);
    await p.click('#pauseVoice');
    await p.waitForTimeout(500);
    await p.click('#stopVoice');
    await p.waitForFunction(()=>document.querySelector('#voicePanel audio').readyState>=1);
    await p.click(primary);
    await p.waitForSelector('[data-editor-preview]');
    await saved(p);
    await p.reload();
    await p.click('#draftNotice');
    await p.click('[data-resume]');
    await save(p);
    await p.waitForFunction(()=>document.querySelector('.voice-note audio')?.readyState>=1);
    await p.click('#memoryOptOut');
    await p.waitForSelector('#memoryOptOut[aria-pressed=true]');
    const report=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {exportArchive,readBackup}=await import('./js/archive.js');
      const {sameBlob}=await import('./js/compare.js');
      const original=(await db.getAllDiaries())[0], ref=original.media[0];
      const blob=(await db.getMediaRecord(ref.id)).blob;
      const json=db.parseBackupData(await db.buildBackupPayload());
      const zip=await readBackup((await exportArchive()).blob);
      const pass='local audio test';
      await db.changePassword(null,pass);
      const packed=await exportArchive();
      const encrypted=await readBackup(packed.blob,()=>pass);
      const checks=[];
      for (const data of [json,zip,encrypted]) {
        checks.push(data.diaries[0].excludeMemory && data.diaries[0].media[0].type==='audio' &&
          await sameBlob(data.mediaRecords[0].blob,blob));
      }
      await db.applyImportedData({...encrypted,mode:'replace'});
      checks.push(await sameBlob((await db.getMediaRecord(ref.id)).blob,blob));
      return checks;
    });
    assert.deepEqual(report,[true,true,true,true]);
  },

  async voiceExit43(p,url,ctx) {
    await ctx.grantPermissions(['microphone'],{origin:new URL(url).origin});
    await p.click('#quickNote');
    await p.fill(body,'录音前已写好');
    await p.click('#recordVoice');
    await p.click('#startVoice');
    await p.waitForSelector('#pauseVoice');
    await p.waitForTimeout(400);
    await p.keyboard.press('Escape');
    await p.waitForSelector('#discardVoice');
    await p.click('#keepListening');
    await p.waitForFunction(()=>document.querySelector('#voicePanel audio')?.readyState>=1);
    await p.click('#confirmCloseBtn');
    await p.click('#deleteVoice');
    assert.equal(await p.locator('.uploaded-card').count(),0);
    await p.evaluate(()=>{
      navigator.mediaDevices.getUserMedia=()=>Promise.reject(new DOMException('refused','NotAllowedError'));
    });
    await p.click('#recordVoice');
    await p.click('#startVoice');
    await p.locator('#voicePanel strong').filter({hasText:'检查麦克风权限'}).waitFor();
    await p.click('#confirmCloseBtn');
    await p.evaluate(()=>{window.MediaRecorder=undefined;});
    await p.click('#recordVoice');
    await p.getByText(/当前环境无法录音/).waitFor();
    assert.equal(await p.inputValue(body),'录音前已写好');
  },

  async keyboard43(p) {
    await p.setViewportSize({width:390,height:844});
    await p.click('#quickNote');
    // 桌面 Edge 没有手机系统键盘，向应用传入键盘展开后的可视高度。
    await p.evaluate(()=>{
      Object.defineProperty(window.visualViewport,'height',{configurable:true,value:355});
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await p.waitForFunction(()=>document.querySelector('#diaryContent').getBoundingClientRect().bottom<=290);
    await p.fill(body,'软键盘测试');
    await p.click('#writerEmoji');
    await p.fill('#emojiSearch','开心');
    assert.ok(await p.locator('#confirmModal .dialog-card').evaluate(e=>e.getBoundingClientRect().bottom<=355));
    await p.click(primary);
    await p.click('#expandQuick');
    await p.click('#writerTemplate');
    assert.ok(await p.locator('#confirmModal .dialog-card').evaluate(e=>e.getBoundingClientRect().height<=355));
    await p.click('#confirmCloseBtn');
    await p.evaluate(()=>{
      delete window.visualViewport.height;
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    assert.equal(await p.inputValue(body),'软键盘测试');
  },

  async review43(p) {
    const [year,day]=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {toLocalDateTimeInput}=await import('./js/constants.js');
      const day=toLocalDateTimeInput(new Date()).slice(0,10);
      const year=day.slice(0,4);
      const past=(Number(year)-4)+day.slice(4);
      const make=(id,when,content,flags={})=>({id,title:id,content,mood:'😄',tags:['相遇'],date:when+'T09:30:00Z',localDate:when+'T09:30',media:[],...flags});
      const diaries=[make('此刻',day,'新的一天'),make('午后',day,'春天'),make('四年前',past,'四年前的今天',{favorite:true}),
        make('不显示',past,'隐私',{excludeMemory:true,favorite:true}),make('闰日','2024-02-29','字'.repeat(1000)),make('上日','2024-02-28','前一天')];
      await db.applyImportedData({...db.parseBackupData({diaries}),mode:'merge'});
      return [year,day];
    });
    await p.reload();
    await review(p);
    await p.selectOption('#reviewYear','2024');
    await p.click('[data-jump=heatHeading]');
    await p.click('[data-month="2"]');
    assert.equal(await p.inputValue('#reviewMonth'),'02');
    await p.click('[data-jump=overview]');
    await p.waitForSelector('#longestEntry');
    assert.match(await p.innerText('#longestEntry'),/1000 字/);
    assert.match(await p.textContent('.review-totals'),/2天最长连续/);
    await p.selectOption('#heatMode','words');
    await p.waitForSelector('[data-day="2024-02-29"][data-level="4"]');
    await p.selectOption('#heatMode','mood');
    assert.equal(await p.textContent('[data-day="2024-02-29"]'),'😄');
    await p.selectOption('#memoryKind','star');
    await p.click('#drawMemory');
    assert.match(await p.innerText('#drawResult'),/四年前/);
    assert.doesNotMatch(await p.innerText('#drawResult'),/隐私/);
    await p.uncheck('#allowMemory');
    assert.equal(await p.locator('[data-memory]').count(),1);
    await p.click('#compareToday');
    await p.locator('.date-pair p').filter({hasText:'四年前的今天'}).waitFor();
    assert.equal(await p.locator('.date-pair section:last-child option').count(),2);
    await p.click(primary);
    assert.match(await p.inputValue(body),/^写给 \d{4}-\d\d-\d\d 的自己/);
    await p.fill(body,'回信');
    await save(p);
    await review(p);
    assert.equal(await p.isVisible('#drawMemory'),false);
    await p.selectOption('#reviewYear',year);
    await p.click('[data-day="'+day+'"]');
    assert.equal(await p.locator('[data-pick-day]').count(),3);
    await p.locator('[data-pick-day]').filter({hasText:'此刻'}).click();
    await p.waitForSelector('.view-title');
    assert.equal(await p.textContent('.view-title'),'此刻');
  },

  async mobile43(p) {
    await p.setViewportSize({width:390,height:844});
    await write(p,'昨日');
    await write(p,'今天');
    await p.locator('.diary-card').first().click();
    await p.waitForSelector('.view-content');
    const first=await p.innerText('.view-title');
    await p.locator('.view-content').evaluate(el=>{
      const pt=x=>new Touch({identifier:1,target:el,clientX:x,clientY:350});
      el.dispatchEvent(new TouchEvent('touchstart',{touches:[pt(310)],bubbles:true}));
      el.dispatchEvent(new TouchEvent('touchend',{changedTouches:[pt(120)],bubbles:true}));
    });
    await p.waitForFunction(first=>document.querySelector('.view-title')?.textContent!==first && document.querySelector('.view-title'),first);
    await p.click('#quickNote');
    await p.fill(body,'别丢了');
    await p.click('#editorCancelBtn');
    await p.getByText('继续编辑',{exact:true}).click();
    assert.equal(await p.inputValue(body),'别丢了');
    for (const width of [320,390,768,1024,1366]) {
      await p.setViewportSize({width,height:760});
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll('#entryPage,.notebook-header,.edit-line')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    }
  }
});
