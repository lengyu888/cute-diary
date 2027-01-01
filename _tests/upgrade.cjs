// 可选的本地回归测试。只在临时浏览器上下文中运行，不访问已部署的站点。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const assets = ['index.html', 'sw.js', 'styles.css', 'manifest.json', 'icons/icon.svg',
  ...fs.readdirSync(path.join(__dirname, '../js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f)];
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json' };
const { execFileSync } = require('node:child_process');
const withTemplates = process.argv.includes('v40') || process.argv.includes('v41');
const version = process.argv.includes('v41') ? '5eb606f567a9aa66ae62cf25a0eba866c4dd47be' :
  process.argv.includes('v40') ? '63010428dbc9bddd628d88d390a11c3c64e548e3' :
  process.argv.includes('v32') ? '05bc549abe8878ec03591e27ac91e1c122fded13' : '9b5c96cf09c7e06e83a970aaf3d3ebbabf2e7b76';
const original = new Map();
for (const file of execFileSync('git', ['ls-tree', '-r', '--name-only', version], { encoding: 'utf8' }).split('\n')) {
  if (assets.includes(file)) original.set(file, execFileSync('git', ['show', version + ':' + file]));
}
let old = true;
const host = http.createServer((req, res) => {
  const file = req.url === '/cute-diary/' ? 'index.html' : req.url.slice('/cute-diary/'.length);
  if (req.url === '/other/') return res.end('other project');
  if (!req.url.startsWith('/cute-diary/') || !assets.includes(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] + '; charset=utf-8' });
  res.end(old ? original.get(file) : fs.readFileSync(path.join(__dirname, '..', file)));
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

(async () => {
  await new Promise(ok => host.listen(0, '127.0.0.1', ok));
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto('http://127.0.0.1:' + host.address().port + '/cute-diary/');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await write(page, '原版手账', true);
    if (withTemplates) {
      await page.evaluate(async withWriter => {
        const db = await import('./js/storage.js');
        const template={name:'旧模板',text:'第一行\n第二行🌙'};
        const value={books:[],templates:[template]};
        if (withWriter) {
          template.id='user_legacy';
          value.writer={defaults:{main:template.id},favorites:[template.id],recent:[template.id],emojiStars:['🥰'],emojiRecent:['😊']};
        }
        await db.saveWorkspace(value,await db.libraryRevision());
      },process.argv.includes('v41'));
    }
    const backups = await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const { exportArchive } = await import('./js/archive.js');
      const [d] = await db.getAllDiaries();
      const fields = { title: '待续写', content: '未完', mood: '', weather: '', date: d.date, tags: [] };
      await db.writeDraft('pending', { time: Date.now(), original: null, fields, media: [], records: [] }, null);
      const files = [new Blob([JSON.stringify(await db.buildBackupPayload())]), (await exportArchive()).blob];
      await db.changePassword(null, 'previous password');
      files.push((await exportArchive()).blob);
      if (db.saveWorkspace) {
        const preferences={theme:'cute',sortOrder:'desc',idleMinutes:5,reminderDays:7,historyLimit:5,autoCompressVideo:false};
        files.push((await exportArchive({scope:{preferences,drafts:true}})).blob);
      }
      return Promise.all(files.map(async f => Array.from(new Uint8Array(await f.arrayBuffer()))));
    });
    old = false;
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    await page.click('#updateAppBtn');
    const unlock = async () => {
      await page.fill('#passwordValue', 'previous password');
      await page.click('#passwordSubmit');
      await page.waitForSelector('.diary-card');
      await page.waitForSelector('#historyBtn');
    };
    await unlock();
    const results = await page.evaluate(async files => {
      const db = await import('./js/storage.js');
      const { readBackup } = await import('./js/archive.js');
      const { verifyBackup, trialRestore } = await import('./js/recovery.js');
      const [d] = await db.getAllDiaries();
      const conn = await new Promise(resolve => {
        const req = indexedDB.open('CuteDiaryDB');
        req.onsuccess = () => resolve(req.result);
      });
      const req = conn.transaction('summaries').objectStore('summaries').get(d.id);
      const row = await new Promise(resolve => { req.onsuccess = () => resolve(req.result); });
      conn.close();
      const checks = [];
      for (const file of files.slice(0,3)) {
        const parsed = await readBackup(new Blob([Uint8Array.from(file)]), () => 'previous password');
        checks.push((await verifyBackup(parsed)).identical && (await trialRestore(parsed)).includes('试恢复通过'));
      }
      return [conn.version, row.body instanceof Blob && !row.preview, d.title, d.media.length,
        (await db.loadDraft('pending')).fields.title, ...checks, (await caches.keys()).some(k => k.endsWith(':v4.3.0'))];
    }, backups);
    assert.deepEqual(results, [3, true, '原版手账', 1, '待续写', true, true, true, true]);
    if (withTemplates) {
      const legacy = await page.evaluate(async bytes => {
        const {readBackup}=await import('./js/archive.js');
        const {getTimeline}=await import('./js/storage.js');
        const backup=await readBackup(new Blob([Uint8Array.from(bytes)]),()=> 'previous password');
        const before=(await getTimeline()).workspace.templates[0];
        return [before.name,before.text,backup.migration.templates[0].text,backup.migration.drafts[0].fields.title];
      },backups[3]);
      assert.deepEqual(legacy,['旧模板','第一行\n第二行🌙','第一行\n第二行🌙','待续写']);
    }
    if (process.argv.includes('v41')) {
      const writers=await page.evaluate(async bytes=>{
        const {readBackup}=await import('./js/archive.js');
        const {getTimeline}=await import('./js/storage.js');
        const {trialRestore}=await import('./js/recovery.js');
        const data=await readBackup(new Blob([Uint8Array.from(bytes)]),()=> 'previous password');
        await trialRestore(data);
        return [(await getTimeline()).workspace.writer,data.migration.writer];
      },backups[3]);
      for (const writer of writers) assert.deepEqual(writer,{defaults:{main:'user_legacy'},favorites:['user_legacy'],
        recent:['user_legacy'],emojiStars:['🥰'],emojiRecent:['😊']});
    }
    await page.context().setOffline(true);
    await page.reload();
    await unlock();
    assert.equal(await page.evaluate(async () => {
      const db = await import('./js/storage.js');
      const { exportArchive } = await import('./js/archive.js');
      return (await exportArchive()).blob.size > 0 && (await db.buildBackupPayload()).media.length === 1;
    }), true);
    if (withTemplates) {
      await page.click('#headerNewBtn');
      if (process.argv.includes('v41')) {
        assert.equal(await page.inputValue('#diaryContent'),'第一行\n第二行🌙');
        await page.click('#clearStarter');
      }
      await page.click('#writerTemplate');
      await page.getByText('插入正文',{exact:true}).click();
      assert.equal(await page.inputValue('#diaryContent'),'第一行\n第二行🌙');
    }
    assert.deepEqual(errors, []);
    console.log('PASS',version.slice(0,7),'-> V4.3, encrypted DB, draft, image, JSON/ZIP/CDIARY and offline reload');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => host.close());
