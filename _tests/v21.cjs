// 可选的本地回归测试。只在临时浏览器上下文中运行，不访问已部署的站点。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const assets = ['index.html', 'sw.js', 'styles.css', 'manifest.json', 'icons/icon.svg',
  ...fs.readdirSync(path.join(__dirname, '../js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f)];
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
const host = http.createServer((req, res) => {
  const file = req.url === '/cute-diary/' ? 'index.html' : req.url.slice('/cute-diary/'.length);
  if (req.url === '/other/') return res.end('other project');
  if (!req.url.startsWith('/cute-diary/') || !assets.includes(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] + '; charset=utf-8' });
  res.end(fs.readFileSync(path.join(__dirname, '..', file)));
});

async function write(page, title, withImage = false) {
  await page.click('#headerNewBtn');
  await page.fill('#diaryTitle', title);
  if (withImage) {
    await page.setInputFiles('#mediaFileInput', {
      name: 'sample.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    });
    await page.waitForSelector('#uploadedFilesContainer img[data-thumb-id]');
  }
  await page.click('#editorSaveBtn');
  await page.waitForSelector('.diary-card');
}

const cases = {
  ...(process.argv.includes('benchmark') ? { benchmark: require('./benchmark.cjs') } : {}),
  ...require('./v32.cjs')(write),
  ...require('./v40.cjs')(write),
  ...require('./v41.cjs')(write),
  ...require('./v43.cjs')(write),
  async damagedMedia(page) {
    await write(page,'with photo',true);
    const result = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const { exportArchive, readBackup } = await import('./js/archive.js');
      const original = await db.buildBackupPayload();
      await db.changePassword(null,'private journal');
      const conn = await new Promise(resolve => {
        const req = indexedDB.open('CuteDiaryDB');
        req.onsuccess = () => resolve(req.result);
      });
      const tx = conn.transaction('media','readwrite');
      const store = tx.objectStore('media');
      const request = store.get(original.media[0].id);
      request.onsuccess = () => {
        const row = request.result;
        row.parts[0] = row.parts[0].slice(0,-1);
        store.put(row);
      };
      await new Promise(resolve => { tx.oncomplete = resolve; });
      conn.close();
      const before = await db.checkMediaIntegrity();
      let blocked = false;
      try { await exportArchive(); } catch { blocked = true; }
      const { blob } = await exportArchive({allowPartial:true});
      const partial = await readBackup(blob,() => 'private journal');
      await db.applyImportedData(db.parseBackupData(original));
      const after = await db.checkMediaIntegrity();
      return [before.missing, blocked, partial.incomplete, partial.diaries[0].pendingMedia.length, after.missing];
    });
    assert.deepEqual(result,[1,true,true,1,0]);
  },

  async idleLock(page,url,ctx) {
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      await db.setMeta('idleMinutes',1);
      await db.changePassword(null,'my password');
    });
    await ctx.setOffline(true);
    await page.reload();
    const enter = async () => {
      await page.fill('#passwordValue','my password');
      await page.click('#passwordSubmit');
      await page.waitForSelector('#passwordDialog', {state:'hidden'});
    };
    await enter();
    await page.click('#headerNewBtn');
    await page.fill('#diaryTitle','sleeping');
    await page.setInputFiles('#mediaFileInput', {
      name: 'private.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    });
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    await page.waitForFunction(() => document.querySelector('#draftStatus').textContent.includes('已保存'));
    await page.fill('#diaryContent','after the last autosave');
    await page.evaluate(() => {
      const time = Date.now();
      Date.now = () => time + 61000;
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByText('解锁日记本',{exact:true}).waitFor();
    assert.equal(await page.locator('#diaryContent').count(),0);
    await enter();
    await page.click('#draftNotice');
    await page.click('[data-resume]');
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    assert.equal(await page.inputValue('#diaryContent'),'after the last autosave');
    await page.click('#editorSaveBtn');
    await page.waitForSelector('#detailImagesGrid img[src]');
    await page.click('#detailDeleteBtn');
    await page.click('#confirmModalActions .btn-danger');
    await page.waitForSelector('#emptyWriteBtn');
    await page.reload();
    await enter();
    await page.click('#settingsBtn');
    await page.click('[data-tab=recover]');
    await page.click('[data-restore]');
    await page.waitForSelector('.recovery-row',{state:'hidden'});
    await page.click('#settingsModal .icon-close-btn');
    await page.waitForSelector('#detailImagesGrid img[src]');
  },

  async archiveUI(page) {
    await write(page,'written directly',true);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      window.file = await root.getFileHandle('out.zip',{create:true});
      window.showSaveFilePicker = async () => window.file;
      Object.defineProperty(navigator.storage,'persisted',{ value: async () => false });
      Object.defineProperty(navigator.storage,'persist',{ value: async () => true });
    });
    await page.click('#openBackupBtn');
    await page.click('#persistBtn');
    await page.getByText('已启用持久存储',{exact:true}).waitFor();
    await page.selectOption('#reminderDays','14');
    await page.click('#streamBtn');
    await page.waitForFunction(() => document.querySelector('#archiveStatus').textContent.includes('已写入'));
    const info = await page.evaluate(async () => {
      const archive = await import('./js/archive.js');
      const parsed = await archive.readBackup(await window.file.getFile());
      const db = await import('./js/storage.js');
      return [parsed.diaries[0].title,parsed.mediaRecords.length,await db.getMeta('reminderDays'),(await db.getMeta('lastBackup')).revision];
    });
    assert.deepEqual(info,['written directly',1,14,1]);
    const [download] = await Promise.all([page.waitForEvent('download'),page.click('#exportZipBtn')]);
    assert.equal(download.suggestedFilename().endsWith('.zip'),true);
    await page.setInputFiles('#importInput',{name:'archive.zip',mimeType:'application/zip',buffer:fs.readFileSync(await download.path())});
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#backupModal',{state:'hidden'});
    assert.equal(await page.locator('.diary-card').count(),1);
  },

  async parallelDrafts(page,url,ctx) {
    await page.click('#headerNewBtn');
    await page.fill('#diaryTitle','common');
    await page.click('#editorCancelBtn');
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#draftNotice');
    const other = await ctx.newPage();
    await other.goto(url);
    for (const tab of [other,page]) {
      await tab.click('#draftNotice');
      await tab.click('[data-resume]');
    }
    for (const [tab,title] of [[other,'tab A'],[page,'tab B']]) {
      await tab.fill('#diaryTitle',title);
      await tab.click('#editorCancelBtn');
      await tab.click('#confirmModalActions .btn-primary');
      await tab.waitForSelector('#emptyWriteBtn');
    }
    const titles = await page.evaluate(async () => (await (await import('./js/storage.js')).getDrafts()).map(d => d.fields.title).sort());
    assert.deepEqual(titles,['tab A','tab B']);
  },


  async papers(page) {
    await page.click('#headerNewBtn');
    await page.fill('#diaryContent', 'work in progress');
    await page.click('#settingsBtn');
    for (const theme of ['night', 'forest', 'cute', 'ivory']) {
      await page.click('[data-paper="' + theme + '"]');
      assert.equal(await page.getAttribute('html', 'data-theme'), theme);
      assert.equal(await page.inputValue('#diaryContent'), 'work in progress');
      const colors = await page.locator('.paper-sample').evaluateAll(cards => cards.map(c => getComputedStyle(c).backgroundColor));
      assert.equal(new Set(colors).size, 4);
    }
    await page.click('#settingsModal .icon-close-btn');
    await page.click('#editorSaveBtn');
    await page.waitForSelector('.diary-card');
    await page.reload();
    assert.equal(await page.getAttribute('html', 'data-theme'), 'ivory');
    for (const width of [1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 760 });
      await page.waitForSelector('.diary-card');
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.notebook-header,#timelinePage,#entryPage,.panel-topbar')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)));
    }
    await page.click('#calendarToggle');
    await page.click('.calendar-day:has(i)');
    await page.waitForSelector('.view-content');
  },

  async draft(page) {
    await page.click('#headerNewBtn');
    await page.fill('#diaryTitle', 'draft diary');
    await page.fill('#diaryContent', 'preserve this');
    await page.setInputFiles('#mediaFileInput', {
      name: 'sample.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    });
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    await page.fill('#tagInputInline','incomplete tag');
    await page.waitForFunction(() => document.querySelector('#draftStatus').textContent.includes('已保存'));
    await page.reload();
    await page.click('#draftNotice');
    await page.click('[data-resume]');
    assert.equal(await page.inputValue('#diaryTitle'), 'draft diary');
    assert.equal(await page.inputValue('#tagInputInline'), 'incomplete tag');
    await page.waitForSelector('#uploadedFilesContainer img[src]');
    await page.click('#editorSaveBtn');
    await page.waitForSelector('#detailImagesGrid img[src]');
    assert.equal(await page.evaluate(async () => (await import('./js/storage.js')).draftCount()), 0);
    await page.click('#detailEditBtn');
    await page.fill('#diaryContent','second');
    await page.click('#editorCancelBtn');
    await page.click('#confirmModalActions .btn-primary');
    await page.click('#draftNotice');
    await page.click('[data-resume]');
    await page.click('#editorSaveBtn');
    await page.getByText('second',{exact:true}).first().waitFor();
    assert.equal(await page.locator('.diary-card').count(), 1);
    assert.equal(await page.evaluate(async () => (await import('./js/storage.js')).draftCount()), 0);
  },

  async trash(page) {
    await write(page, 'recoverable', true);
    for (const action of ['restore','purge']) {
      await page.click('#detailDeleteBtn');
      await page.click('#confirmModalActions .btn-danger');
      await page.waitForSelector('#emptyWriteBtn');
      const before = await page.evaluate(async () => {
        const db = await import('./js/storage.js');
        const { trash } = await db.getLibrary();
        const id = trash[0].media[0].id;
        window.oldImage = id;
        return [trash.length, !!(await db.getMediaRecord(id)), (await db.buildBackupPayload()).diaries.length];
      });
      assert.deepEqual(before,[1,true,0]);
      await page.click('#settingsBtn');
      await page.click('[data-tab=recover]');
      await page.click('[data-' + action + ']');
      if (action === 'purge') await page.click('#confirmModalActions .btn-danger');
      await page.waitForSelector('.recovery-row', { state: 'hidden' });
      await page.click('#settingsModal .icon-close-btn');
      if (action === 'restore') await page.waitForSelector('#detailImagesGrid img[src]');
    }
    assert.equal(await page.evaluate(async () => !!await (await import('./js/storage.js')).getMediaRecord(window.oldImage)), false);
    await write(page,'expired');
    await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const [expected] = await db.getAllDiaries();
      await db.changeDiary({ expected, diary: { ...expected, deletedAt: Date.now() - db.RETENTION - 1 } });
    });
    await page.reload();
    await page.waitForSelector('#emptyWriteBtn');
    assert.equal(await page.evaluate(async () => (await (await import('./js/storage.js')).getLibrary()).trash.length),0);
  },

  async pages(page) {
    await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const today = new Date();
      today.setFullYear(today.getFullYear()-1);
      const diaries = Array.from({length: 60}, (_,i) => ({
        id:String(i), date: i===59 ? today.toISOString() : new Date(Date.now()-86400000*i).toISOString(),
        title:'row '+i, mood:'😄'
      }));
      await db.applyImportedData(db.parseBackupData({diaries}));
    });
    await page.reload();
    await page.waitForSelector('.diary-card');
    assert.equal(await page.locator('.diary-card').count(),24);
    await page.locator('.diary-card').last().click();
    await page.click('#nextEntry');
    assert.equal(await page.innerText('.view-title'), 'row 24');
    await page.click('#favoriteBtn');
    await page.waitForSelector('#favoriteBtn[aria-pressed=true]');
    await page.click('#pinBtn');
    await page.waitForSelector('#pinBtn[aria-pressed=true]');
    assert.equal(await page.locator('.diary-card').first().getAttribute('data-diary-id'),'24');
    await page.click('[data-collection=favorite]');
    assert.equal(await page.locator('.diary-card').count(),1);
    await page.click('[data-collection=today]');
    assert.equal(await page.innerText('.view-title'),'row 59');
    await page.click('#settingsBtn');
    await page.click('[data-tab=review]');
    assert.equal(await page.locator('.months div').count(),12);
    await page.waitForSelector('.mood-row meter');
    await page.click('[data-memory]');
    assert.equal(await page.innerText('.view-title'),'row 59');
  },

  async zip(page) {
    const result = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const archive = await import('./js/archive.js');
      const blob = new Blob([new Uint8Array(2700000).fill(42)], {type:'video/webm'});
      const thumbBlob = new Blob(['poster'],{type:'image/png'});
      const ref = {id:'id1',name:'clip.webm',type:'video',size:blob.size};
      const diary = {id:'new',title:'secret',date:new Date().toISOString(),tags:[],media:[ref],favorite:true,pinned:true};
      await db.changeDiary({expected:null,diary,records:[{...ref,blob,thumbBlob}]});
      const parts = [];
      await archive.exportArchive({write: part => { parts.push(part); }});
      const plain = new Blob(parts);
      const {blob: sealed} = await archive.exportArchive({password:'long password'});
      const out = [];
      for (const file of [plain,sealed]) {
        const data = await archive.readBackup(file, () => 'long password');
        const [media] = data.mediaRecords;
        out.push([data.diaries[0].pinned,data.diaries[0].favorite,media.blob.size,await media.thumbBlob.text()]);
      }
      // 加密文件内容每次不同，用固定字符可能恰好写回原值。
      async function damaged(file, offset) {
        const byte=new Uint8Array(await file.slice(offset,offset+1).arrayBuffer());
        byte[0] ^= 1;
        return new Blob([file.slice(0,offset),byte,file.slice(offset+1)]);
      }
      for (const bad of [plain.slice(0,-1),await damaged(plain,50),sealed.slice(0,-1),
        await damaged(sealed,150),sealed]) {
        try { await archive.readBackup(bad, () => bad===sealed ? 'wrong' : 'long password'); out.push(false); }
        catch { out.push(true); }
      }
      return out;
    });
    assert.deepEqual(result,[[true,true,2700000,'poster'],[true,true,2700000,'poster'],true,true,true,true,true]);
  },
  async vault(page,url,ctx) {
    const password = 'a secure test password';
    const enter = async (value, repeat = false) => {
      await page.fill('#passwordValue', value);
      if (repeat) await page.fill('#passwordRepeat', value);
      await page.click('#passwordSubmit');
    };
    const privacy = async () => {
      await page.click('#settingsBtn');
      await page.click('[data-tab=privacy]');
    };
    await write(page,'private name',true);
    await page.click('#headerNewBtn');
    await page.fill('#diaryContent','private draft');
    await page.click('#editorCancelBtn');
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#draftNotice');
    await privacy();
    await page.click('#secureBook');
    await enter(password,true);
    await page.getByText('解锁日记本',{exact:true}).waitFor();
    assert.equal(await page.locator('.diary-card').count(),0);
    const encrypted = await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const req = indexedDB.open('CuteDiaryDB');
        req.onsuccess = () => resolve(req.result);
      });
      const result = [];
      for (const store of ['diaries','media','drafts']) {
        const req = db.transaction(store).objectStore(store).getAll();
        const [rec] = await new Promise(resolve => {req.onsuccess = () => resolve(req.result);});
        result.push(!!rec && rec.body instanceof Blob && Object.keys(rec).every(k => ['id','body','parts','stamp'].includes(k)));
      }
      db.close();
      return result;
    });
    assert.deepEqual(encrypted,[true,true,true]);
    await enter('wrong password');
    await page.waitForSelector('#passwordError:not(:empty)');
    await enter(password);
    await page.waitForSelector('#detailImagesGrid img[src]');
    await page.click('#openBackupBtn');
    assert.equal(await page.isVisible('#bindFileBtn'),false);
    assert.equal(await page.isVisible('#exportFullBtn'),false);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportEncryptedBtn')]);
    const bytes = fs.readFileSync(await download.path());
    assert.equal(bytes.includes('private name'),false);
    assert.equal(bytes.subarray(0,8).toString(),'CDRY0003');
    await page.click('#backupModal .icon-close-btn');
    await page.click('#lockBtn');
    await page.getByText('解锁日记本',{exact:true}).waitFor();
    await enter(password);
    await page.click('#draftNotice');
    await page.click('[data-resume]');
    assert.equal(await page.inputValue('#diaryContent'),'private draft');
    await page.click('#editorSaveBtn');
    await page.waitForSelector('#detailEditBtn');
    await privacy();
    await page.click('#secureBook');
    await enter(password);
    await enter(password+'2',true);
    await page.getByText('解锁日记本',{exact:true}).waitFor();
    await enter(password+'2');
    await privacy();
    await page.click('#disableVault');
    await enter(password+'2');
    await page.waitForSelector('#settingsModal',{state:'hidden'});
    await page.waitForSelector('.diary-card');
    await page.reload();
    await page.waitForSelector('.diary-card');
    assert.equal(await page.locator('.diary-card').count(),2);
    const fresh = await page.context().browser().newContext();
    try {
      const other = await fresh.newPage();
      other.setDefaultTimeout(5000);
      await other.goto(url);
      await other.waitForSelector('#emptyWriteBtn');
      await other.setInputFiles('#importInput', { name:'safe.cdiary', mimeType:'application/octet-stream', buffer:bytes });
      await other.fill('#passwordValue',password);
      await other.click('#passwordSubmit');
      await other.click('#confirmModalActions .btn-primary');
      await other.waitForSelector('#detailImagesGrid img[src]');
      assert.equal(await other.innerText('.view-title'),'private name');
    } finally { await fresh.close(); }
  },

  async legacyUpgrade(page,url) {
    await page.goto(new URL('/other/',url).href);
    await page.evaluate(async () => {
      await new Promise((resolve,reject) => {
        const req = indexedDB.deleteDatabase('CuteDiaryDB');
        req.onsuccess = resolve; req.onerror = reject;
      });
      const db = await new Promise((resolve,reject) => {
        const req = indexedDB.open('CuteDiaryDB',1);
        req.onupgradeneeded = () => {
          const db = req.result;
          db.createObjectStore('diaries',{keyPath:'id'}).createIndex('date','date');
          db.createObjectStore('media',{keyPath:'id'});
          db.createObjectStore('meta',{keyPath:'key'});
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = reject;
      });
      const tx = db.transaction(['diaries','meta'],'readwrite');
      tx.objectStore('diaries').put({id:'old',date:'2021-01-01',title:'before v3',content:'text',tags:[],media:[]});
      tx.objectStore('meta').put({key:'libraryRevision',value:8});
      await new Promise(resolve => {tx.oncomplete = resolve;});
      db.close();
    });
    await page.goto(url);
    await page.waitForSelector('.diary-card');
    assert.equal(await page.innerText('.view-title'),'before v3');
    const rollback = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const put = IDBObjectStore.prototype.put;
      try {
        IDBObjectStore.prototype.put = function(row) {
          if (row.key === 'vault') throw new Error('simulated storage failure');
          return put.apply(this,arguments);
        };
        await db.changePassword(null,'sample password');
      } catch {
        const {diaries,revision} = await db.getLibrary();
        return [diaries[0].title,revision,!!await db.vaultConfig()];
      } finally { IDBObjectStore.prototype.put = put; }
    });
    assert.deepEqual(rollback,['before v3',8,false]);
  },


  async spread(page) {
    await page.setViewportSize({ width: 1366, height: 800 });
    const index = page.locator('#timelinePage');
    const reader = page.locator('#entryPage');
    const checkLayout = async () => {
      const left = await index.boundingBox();
      const right = await reader.boundingBox();
      assert.ok(left && right && left.x + left.width < right.x);
      assert.equal(left.y, right.y);
    };
    await checkLayout();
    await page.click('[data-step="-1"]');
    const expected = await page.locator('[data-day="12"]').getAttribute('aria-label');
    await page.click('[data-day="12"]');
    const date = await page.inputValue('#diaryDate');
    assert.ok(expected.startsWith(Number(date.slice(5, 7)) + '月12日'));
    assert.equal(date.slice(8, 10), '12');
    await page.fill('#diaryTitle', 'earlier');
    await page.click('#editorSaveBtn');
    await reader.getByText('earlier', { exact: true }).waitFor();
    await write(page, 'recent');
    await reader.getByText('recent', { exact: true }).waitFor();
    await checkLayout();
    await page.click('#nextEntry');
    assert.equal(await reader.locator('.view-title').innerText(), 'earlier');
    assert.equal(await index.locator('[aria-current] .diary-title').innerText(), 'earlier');
    await page.click('#prevEntry');
    assert.equal(await reader.locator('.view-title').innerText(), 'recent');
    await page.fill('#searchInput', 'earlier');
    await reader.getByText('earlier', { exact: true }).waitFor();
    assert.equal(await reader.locator('.view-title').innerText(), 'earlier');
    await page.fill('#searchInput', 'none');
    await reader.locator('.view-title').waitFor({ state: 'hidden' });
    assert.equal(await reader.locator('.view-title').count(), 0);
    await page.click('#searchClearBtn');
    await page.click('#calendarToggle');
    await page.click('.calendar-day:has(i)');
    await index.locator('.diary-card').first().waitFor();
    await page.click('#detailEditBtn');
    await page.fill('#diaryContent', 'unsaved');
    await index.getByText('earlier', { exact: true }).click();
    await page.click('#confirmModalActions .btn-soft');
    assert.equal(await page.inputValue('#diaryContent'), 'unsaved');
    await page.fill('#tagInputInline', 'draft tag');
    await page.setViewportSize({ width: 390, height: 844 });
    await index.waitFor({ state: 'hidden' });
    assert.equal(await page.inputValue('#tagInputInline'), 'draft tag');
    await page.setViewportSize({ width: 1024, height: 700 });
    await index.waitFor({ state: 'visible' });
    assert.equal(await page.inputValue('#diaryContent'), 'unsaved');
    await page.click('#editorSaveTopBtn');
    await reader.getByText('unsaved', { exact: true }).waitFor();
    await checkLayout();
  },

  async singlePage(page) {
    await page.setViewportSize({ width: 375, height: 780 });
    await page.waitForSelector('#entryPage', { state: 'hidden' });
    await page.click('#emptyWriteBtn');
    await page.fill('#diaryContent', 'mobile');
    await page.click('#editorSaveBtn');
    await page.click('.diary-card');
    await page.waitForSelector('#timelinePage', { state: 'hidden' });
    assert.equal(await page.innerText('.view-content'), 'mobile');
    await page.click('#detailBackBtn');
    await page.waitForSelector('.diary-card');
    assert.equal(await page.locator('#entryPage').isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  },

  async localDates(page) {
    await page.evaluate(() => {
      window.showSaveFilePicker = async ({ suggestedName }) => {
        window.suggestedBackupName = suggestedName;
        throw new DOMException('cancel', 'AbortError');
      };
    });
    await page.click('#openBackupBtn');
    for (const [instant, localDay] of [
      ['2026-12-31T15:59:59Z', '2026-12-31'],
      ['2026-12-31T16:00:00Z', '2027-01-01']
    ]) {
      await page.clock.setFixedTime(new Date(instant));
      for (const [button, prefix] of [['#exportFullBtn', 'backup'], ['#exportTextBtn', 'text']]) {
        const [file] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
        assert.equal(file.suggestedFilename(), 'cute_diary_' + prefix + '_' + localDay + '.json');
        const data = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
        assert.equal(data.exportedAt, new Date(instant).toISOString());
      }
      await page.click('#bindFileBtn');
      assert.equal(await page.evaluate(() => window.suggestedBackupName), 'cute_diary_backup_' + localDay + '.json');
    }
  },

  async offline(page, url, ctx) {
    await page.goto(new URL('/other/', url).href);
    await page.evaluate(() => caches.open('other-project-v1').then(() => true));
    await page.goto(url);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('#emptyWriteBtn');
    assert.ok(await page.evaluate(() => caches.has('other-project-v1')), '其他项目的缓存被删除');
  },

  async tabs(page, url, ctx) {
    await write(page, 'A');
    const other = await ctx.newPage();
    await other.goto(url);
    await other.waitForSelector('.diary-card');
    await write(other, 'B', true);
    await page.locator('#timelinePage').getByText('A', { exact: true }).click();
    await page.click('#detailDeleteBtn');
    await page.click('#confirmModalActions .btn-danger');
    await page.locator('#timelinePage').getByText('A', { exact: true }).waitFor({ state: 'hidden' });
    const got = await other.evaluate(async () => {
      const db = await import('./js/storage.js');
      const rows = await db.getAllDiaries();
      return [rows.length, rows[0].title, !!(await db.getMediaRecord(rows[0].media[0].id))?.blob];
    });
    assert.deepEqual(got, [1, 'B', true]);
    await other.waitForFunction(() => document.querySelectorAll('.diary-card').length === 1);
  },

  async rollback(page) {
    await write(page, 'keeper', true);
    const got = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const original = (await db.getAllDiaries())[0];
      const replacement = { id: 'incoming', title: 'incoming', date: original.date };
      const bad = { diaries: [replacement], media: [{ id: true, dataUrl: 'data:image/png;base64,YWJj' }] };
      const results = [];
      for (const raw of [bad, { diaries: [replacement] }]) {
        const originalPut = IDBObjectStore.prototype.put;
        const originalAdd = IDBObjectStore.prototype.add;
        if (raw !== bad) {
          // 数据已通过预检，模拟 clear 后排入写入请求时的同步异常。
          IDBObjectStore.prototype.put = IDBObjectStore.prototype.add = function (...args) {
            if (this.name === 'diaries') throw new Error('simulated write error');
            return originalPut.apply(this, args);
          };
        }
        let failed = false;
        try { await db.applyImportedData({ ...db.parseBackupData(raw), mode: 'replace' }); }
        catch { failed = true; }
        finally {
          IDBObjectStore.prototype.put = originalPut;
          IDBObjectStore.prototype.add = originalAdd;
        }
        results.push([failed, (await db.getAllDiaries())[0]?.id === original.id,
          !!(await db.getMediaRecord(original.media[0].id))?.blob]);
      }
      return results;
    });
    assert.deepEqual(got, [[true, true, true], [true, true, true]]);
  },

  async backups(page) {
    const got = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const raw = { version: '1.0', diaries: [{ id: 'old', title: 'kept', date: '2024-01-02',
        images: ['data:image/png;base64,YWJj'], videos: ['data:video/webm;base64,ZGVm'] }] };
      const restore = (payload, mode) => db.applyImportedData({ ...db.parseBackupData(JSON.stringify(payload)), mode });
      await restore(raw, 'replace');
      const diaries = await db.getAllDiaries();
      const full = await db.buildBackupPayload({ diaries });
      const light = await db.buildBackupPayload({ diaries, includeMedia: false });
      const results = [];
      for (const copy of [light, { ...full, includesMedia: false, media: [] }]) {
        copy.diaries[0].title = 'edited';
        await restore(copy, 'replace');
        await restore(full, 'merge');
        const after = await db.buildBackupPayload({ diaries: await db.getAllDiaries() });
        results.push([after.diaries[0].title, after.media.length, after.diaries[0].media.length]);
      }
      return results;
    });
    assert.deepEqual(got, [['edited', 2, 2], ['edited', 2, 2]]);
  },

  async conflict(page, url, ctx) {
    await write(page, 'original');
    const other = await ctx.newPage();
    await other.goto(url);
    for (const tab of [page, other]) {
      await tab.click('.diary-title');
      await tab.click('#detailEditBtn');
    }
    await page.fill('#diaryContent', 'draft');
    await other.fill('#diaryContent', 'committed');
    await other.click('#editorSaveBtn');
    await other.waitForSelector('.diary-card');
    await page.click('#editorSaveBtn');
    await page.getByText(/已在其他页面更改/).waitFor();
    assert.equal(await page.inputValue('#diaryContent'), 'draft');
    assert.equal(await page.evaluate(async () => (await (await import('./js/storage.js')).getAllDiaries())[0].content), 'committed');
  },

  async integrity(page) {
    const result = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const entry = { id: 'shared', date: '2025-02-05', media: [{ id: 'photo', type: 'image' }] };
      const full = { diaries: [entry, { ...entry, id: 'other' }],
        media: [{ id: 'photo', type: 'image', dataUrl: 'data:image/png;base64,YWJj' }] };
      const load = (raw, mode) => db.applyImportedData({ ...db.parseBackupData(raw), mode });
      await load(full, 'replace');
      const first = await db.getLibrary();
      await db.changeDiary({ expected: first.diaries[0] });
      const shared = (await db.checkMediaIntegrity()).found;

      // 模拟已经在旧版数据库里存在的断开引用，检查能否补回。
      const conn = await new Promise(ok => {
        const req = indexedDB.open('CuteDiaryDB');
        req.onsuccess = () => ok(req.result);
      });
      const tx = conn.transaction('media', 'readwrite');
      tx.objectStore('media').delete('photo');
      await new Promise(ok => { tx.oncomplete = ok; });
      const broken = (await db.checkMediaIntegrity()).missing;
      let blocked = false;
      try { await db.buildBackupPayload(); } catch { blocked = true; }
      await load(full, 'merge');
      const repaired = await db.checkMediaIntegrity();
      const damaged = conn.transaction('media', 'readwrite');
      damaged.objectStore('media').put({ id: 'photo', type: 'image', size: 3, blob: new Blob([]) });
      await new Promise(ok => { damaged.oncomplete = ok; });
      conn.close();
      await load(full, 'merge');
      const recovered = (await db.getMediaRecord('photo')).blob.size;
      let stale = false;
      try {
        await db.applyImportedData({ ...db.parseBackupData(full), mode: 'replace', expectedRevision: first.revision });
      } catch { stale = true; }
      return [shared, broken, blocked, repaired.missing, repaired.count, stale, recovered];
    });
    assert.deepEqual(result, [1, 1, true, 0, 2, true, 3]);
  },

  async atomicWrite(page) {
    await write(page, 'unchanged', true);
    const result = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const [expected] = await db.getAllDiaries();
      const ref = { id: 'temporary', type: 'image' };
      const diary = { ...expected, media: [ref], title: 'do not commit' };
      const records = [{ ...ref, blob: new Blob(['test']) }];
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'diaries') throw new Error('failed after writing new media');
        return put.apply(this, args);
      };
      try { await db.changeDiary({ expected, diary, records }); }
      catch { /* 检查事务中所有记录的最终状态 */ }
      finally { IDBObjectStore.prototype.put = put; }
      return [(await db.getAllDiaries())[0].title, !!await db.getMediaRecord(ref.id),
        !!await db.getMediaRecord(expected.media[0].id)];
    });
    assert.deepEqual(result, ['unchanged', false, true]);
  },

  async importUI(page) {
    await write(page, 'before', true);
    const incoming = { version: '1.0', diaries: [{ id: 'v1', date: '2024-12-12', title: 'after', images: [], videos: [] }] };
    await page.click('#openBackupBtn');
    await page.click('#checkMediaBtn');
    await page.getByText(/1 个附件可用/).waitFor();
    await page.setInputFiles('#importInput', {
      name: 'diary_data.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming))
    });
    await page.click('#confirmModalActions .btn-danger');
    const download = page.waitForEvent('download');
    await page.click('#confirmModalActions .btn-primary');
    const safety = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
    assert.equal(safety.diaries[0].title, 'before');
    assert.equal(safety.media.length, 1);
    await page.getByRole('button', { name: '确认覆盖' }).click();
    await page.locator('#timelinePage').getByText('after', { exact: true }).waitFor();
    assert.equal(await page.locator('.diary-card').count(), 1);
  },

  async partial(page) {
    await write(page, 'available', true);
    const textOnly = { format: 'cute-diary-backup', version: '2.0', includesMedia: false,
      diaries: [{ id: 'old', title: 'pending', date: '2020-02-03', media: [{ id: 'm', type: 'image' }] }], media: [] };
    await page.click('#openBackupBtn');
    await page.setInputFiles('#importInput', {
      name: 'cute_diary_text_demo.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(textOnly))
    });
    await page.click('#confirmModalActions .btn-primary');
    await page.waitForSelector('#backupModal', { state: 'hidden' });
    await page.click('#openBackupBtn');
    await page.click('#checkMediaBtn');
    const download = page.waitForEvent('download');
    await page.click('#exportPartialBtn');
    const file = await download;
    assert.match(file.suggestedFilename(), /backup_partial/);
    const payload = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    assert.equal(payload.incomplete, true);
    assert.equal(payload.media.length, 1);
    const got = await page.evaluate(async ({ payload, textOnly }) => {
      const db = await import('./js/storage.js');
      await db.applyImportedData({ ...db.parseBackupData(payload), mode: 'replace' });
      const before = await db.checkMediaIntegrity();
      const full = { ...textOnly, includesMedia: true, media: [{ id: 'm', type: 'image', dataUrl: 'data:image/jpeg;base64,YWJj' }] };
      await db.applyImportedData({ ...db.parseBackupData(full), mode: 'merge' });
      return [before.missing, (await db.buildBackupPayload()).media.length];
    }, { payload, textOnly });
    assert.deepEqual(got, [1, 2]);
  },

  async sync(page) {
    await page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('sample.json', { create: true });
      window.showSaveFilePicker = async () => handle;
      window.writes = [];
      handle.createWritable = async () => ({
        write: async json => writes.push(JSON.parse(json).diaries.map(d => d.title).sort()),
        close: async () => { if (writes.length === 2) await new Promise(ok => { window.release = ok; }); }
      });
    });
    await page.click('#openBackupBtn');
    await page.click('#bindFileBtn');
    await page.waitForSelector('#syncNowBtn');
    await page.click('#backupModal .icon-close-btn');
    await write(page, 'A');
    await page.waitForFunction(() => !!window.release);
    await write(page, 'B');
    await page.evaluate(() => window.release());
    await page.waitForFunction(() => writes.length >= 3, null, { timeout: 2000 });
    assert.deepEqual(await page.evaluate(() => writes.at(-1)), ['A', 'B']);
  },

  async syncFailure(page) {
    await page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('sample.json', { create: true });
      window.showSaveFilePicker = async () => handle;
      const real = handle.createWritable.bind(handle);
      handle.createWritable = async () => { throw new Error('simulated write failure'); };
      window.retry = () => { handle.createWritable = real; };
    });
    await page.click('#openBackupBtn');
    await page.click('#bindFileBtn');
    await page.getByText(/simulated write failure/).first().waitFor();
    assert.equal(await page.locator('.toast.success').count(), 0);
    assert.doesNotMatch(await page.innerText('#footerSyncText'), /已.*同步/);
    await page.evaluate(() => window.retry());
    await page.click('#syncNowBtn');
    await page.waitForFunction(() => document.getElementById('footerSyncText').textContent.includes('已同步'));
    assert.equal(await page.evaluate(async () => {
      const { handle } = await (await import('./js/storage.js')).getSavedBackupHandle();
      return JSON.parse(await (await handle.getFile()).text()).includesMedia;
    }), true);
  }
};

(async () => {
  await new Promise(ok => host.listen(0, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + host.address().port + '/cute-diary/';
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL, chromiumSandbox: true,
    args:['--use-fake-device-for-media-stream'] });
  try {
    for (const [name, run] of Object.entries(cases)) {
      if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
      const ctx = await browser.newContext(name === 'localDates' ? { timezoneId: 'Asia/Shanghai' } : {});
      ctx.setDefaultTimeout(name === 'large32' ? 25000 : /4[013]$/.test(name) ? 12000 : 6500);
      const errors = [];
      ctx.on('weberror', e => errors.push(e.error().message));
      try {
        const page = await ctx.newPage();
        if (name !== 'offline') {
          await page.goto(url);
          await page.waitForSelector('#emptyWriteBtn');
        }
        await run(page, url, ctx);
        assert.deepEqual(errors, []);
        console.log('PASS', name);
      } catch (error) {
        process.exitCode = 1;
        console.error('FAIL', name, error.message, errors);
      } finally { await ctx.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => host.close());
