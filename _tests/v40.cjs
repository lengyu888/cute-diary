// V3.3 至 V4.0。复用临时站点与独立浏览器上下文。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const photo = {
  name:'flower.png', mimeType:'image/png',
  buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
};
const tab = async (p,name) => {
  await p.click('#settingsBtn');
  await p.click('[data-tab='+name+']');
};
async function file(p, selector) {
  const [download] = await Promise.all([p.waitForEvent('download'),p.click(selector)]);
  return {name:download.suggestedFilename(),mimeType:'application/octet-stream',buffer:fs.readFileSync(await download.path())};
}
const dbRows = p=>p.evaluate(async()=>(await import('./js/storage.js')).getAllDiaries());
const primary = '#confirmModalActions .btn-primary';
const close = '#settingsModal .icon-close-btn';

module.exports = write => ({
  async writing40(p) {
    await p.click('#emptyWriteBtn');
    await p.fill('#diaryTitle','正文与光标');
    await p.fill('#diaryContent','前后');
    await p.setInputFiles('#mediaFileInput',photo);
    await p.waitForSelector('#uploadedFilesContainer img[src]');
    await p.locator('#diaryContent').evaluate(el=>el.setSelectionRange(1,1));
    for (const theme of ['forest','cute','night','ivory']) {
      await tab(p,'paper');
      await p.click('[data-paper='+theme+']');
      await p.click(close);
      await p.click('#focusWriting');
      assert.equal(await p.locator('#diaryContent').evaluate(el=>el.selectionStart),1);
    }
    await p.selectOption('#writerSize','22');
    await p.selectOption('#writerLeading','2.3');
    await p.click('#writerTemplate');
    await p.click('#newTemplate');
    await p.fill('#templateName','每日三问');
    await p.fill('#templateBody','今天呢？');
    await p.getByRole('button',{name:'保存模板'}).click();
    await p.getByText('模板已保存',{exact:true}).waitFor();
    await p.click('#writerTemplate');
    await p.click(primary);
    assert.equal(await p.inputValue('#diaryContent'),'前今天呢？后');
    await p.setViewportSize({width:320,height:620});
    await p.click('#focusWriting');
    assert.ok(await p.isVisible('#mobileSave'));
    assert.equal(await p.locator('#uploadedFilesContainer img[src]').count(),1);
    assert.equal(await p.locator('#diaryContent').evaluate(el=>getComputedStyle(el).fontSize),'22px');
    await p.keyboard.press('Control+s');
    await p.waitForSelector('.diary-card');
    const [d]=await dbRows(p);
    assert.equal(d.content,'前今天呢？后');
    assert.equal(d.media.length,1);
    assert.ok(d.localDate);
    await p.click('#headerNewBtn');
    await p.fill('#diaryTitle','第二篇');
    await p.fill('#diaryContent','继续书写');
    await p.locator('#diaryContent').evaluate(el=>el.setSelectionRange(2,2));
    await p.click('#lookUp');
    await p.locator('#referenceText').filter({hasText:'前今天呢？后'}).waitFor();
    await p.click(primary);
    assert.deepEqual(await p.locator('#diaryContent').evaluate(el=>[el.value,el.selectionStart]),['继续书写',2]);
    await p.click('#mobileSave');
    await p.waitForFunction(()=>document.querySelectorAll('.diary-card').length===2);
    await p.click('#calendarToggle');
    await p.click('.calendar-day:has(i)');
    assert.equal(await p.locator('[data-pick-day]').count(),2);
    await p.click(primary);
    assert.equal((await p.inputValue('#diaryDate')).slice(0,10),d.localDate.slice(0,10));
  },

  async search40(p,url) {
    await p.evaluate(async image=>{
      const db=await import('./js/storage.js');
      const a={id:'a',date:'2025-08-30T23:50:00Z',localDate:'2025-08-31T07:50',title:'summer',
        content:'河'.repeat(450)+'看到一座桥',tags:['旅行','杭州'],mood:'😄',images:[image]};
      await db.applyImportedData(db.parseBackupData({diaries:[
        a,{...a,id:'b',tags:['旅行']},{...a,id:'c',images:[]},{...a,id:'d',localDate:'2025-09-01T08:00'},
        {id:'old',title:'旧文',date:'2020-03-02T02:00:00Z'}
      ]}));
    },'data:image/png;base64,'+photo.buffer.toString('base64'));
    await p.reload();
    await p.click('#moreFilters');
    await p.fill('#filterFrom','2025-06-01');
    await p.fill('#filterTo','2025-08-31');
    await p.selectOption('#filterMedia','image');
    await p.selectOption('#filterMood','😄');
    for(const t of ['杭州','旅行']) await p.locator('.tag-options label').filter({hasText:t}).click();
    await p.click(primary);
    assert.equal(await p.locator('.diary-card').count(),1);
    await p.fill('#searchInput','一座桥');
    await p.waitForSelector('.diary-preview mark');
    assert.match(await p.innerText('.diary-preview'),/看到一座桥/);
    assert.equal(await p.locator('.diary-card').first().getAttribute('data-diary-id'),'a');
    await p.setViewportSize({width:390,height:780});
    await p.click('.diary-card');
    await p.click('#detailBackBtn');
    assert.equal(await p.inputValue('#searchInput'),'一座桥');
    await p.click('#searchClearBtn');
    assert.equal(await p.locator('.diary-card').count(),1);
    await p.click('#clearTagFilterBtn');
    await p.locator('[data-diary-id=old]').click();
    await p.click('#detailEditBtn');
    await p.fill('#diaryContent','只改正文');
    await p.click('#editorSaveTopBtn');
    await p.waitForSelector('.diary-card');
    const old=(await dbRows(p)).find(d=>d.id==='old');
    assert.equal(old.date,'2020-03-02T02:00:00Z');
    assert.equal(old.localDate,undefined);
    const data=await p.evaluate(async()=>(await import('./js/storage.js')).buildBackupPayload());
    const browser=p.context().browser();
    const other=await browser.newContext({ timezoneId:'America/Los_Angeles' });
    try {
      const page=await other.newPage();
      await page.goto(url);
      await page.waitForSelector('#emptyWriteBtn');
      await page.evaluate(async data=>{
        const db=await import('./js/storage.js');
        await db.applyImportedData(db.parseBackupData(data));
      },data);
      await page.reload();
      await page.locator('[data-diary-id=a]').click();
      await page.waitForSelector('.entry-time');
      await page.locator('.entry-time').filter({hasText:'2025-08-31 07:50'}).waitFor();
    } finally {await other.close();}
  },

  async shelf40(p) {
    await write(p,'private original',true);
    await p.fill('#searchInput','original');
    await p.waitForTimeout(300);
    await tab(p,'shelf');
    await p.click('#newBook');
    await p.fill('#bookName','山海');
    await p.selectOption('#bookTheme','forest');
    await p.click('#saveBook');
    await p.waitForSelector('#emptyWriteBtn');
    assert.equal(await p.getAttribute('html','data-theme'),'forest');
    await write(p,'selected diary',true);
    await tab(p,'shelf');
    await p.click('#exportBook');
    const archive=await file(p,primary);
    assert.ok(!archive.buffer.includes('private original'));
    const check=await p.evaluate(async bytes=>{
      const {readBackup}=await import('./js/archive.js');
      const data=await readBackup(new Blob([Uint8Array.from(bytes)]));
      return [data.books.length,data.diaries.length,data.mediaRecords.length,data.books[0].name,data.singleBook===data.diaries[0].bookId];
    },[...archive.buffer]);
    assert.deepEqual(check,[1,1,1,'山海',true]);
    await p.click('[data-book-index="0"]');
    assert.equal(await p.inputValue('#searchInput'),'original');
    await p.locator('.view-title').filter({hasText:'private original'}).waitFor();
    await p.setInputFiles('#importInput',archive);
    await p.waitForSelector('#previewRows');
    assert.equal(await p.locator('#confirmModalActions .btn-danger').count(),0);
    await p.click('#confirmCloseBtn');
    await tab(p,'album');
    await p.waitForSelector('.album-strip img');
    await p.check('#albumLarge');
    assert.equal(await p.locator('.album-strip button').count(),0);
    await p.uncheck('#albumLarge');
    await p.click('.album-strip button');
    await p.waitForSelector('.view-title');
    assert.equal((await dbRows(p)).length,2);
  },

  async publication40(p) {
    await write(p,'omit this diary',true);
    await p.click('#headerNewBtn');
    await p.fill('#diaryContent','第一段。'.repeat(3200)+'结尾');
    await p.setInputFiles('#mediaFileInput',photo);
    await p.waitForSelector('#uploadedFilesContainer img[src]');
    await p.click('#editorSaveTopBtn');
    await p.getByText('无标题日记',{exact:true}).first().waitFor();
    await p.click('#favoriteBtn');
    await p.waitForSelector('#favoriteBtn[aria-pressed=true]');
    await tab(p,'publish');
    await p.check('#editionFavorite');
    await p.click('#previewBook');
    assert.match(await p.innerText('#confirmModalMessage'),/密码保护/);
    await p.click(primary);
    await p.waitForSelector('#doPrint:enabled');
    assert.equal(await p.locator('#printBook article').count(),1);
    assert.equal(await p.locator('#printBook img').count(),1);
    assert.doesNotMatch(await p.innerText('#printBook'),/omit this diary/);
    assert.match(await p.innerText('#printBook'),/无标题日记/);
    const pdf=await p.pdf({preferCSSPageSize:true});
    assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length>=5);
    await p.click('#closePrint');
    await p.click('#markdownBook');
    const saved=await file(p,primary);
    const out=await p.evaluate(async bytes=>{
      const {readZip}=await import('./js/zip.js');
      const entries=await readZip(new Blob([Uint8Array.from(bytes)]));
      return [await entries.get('diary.md').text(),[...new Uint8Array(await entries.get('media/1.png').arrayBuffer())]];
    },[...saved.buffer]);
    assert.match(out[0],/结尾/);
    assert.doesNotMatch(out[0],/omit this diary/);
    assert.deepEqual(out[1],[...photo.buffer]);
  },

  async volumes40(p) {
    const original=await p.evaluate(async image=>{
      const db=await import('./js/storage.js');
      const media=[{id:'shared',name:'shared.png',type:'image',dataUrl:image}];
      const diaries=['2024','2025','2026'].map((year,i)=>({id:'d'+i,title:year,date:year+'-06-01',media:[{id:'shared'}]}));
      await db.applyImportedData(db.parseBackupData({diaries,media}));
      return db.buildBackupPayload();
    },'data:image/png;base64,'+photo.buffer.toString('base64'));
    await p.reload();
    await p.click('#openBackupBtn');
    await p.click('#planVolumes');
    const list=await file(p,'#saveList');
    const volumes=[];
    for (let i=0;i<3;i++) volumes.push(await file(p,'[data-part="'+i+'"]'));
    await p.setInputFiles('#importInput',[list,volumes[0],volumes[2]]);
    await p.waitForSelector('#previewRows');
    assert.match(await p.innerText('#confirmModalMessage'),/缺少第 2 卷/);
    assert.equal(await p.locator('#confirmModalActions .btn-danger').count(),0);
    await p.click('#confirmCloseBtn');
    await p.setInputFiles('#importInput',[list,...volumes.reverse()]);
    await p.waitForSelector('#previewRows');
    assert.match(await p.innerText('#confirmModalMessage'),/分卷已齐/);
    await p.click('#confirmModalActions .btn-danger');
    await p.getByText('跳过备份',{exact:true}).click();
    await p.getByRole('button',{name:'确认覆盖'}).click();
    await p.waitForSelector('#backupModal',{state:'hidden'});
    const after=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {planVolumes}=await import('./js/volumes.js');
      const snapshot=await db.backupSnapshot();
      let blocked=false;
      try {planVolumes(snapshot,'size',50);}catch(err){blocked=err.message.includes('超出');}
      return [await db.buildBackupPayload(),blocked,planVolumes(snapshot,'size',1024*1024).parts.length];
    });
    assert.deepEqual(after[0].diaries,original.diaries);
    assert.deepEqual(after[0].media,original.media);
    assert.deepEqual(after.slice(1),[true,1]);
  },

  async interrupted40(p) {
    await write(p,'initial',true);
    const results=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {encryptedSync}=await import('./js/secure-sync.js');
      await db.changePassword(null,'testing only');
      const handle=await (await navigator.storage.getDirectory()).getFileHandle('original.cdiary',{create:true});
      const seed=await handle.createWritable();
      await seed.write('previous copy');
      await seed.close();
      await db.setMeta('encryptedFile',{handle,enabled:true,token:'test'});
      const notices=[];
      let writes=0,active=true;
      const sync=encryptedSync({active:()=>active,lock:fn=>fn(),notify:text=>notices.push(text),
        record:()=>writes++,broadcast:()=>{}});
      const proto=FileSystemFileHandle.prototype;
      const permission=proto.queryPermission, create=proto.createWritable;
      try {
        proto.queryPermission=async()=>'denied';
        await sync.request();
        const denied=await (await handle.getFile()).text();
        proto.queryPermission=permission;
        let interrupted=false;
        proto.createWritable=async function(...args){
          const stream=await create.apply(this,args);
          const original=stream.write.bind(stream);
          stream.write=async bytes=>{
            await original(bytes);
            if (!interrupted) {
              interrupted=true;
              active=false;
              sync.stop();
            }
          };
          return stream;
        };
        await sync.request();
        return [denied,await (await handle.getFile()).text(),writes,interrupted,notices.length];
      } finally {
        proto.queryPermission=permission;
        proto.createWritable=create;
      }
    });
    assert.deepEqual(results,['previous copy','previous copy',0,true,1]);
  },

  async video40(p) {
    await p.click('#emptyWriteBtn');
    await p.fill('#diaryTitle','compression');
    const size=await p.evaluate(async()=>{
      const canvas=document.createElement('canvas');
      canvas.width=640;canvas.height=360;
      const g=canvas.getContext('2d');
      const stream=canvas.captureStream(24);
      const r=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8',videoBitsPerSecond:7000000});
      const chunks=[];
      const done=new Promise(resolve=>{r.onstop=resolve;});
      r.ondataavailable=e=>chunks.push(e.data);
      r.start();
      for(let frame=0;frame<35;frame++){
        const picture=g.createImageData(640,360);
        const colors=new Uint32Array(picture.data.buffer);
        for (let i=0;i<colors.length;i++) colors[i]=0xff000000 | (Math.random()*16777216);
        g.putImageData(picture,0,0);
        await new Promise(ok=>setTimeout(ok,45));
      }
      r.stop();await done;
      stream.getTracks().forEach(t=>t.stop());
      const file=new File(chunks,'test.webm',{type:'video/webm'});
      const dt=new DataTransfer();
      dt.items.add(file);
      const input=document.querySelector('#mediaFileInput');
      input.files=dt.files;
      input.dispatchEvent(new Event('change'));
      return file.size;
    });
    await p.click('[data-compress-media]');
    await p.waitForSelector('.compare-cols video');
    assert.equal(await p.locator('.compare-cols video').count(),2);
    await p.click('#confirmModalActions .btn-soft');
    await p.click('#editorSaveTopBtn');
    await p.waitForSelector('#detailEditBtn');
    assert.equal((await dbRows(p))[0].media[0].size,size);
    await p.click('#detailEditBtn');
    await p.click('[data-compress-media]');
    await p.waitForSelector('.compare-cols video');
    await p.click(primary);
    await p.locator('.uploaded-size').filter({hasText:'已压'}).waitFor();
    assert.equal((await dbRows(p))[0].media[0].size,size);
    await p.click('#editorSaveTopBtn');
    await p.waitForSelector('#detailEditBtn');
    assert.ok((await dbRows(p))[0].media[0].size<size);
  },

  async secure40(p) {
    await write(p,'test encrypted',true);
    const checks=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {readBackup,exportArchive}=await import('./js/archive.js');
      const {readFiles,planVolumes}=await import('./js/volumes.js');
      await db.saveWorkspace({books:[{id:'main',name:'Private book',cover:'山',theme:'forest'}],
        templates:[{name:'Private prompt',text:'journaling'}]},await db.libraryRevision());
      const password='only a test passphrase';
      await db.changePassword(null,password);
      const raw=await db.getMeta('workspace');
      const migration=await exportArchive({scope:{preferences:{
        theme:'forest',sortOrder:'desc',idleMinutes:5,reminderDays:7,historyLimit:5,autoCompressVideo:false
      }}});
      const read=await readBackup(migration.blob,()=>password);
      const s=await db.backupSnapshot();
      const part=planVolumes(s,'year').parts[0];
      const pack=await exportArchive({part:part.snapshot});
      const parsed=await readFiles([new File([pack.blob],part.file)],()=>password);
      return [!!raw.body,!raw.books,!raw.templates,read.books[0].name,read.migration.templates[0].text,parsed.completeSet,parsed.mediaRecords.length];
    });
    assert.deepEqual(checks,[true,true,true,'Private book','journaling',1,1]);
    await p.reload();
    await p.fill('#passwordValue','only a test passphrase');
    await p.click('#passwordSubmit');
    await p.waitForSelector('#detailEditBtn');
    await p.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const handle=await root.getFileHandle('private.cdiary',{create:true});
      window.showSaveFilePicker=async()=>handle;
      window.readBytes=async()=>[...new Uint8Array(await (await handle.getFile()).arrayBuffer())];
    });
    await p.click('#openBackupBtn');
    await p.click('#sealedBind');
    await p.waitForFunction(()=>document.querySelector('#sealedStatus')?.textContent.includes('已写入'));
    const good=await p.evaluate(()=>window.readBytes());
    assert.equal(Buffer.from(good).subarray(0,8).toString(),'CDRY0003');
    await p.evaluate(()=>{
      const proto=FileSystemFileHandle.prototype;
      const original=proto.createWritable;
      proto.createWritable=async function(...args){
        const stream=await original.apply(this,args);
        stream.write=async()=>{throw new DOMException('full','QuotaExceededError');};
        return stream;
      };
      window.restoreWritable=()=>{proto.createWritable=original;};
    });
    await p.click('#backupModal .icon-close-btn');
    await p.click('#detailEditBtn');
    await p.fill('#diaryContent','new text');
    await p.click('#editorSaveTopBtn');
    await p.locator('.toast').filter({hasText:'加密备份未完成'}).waitFor();
    assert.deepEqual(await p.evaluate(()=>window.readBytes()),good);
    await p.evaluate(()=>window.restoreWritable());
    await p.click('#openBackupBtn');
    await p.click('#sealedRetry');
    await p.waitForFunction(()=>document.querySelector('#sealedStatus')?.textContent.includes('已写入'));
    const value=await p.evaluate(async()=>{
      const {readBackup}=await import('./js/archive.js');
      const data=await readBackup(new Blob([Uint8Array.from(await window.readBytes())]),()=> 'only a test passphrase');
      return data.diaries[0].content;
    });
    assert.equal(value,'new text');
  }
});
