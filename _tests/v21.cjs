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
    assert.equal(await reader.locator('.view-title').innerText(), 'earlier');
    await page.fill('#searchInput', 'none');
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
    await page.waitForSelector('#diaryListContainer');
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
        const req = indexedDB.open('CuteDiaryDB', 1);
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
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL, chromiumSandbox: true });
  try {
    for (const [name, run] of Object.entries(cases)) {
      const ctx = await browser.newContext(name === 'localDates' ? { timezoneId: 'Asia/Shanghai' } : {});
      ctx.setDefaultTimeout(5000);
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
