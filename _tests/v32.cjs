// 复用 v21.cjs 的临时站点和隔离上下文。所有数据均为本次生成。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const image = {
  name: 'example.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
};
function file(data) {
  return { name: 'archive.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) };
}
async function download(page, selector) {
  const [item] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  return { name: item.suggestedFilename(), mimeType: 'application/octet-stream', buffer: fs.readFileSync(await item.path()) };
}
async function edit(page, content) {
  await page.click('#detailEditBtn');
  await page.fill('#diaryContent', content);
  await page.click('#editorSaveBtn');
  await page.locator('.view-content').filter({hasText: content}).waitFor();
}

module.exports = write => ({
  async status32(page) {
    await write(page, 'backup', true);
    await page.click('#openBackupBtn');
    await page.evaluate(() => {
      document.addEventListener('click', e => {
        if (e.target.closest('a[download]') && !window.permitDownload) e.preventDefault();
      },true);
    });
    await page.click('#exportZipBtn');
    await page.locator('#confirmDownloadBtn').waitFor();
    assert.match(await page.innerText('#footerSyncText'), /建议备份/);
    await page.evaluate(() => { window.permitDownload = true; });
    const saved = await download(page, '#exportZipBtn');
    const light = await download(page, '#exportTextBtn');
    await page.setInputFiles('#verifyInput', light);
    await page.waitForFunction(() => document.querySelector('#verifyResult').textContent.includes('不完整'));
    assert.match(await page.innerText('#footerSyncText'), /建议备份/);
    await page.setInputFiles('#verifyInput', saved);
    await page.waitForFunction(() => document.querySelector('#verifyResult').textContent.includes('已校验'));
    assert.doesNotMatch(await page.innerText('#footerSyncText'),/建议备份/);
    const before = await page.evaluate(async () => (await import('./js/storage.js')).getLibrary());
    const foreign = file({diaries:[{id:before.diaries[0].id, title:'different',date:'2020-01-01'}], revision:before.revision});
    await page.setInputFiles('#verifyInput',foreign);
    await page.waitForFunction(() => document.querySelector('#verifyResult').textContent.includes('不完全一致'));
    await page.setInputFiles('#verifyInput',{...saved,buffer:saved.buffer.subarray(0,-3)});
    await page.waitForFunction(() => document.querySelector('#verifyResult').textContent.includes('校验失败'));
    assert.deepEqual(await page.evaluate(async () => (await import('./js/storage.js')).getLibrary()),before);
    await page.click('#backupModal .icon-close-btn');
    await edit(page,'change content');
    await page.click('#openBackupBtn');
    await download(page,'#exportFullBtn');
    await page.click('#confirmDownloadBtn');
    await page.waitForFunction(() => document.querySelector('#backupStatus').textContent.includes('已确认保存'));
    assert.equal(await page.evaluate(async()=> (await (await import('./js/storage.js')).getMeta('lastBackup')).revision),2);
  },

  async direct32(page) {
    await write(page, 'write test');
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => {
        if (!window.writableResult) throw new DOMException('cancelled', 'AbortError');
        return { async createWritable() {
          return {
            async write() {},
            async close() {
              if (window.writableResult === 'fail') throw new Error('failed to close');
              await new Promise(resolve => { window.finishWrite = resolve; });
            },
            async abort() { window.aborted = true; }
          };
        } };
      };
    });
    await page.click('#openBackupBtn');
    const status = () => page.evaluate(async () => (await import('./js/storage.js')).getMeta('lastBackup'));
    await page.click('#streamBtn');
    assert.equal(await status(),null);
    await page.evaluate(() => { window.writableResult = 'fail'; });
    await page.click('#streamBtn');
    await page.waitForFunction(() => window.aborted);
    assert.equal(await status(),null);
    await page.evaluate(() => { window.writableResult = 'success'; });
    await page.click('#streamBtn');
    await page.waitForFunction(() => !!window.finishWrite);
    assert.equal(await status(),null);
    await page.evaluate(() => window.finishWrite());
    await page.waitForFunction(() => document.querySelector('#backupStatus').textContent.includes('已写入文件'));
    assert.equal((await status()).status,'written');
  },

  async twoDevices32(page,url) {
    await write(page,'shared',true);
    const base = await page.evaluate(async () => (await import('./js/storage.js')).buildBackupPayload());
    const ctx = await page.context().browser().newContext();
    ctx.setDefaultTimeout(7000);
    try {
      const other = await ctx.newPage();
      await other.goto(url);
      await other.waitForSelector('#emptyWriteBtn');
      await other.setInputFiles('#importInput',file(base));
      await other.click('#confirmModalActions .btn-primary');
      await other.waitForSelector('#detailEditBtn');
      await edit(page,'local change');
      await edit(other,'different device');
      await other.click('#openBackupBtn');
      const incoming = await download(other,'#exportZipBtn');
      const load = async () => {
        await page.setInputFiles('#importInput',incoming);
        await page.waitForSelector('#previewRows');
      };
      const submit = async () => {
        await page.click('#confirmModalActions .btn-primary');
        await page.waitForSelector('#confirmModal',{state:'hidden'});
        await page.waitForFunction(() => document.querySelectorAll('.diary-card').length === 2);
      };
      const read = () => page.evaluate(async () => (await import('./js/storage.js')).buildBackupPayload());
      await load();
      await page.selectOption('.resolution','both');
      await submit();
      const two = await read();
      assert.deepEqual(two.diaries.map(d=>d.content).sort(),['different device','local change']);
      assert.equal(two.media.length,2);
      await load();
      assert.match(await page.innerText('#previewRows'),/已留副本/);
      await submit();
      assert.equal((await read()).diaries.length,2);
      // 轻量文件仍可引用本机的照片。采用对方文字后不应删除原图。
      await edit(page,'new local');
      const light = await other.evaluate(async () => (await import('./js/storage.js')).buildBackupPayload({includeMedia:false}));
      light.diaries[0].content = 'from light file';
      await page.setInputFiles('#importInput',file(light));
      await page.selectOption('.resolution','use');
      await submit();
      await page.waitForFunction(() => !!document.querySelector('.diary-card') && document.body.innerText.includes('from light file'));
      const merged = await read();
      const revised = merged.diaries.find(d=>d.id===base.diaries[0].id);
      assert.equal(revised.content,'from light file');
      assert.equal(revised.media[0].id,base.diaries[0].media[0].id);
      assert.equal(merged.media.length,2);
    } finally { await ctx.close(); }
  },

  async history32(page) {
    await write(page,'record',true);
    for(let n=1;n<=6;n++) await edit(page,'edit '+n);
    await page.click('#favoriteBtn');
    await page.waitForSelector('#favoriteBtn[aria-pressed=true]');
    await page.click('#historyBtn');
    assert.equal(await page.locator('#versionSelect option').count(),5);
    await page.selectOption('#versionSelect','4');
    await page.click('#confirmModalActions .btn-primary');
    assert.equal(await page.inputValue('#diaryContent'),'edit 1');
    await page.click('#editorSaveBtn');
    await page.waitForSelector('#detailImagesGrid img[src]');
    assert.equal(await page.innerText('.view-content'),'edit 1');
    const info=await page.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const [entry]=await db.getAllDiaries();
      const backup=await db.buildBackupPayload();
      return [entry.history[0].content,entry.history.length,entry.favorite,backup.diaries[0].history===undefined];
    });
    assert.deepEqual(info,['edit 6',5,true,true]);
    await page.click('#settingsBtn');
    await page.click('[data-tab=recover]');
    await page.selectOption('#historyLimit','0');
    await page.click('#confirmModalActions .btn-danger');
    await page.getByText('历史设置已保存').waitFor();
    await page.click('#settingsModal .icon-close-btn');
    await edit(page, 'after disable');
    assert.equal(await page.evaluate(async()=> (await (await import('./js/storage.js')).getAllDiaries())[0].history),undefined);
  },

  async decisions32(page) {
    await write(page, 'local', true);
    const local = await page.evaluate(async()=> (await (await import('./js/storage.js')).getAllDiaries())[0]);
    const incoming = file({diaries:[
      { id:local.id,title:'other',content:'different',date:local.date,images:['data:image/png;base64,YWJj'] },
      { id:'new-a',title:'second',date:'2026-03-01' },
      { id:'new-b',title:'third',date:'2026-03-02' }
    ]});
    const load=async()=>{ await page.setInputFiles('#importInput',incoming);await page.waitForSelector('#previewRows'); };
    const submit=async()=>{
      await page.click('#confirmModalActions .btn-primary');
      await page.waitForSelector('#confirmModal',{state:'hidden'});
    };
    const list=()=>page.evaluate(async()=>(await import('./js/storage.js')).getAllDiaries());
    await load();
    await page.locator('.preview-item summary').first().click();
    await page.waitForSelector('.compare-cols mark');
    await page.click('#confirmCloseBtn');
    assert.deepEqual(await list(),[local]);
    await load();
    await page.selectOption('.resolution','both');
    await page.locator('.import-row').nth(2).uncheck();
    assert.ok(await page.isDisabled('#confirmModalActions .btn-danger'));
    await submit();
    await page.waitForFunction(()=>document.querySelectorAll('.diary-card').length===3);
    assert.deepEqual((await list()).map(d=>d.title).sort(),['local','other','second']);
    await load();
    assert.match(await page.locator('.preview-item').first().innerText(),/已留副本/);
    await submit();
    await page.waitForFunction(()=>document.querySelectorAll('.diary-card').length===4);
    assert.equal((await list()).length,4);
    const newer=file({diaries:[{id:local.id,title:'adopted',content:'adopt',date:local.date}]});
    await page.setInputFiles('#importInput',newer);
    await page.selectOption('.resolution','use');
    await submit();
    await page.locator('.diary-title').filter({hasText:'adopted'}).waitFor();
    const updated=(await list()).find(d=>d.id===local.id);
    assert.equal(updated.history[0].title,'local');
    assert.equal(updated.content,'adopt');
  },

  async replace32(page) {
    await write(page,'trash');
    await page.click('#detailDeleteBtn');
    await page.click('#confirmModalActions .btn-danger');
    await page.waitForSelector('#emptyWriteBtn');
    await write(page,'local',true);
    await page.evaluate(async()=>{
      const root=await navigator.storage.getDirectory();
      const handle=await root.getFileHandle('sync-test.json',{create:true});
      window.showSaveFilePicker=async()=>handle;
      window.readSync=async()=> (await handle.getFile()).text();
    });
    await page.click('#openBackupBtn');
    await page.click('#bindFileBtn');
    await page.waitForSelector('#syncNowBtn');
    const synced=await page.evaluate(()=>window.readSync());
    const replacement=file({diaries:[{id:'new',date:'2025-01-01',title:'imported'}]});
    const replace=async()=>{
      await page.setInputFiles('#importInput',replacement);
      await page.click('#confirmModalActions .btn-danger');
      await page.waitForSelector('#pauseImportSync');
      assert.match(await page.innerText('#confirmModalMessage'),/回收站 1 篇/);
      assert.ok(await page.isChecked('#pauseImportSync'));
    };
    await replace();
    await page.getByText('返回整理回收站',{exact:true}).click();
    await page.waitForSelector('[data-restore]');
    await page.click('#settingsModal .icon-close-btn');
    await replace();
    await page.click('#confirmModalActions .btn-danger');
    await page.click('#confirmModalActions .btn-soft');
    assert.equal(await page.evaluate(async()=> (await (await import('./js/storage.js')).getSavedBackupHandle()).enabled),true);
    assert.equal(await page.evaluate(()=>window.readSync()),synced);
    await replace();
    await page.click('#confirmModalActions .btn-danger');
    await page.getByRole('button',{name:'确认覆盖'}).click();
    await page.locator('.view-title').filter({hasText:'imported'}).waitFor();
    assert.equal(await page.evaluate(async()=> (await (await import('./js/storage.js')).getSavedBackupHandle()).enabled),false);
    assert.equal(await page.evaluate(()=>window.readSync()),synced);
  },
  async retainedDraft32(page) {
    await write(page,'original with photo',true);
    await edit(page,'before draft');
    await page.click('#detailEditBtn');
    await page.fill('#diaryTitle','keep original image');
    await page.click('#editorCancelBtn');
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#draftNotice');
    await page.setInputFiles('#importInput',file({diaries:[{id:'other',title:'replacement',date:'2021-03-05'}]}));
    await page.click('#confirmModalActions .btn-danger');
    await page.getByText('跳过备份',{exact:true}).click();
    await page.getByRole('button',{name:'确认覆盖'}).click();
    await page.locator('.view-title').filter({hasText:'replacement'}).waitFor();
    const result=await page.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const draft=await db.loadDraft((await db.getDrafts())[0].id);
      return [draft.original.history,draft.media[0].id===draft.records[0].id,draft.records[0].blob.size];
    });
    assert.deepEqual(result,[undefined,true,image.buffer.length]);
    await page.click('#draftNotice');
    await page.click('[data-resume]');
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    await page.click('#editorSaveBtn');
    await page.locator('.view-title').filter({hasText:'keep original image'}).waitFor();
    await page.waitForSelector('#detailImagesGrid img[src]');
    assert.equal(await page.evaluate(async()=>(await (await import('./js/storage.js')).checkMediaIntegrity()).found),1);
  },

  async migration32(page,url) {
    await write(page,'live',true);
    await edit(page,'updated live');
    await write(page,'discarded',true);
    await page.click('#detailDeleteBtn');
    await page.click('#confirmModalActions .btn-danger');
    await page.locator('.view-title').filter({hasText:'live'}).waitFor();
    await page.click('#headerNewBtn');
    await page.fill('#diaryTitle','draft with image');
    await page.setInputFiles('#mediaFileInput',image);
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    await page.click('#editorCancelBtn');
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#draftNotice');
    await page.click('#settingsBtn');
    await page.click('[data-paper=ivory]');
    await page.click('#settingsModal .icon-close-btn');
    const old=await page.evaluate(async()=> (await import('./js/storage.js')).getLibrary());
    await page.click('#openBackupBtn');
    for(const id of ['moveTrash','moveDrafts','moveHistory','movePrefs']) await page.check('#'+id);
    await page.click('#exportMigration');
    await page.fill('#passwordValue','migration passphrase');
    await page.fill('#passwordRepeat','migration passphrase');
    const archive=await download(page,'#passwordSubmit');
    assert.ok(!archive.buffer.includes('draft with image'));
    const fresh=await page.context().browser().newContext();
    try {
      const other=await fresh.newPage();
      other.setDefaultTimeout(9000);
      await other.goto(url);
      await other.waitForSelector('#emptyWriteBtn');
      await other.setInputFiles('#importInput',archive);
      await other.fill('#passwordValue','migration passphrase');
      await other.click('#passwordSubmit');
      await other.click('#confirmModalActions .btn-danger');
      await other.getByText('跳过备份',{exact:true}).click();
      await other.getByRole('button',{name:'确认覆盖'}).click();
      await other.waitForSelector('#detailImagesGrid img[src]');
      assert.equal(await other.getAttribute('html','data-theme'),'ivory');
      const state=await other.evaluate(async()=>{
        const db=await import('./js/storage.js');
        const lib=await db.getLibrary();
        return [lib.trash[0].deletedAt,lib.diaries[0].history.length,(await db.loadDraft((await db.getDrafts())[0].id)).records[0].blob.size];
      });
      assert.deepEqual(state,[old.trash[0].deletedAt,1,image.buffer.length]);
      await other.click('#draftNotice');
      await other.click('[data-resume]');
      await other.waitForSelector('#uploadedFilesContainer img[src]');
      assert.equal(await other.inputValue('#diaryTitle'),'draft with image');
      await other.click('#editorSaveBtn');
      await other.waitForSelector('#detailImagesGrid img[src]');
      await other.click('#settingsBtn');
      await other.click('[data-tab=recover]');
      await other.click('[data-restore]');
      await other.waitForFunction(()=>document.querySelectorAll('.diary-card').length===3);
      assert.equal(await other.evaluate(async()=>(await (await import('./js/storage.js')).checkMediaIntegrity()).found),3);
    } finally { await fresh.close(); }
  },

  async large32(page) {
    await page.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const diaries=Array.from({length:5000},(_,i)=>({id:'sample-'+i,date:new Date(2026,0,1-i).toISOString(),
        title:'entry '+i,content:'x'.repeat(420)+(i===4999?'a long sentence. '.repeat(400)+'deep keyword':'')}));
      await db.applyImportedData({...db.parseBackupData({diaries}),mode:'replace'});
      await db.changePassword(null,'temporary secret');
    });
    await page.reload();
    await page.fill('#passwordValue','temporary secret');
    await page.click('#passwordSubmit');
    await page.waitForSelector('#detailEditBtn');
    assert.ok(await page.locator('.diary-card').count() <= 72);
    await page.fill('#searchInput','deep keyword');
    await page.locator('.view-title').filter({hasText:'entry 4999'}).waitFor();
    assert.ok((await page.innerText('.view-content')).endsWith('deep keyword'));
    await page.evaluate(()=>{
      const original = IDBObjectStore.prototype.getAll;
      window.fullReads = [];
      IDBObjectStore.prototype.getAll = function(...args) {
        window.fullReads.push(this.name);
        return original.apply(this,args);
      };
    });
    await page.click('#favoriteBtn');
    await page.waitForFunction(()=>document.getElementById('favoriteBtn')?.getAttribute('aria-pressed')==='true');
    await page.fill('#searchInput','deep keywor');
    await page.waitForTimeout(350);
    await page.locator('.view-title').filter({hasText:'entry 4999'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.fullReads),[]);
    await page.evaluate(()=>{document.getElementById('entryPage').scrollTop=640;});
    await page.reload();
    await page.fill('#passwordValue','temporary secret');
    await page.click('#passwordSubmit');
    await page.locator('.view-title').filter({hasText:'entry 4999'}).waitFor();
    assert.ok(await page.locator('.diary-card').count() <= 72);
    assert.equal(await page.evaluate(()=>document.getElementById('entryPage').scrollTop),640);
    const data = await page.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const all=IDBObjectStore.prototype.getAll;
      const fetched=[];
      IDBObjectStore.prototype.getAll=function(...args){fetched.push(this.name);return all.apply(this,args);};
      try {
        const expected=await db.getDiary('sample-4999');
        await db.changeDiary({expected,diary:{...expected,favorite:true}});
        const conn=await new Promise(resolve=>{
          const req=indexedDB.open('CuteDiaryDB');req.onsuccess=()=>resolve(req.result);
        });
        const tx=conn.transaction('summaries');
        const raw=await new Promise(resolve=>{
          const req=tx.objectStore('summaries').get('sample-4999');req.onsuccess=()=>resolve(req.result);
        });
        conn.close();
        return [fetched,raw.body instanceof Blob,raw.preview===undefined];
      }finally{IDBObjectStore.prototype.getAll=all;}
    });
    assert.deepEqual(data,[[],true,true]);
  },

  async quota32(page) {
    await write(page,'my record',true);
    await page.click('#detailEditBtn');
    await page.fill('#diaryContent','retain me');
    await page.waitForFunction(()=>document.querySelector('#draftStatus').innerText.includes('已保存'));
    await page.evaluate(()=>{
      const original=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='summaries') throw new DOMException('full','QuotaExceededError');
        return original.apply(this,args);
      };
      window.restorePut=()=>{IDBObjectStore.prototype.put=original;};
    });
    await page.click('#editorSaveTopBtn');
    await page.getByText(/本机存储空间不足/).first().waitFor();
    assert.equal(await page.inputValue('#diaryContent'),'retain me');
    assert.deepEqual(await page.evaluate(async()=>{
      window.restorePut();
      const db=await import('./js/storage.js');
      return [(await db.getAllDiaries())[0].content,await db.draftCount(),(await db.checkMediaIntegrity()).found];
    }),['',1,1]);
    await page.click('#editorSaveTopBtn');
    await page.waitForSelector('#detailImagesGrid img[src]');
  }
});
