// 全部用例都在隔离的本地浏览器上下文运行。
const assert = require('node:assert/strict');
const primary = '#confirmModalActions .btn-primary';
const input = '#diaryContent';
const read = p => p.evaluate(async()=> (await (await import('./js/storage.js')).getTimeline()).workspace);
const tab = (p,name) => p.locator('.pick-nav').getByText(name,{exact:true}).click();
const select = (p,name) => p.locator('#templateList button').filter({hasText:name}).click();
const waitPref = (p,key,value) => p.waitForFunction(async ([key,value])=>{
  const {workspace} = await (await import('./js/storage.js')).getTimeline();
  return JSON.stringify(workspace.writer[key])===JSON.stringify(value);
},[key,value]);

module.exports = write => ({
  async templates41(p) {
    await p.click('#emptyWriteBtn');
    await p.fill(input,'前后');
    await p.locator(input).evaluate(el=>el.setSelectionRange(1,1));
    await p.click('#writerTemplate');
    assert.equal(await p.locator('#templateList button').count(),14);
    await tab(p,'情感');
    assert.equal(await p.locator('#templateList button').count(),3);
    await tab(p,'日常');
    await select(p,'睡前三问');
    const raw=await p.textContent('#templatePreview');
    assert.match(raw,/最期待/);
    await p.click('#starTemplate');
    await tab(p,'收藏');
    assert.equal(await p.locator('#templateList button').count(),1);
    await p.click('#editTemplate');
    assert.equal(await p.inputValue('#templateBody'),raw);
    await p.fill('#templateName','<i>夜话</i>');
    await p.fill('#templateBody','睡前记录🌙');
    await p.getByText('保存模板',{exact:true}).click();
    await p.getByText('模板已保存',{exact:true}).waitFor();
    await waitPref(p,'favorites',['night']);
    await p.click('#writerTemplate');
    await tab(p,'我的');
    assert.equal(await p.locator('#templateList i').count(),0);
    await select(p,'夜话');
    await p.click('#starTemplate');
    await p.click('#defaultTemplate');
    await p.click(primary);
    assert.equal(await p.inputValue(input),'前睡前记录🌙后');
    const id=(await read(p)).templates[0].id;
    await waitPref(p,'defaults',{main:id});
    await p.click('#editorSaveTopBtn');
    await p.waitForSelector('#historyBtn');
    await p.reload();
    await p.waitForSelector('#historyBtn');
    await p.click('#detailEditBtn');
    assert.equal(await p.inputValue(input),'前睡前记录🌙后');
    assert.equal(await p.isVisible('#clearStarter'),false);
    await p.click('#editorCancelBtn');
    await p.click('#headerNewBtn');
    assert.equal(await p.inputValue(input),'睡前记录🌙');
    await p.click('#writerTemplate');
    await tab(p,'最近');
    await select(p,'夜话');
    await p.click('#editTemplate');
    await p.fill('#templateName','晚安');
    await p.fill('#templateBody','新问题');
    await p.click(primary);
    await p.waitForFunction(async()=> (await (await import('./js/storage.js')).getTimeline()).workspace.templates[0].name==='晚安');
    assert.equal(await p.inputValue(input),'睡前记录🌙');
    assert.equal((await read(p)).writer.defaults.main,id);
    await p.click('#editorCancelBtn');
    await p.click('#settingsBtn');
    await p.click('[data-tab=shelf]');
    await p.click('#newBook');
    await p.fill('#bookName','另一册');
    await p.click('#saveBook');
    await p.click('#emptyWriteBtn');
    assert.equal(await p.inputValue(input),'');
    await p.click('#writerTemplate');
    await tab(p,'回顾');
    await select(p,'年度总结');
    await p.click('#defaultTemplate');
    await p.click('#confirmCloseBtn');
    await p.waitForFunction(async()=>Object.keys((await (await import('./js/storage.js')).getTimeline()).workspace.writer.defaults).length===2);
    await p.click('#editorCancelBtn');
    await p.click('#headerNewBtn');
    assert.match(await p.inputValue(input),/今年/);
    await p.click('#clearStarter');
    assert.equal(await p.inputValue(input),'');
    await p.click('#writerTemplate');
    await tab(p,'我的');
    await select(p,'晚安');
    await p.click('#removeTemplate');
    await p.getByRole('button',{name:'删除模板'}).click();
    await p.getByText('模板已删除',{exact:true}).waitFor();
    const saved=await read(p);
    assert.equal(saved.templates.length,0);
    assert.deepEqual(saved.writer.favorites,['night']);
    assert.deepEqual(saved.writer.recent,[]);
    assert.deepEqual(Object.values(saved.writer.defaults),['year']);
    await p.click('#writerTemplate');
    await tab(p,'收藏');
    assert.equal(await p.textContent('#templatePreview'),raw);
    await p.click(primary);
    assert.equal(await p.inputValue(input),raw);
    assert.equal(await p.locator(input).evaluate(e=>e.selectionStart),raw.indexOf('\n')+1);
    await waitPref(p,'recent',['night']);
  },

  async emoji41(p,url,ctx) {
    await p.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await ctx.setOffline(true);
    await p.reload();
    await p.click('#emptyWriteBtn');
    await p.fill(input,'甲乙');
    await p.locator(input).evaluate(el=>el.setSelectionRange(1,1));
    await p.click('#focusWriting');
    await p.click('#writerEmoji');
    for(const w of [320,390,768,1280]){
      await p.setViewportSize({width:w,height:700});
      assert.ok(await p.evaluate(()=>[...document.querySelectorAll('#confirmModal .dialog-card,#emojiChoices,.content-tools,.writing-tools,#entryPage')]
        .every(e=>e.scrollWidth<=e.clientWidth+1)));
    }
    const all=await p.evaluate(async()=>{
      const {emojiList}=await import('./js/emoji.js');
      const {characterCount}=await import('./js/writing.js');
      return [emojiList.length,new Set(emojiList.map(e=>e.icon)).size,emojiList.every(e=>e.name && characterCount(e.icon)===1)];
    });
    assert.deepEqual(all,[478,478,true]);
    await p.fill('#emojiSearch','找不到这个词');
    await p.getByText(/没有找到表情/).waitFor();
    await p.fill('#emojiSearch','家庭');
    const family='👨‍👩‍👧‍👦';
    const pick=icon=>p.click('[data-icon="'+icon+'"]');
    await p.click('#collectEmoji');
    await pick(family);
    assert.equal(await p.inputValue(input),'甲乙');
    await p.click('#collectEmoji');
    await p.click('[aria-label=我的收藏]');
    await pick(family);
    await p.fill('#emojiSearch','爱心');
    await pick('❤️');
    await pick('❤️');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#confirmModal',{state:'hidden'});
    const result='甲'+family+'❤️❤️乙';
    assert.equal(await p.inputValue(input),result);
    assert.equal(await p.textContent('#charCounter'),'5 字');
    assert.equal(await p.locator(input).evaluate(e=>e.selectionEnd),result.length-1);
    assert.equal(await p.locator('#moodSelector .selected').count(),0);
    await waitPref(p,'emojiRecent',['❤️',family]);
    await p.click('#writerEmoji');
    assert.equal(await p.locator('#emojiChoices button').count(),2);
    await p.locator('#confirmModal').click({position:{x:2,y:2}});
    await p.waitForSelector('#confirmModal',{state:'hidden'});
    await p.keyboard.press('Control+s');
    await p.waitForSelector('#historyBtn');
    await p.reload();
    await p.waitForSelector('#historyBtn');
    assert.equal(await p.textContent('.view-content'),result);
    assert.deepEqual((await read(p)).writer.emojiStars,[family]);
  },

  async preferences41(p,url,ctx) {
    await write(p,'原有日记',true);
    const other=await ctx.newPage();
    await other.goto(url);
    await other.waitForSelector('#historyBtn');
    const before=await p.evaluate(async()=> (await import('./js/storage.js')).libraryRevision());
    await p.click('#headerNewBtn');
    await p.click('#writerTemplate');
    await select(p,'感恩日记');
    await p.click('#starTemplate');
    await p.click('#defaultTemplate');
    await p.click('#confirmCloseBtn');
    await waitPref(p,'defaults',{main:'thanks'});
    await p.click('#writerEmoji');
    await p.click('#collectEmoji');
    await p.click('[data-icon="🥰"]');
    await p.click(primary);
    await waitPref(p,'emojiStars',['🥰']);
    assert.equal(await p.evaluate(async()=> (await import('./js/storage.js')).libraryRevision()),before);
    await other.bringToFront();
    await other.click('#headerNewBtn');
    await other.waitForSelector('#clearStarter');
    assert.match(await other.inputValue(input),/感谢/);
    await other.close();
    const result=await p.evaluate(async()=>{
      const db=await import('./js/storage.js');
      const {exportArchive,readBackup}=await import('./js/archive.js');
      const {workspace,revision}=await db.getTimeline();
      const extra={name:'个人模板',text:'私人问题🌷',id:'user_my'};
      const writer={...workspace.writer, favorites:['user_my','thanks'], recent:['day'], emojiRecent:['🥰']};
      await db.saveWorkspace({...workspace,templates:[extra],writer},revision,true);
      let stale=false;
      try { await db.saveWorkspace(workspace,revision,true); } catch {stale=true;}
      const pass='only for testing';
      await db.changePassword(null,pass);
      const raw=await db.getMeta('workspace');
      const preferences={theme:'ivory',sortOrder:'asc',idleMinutes:5,reminderDays:7,historyLimit:5,autoCompressVideo:false};
      const pack=await exportArchive({scope:{preferences}});
      const parsed=await readBackup(pack.blob,()=>pass);
      const plain=await db.buildBackupPayload();
      const clean=(await db.getTimeline()).workspace;
      await db.saveWorkspace({...clean,templates:[],writer:null},await db.libraryRevision(),true);
      await db.applyImportedData({...parsed,mode:'merge'});
      const merged=(await db.getTimeline()).workspace;
      await db.applyImportedData({...parsed,mode:'replace'});
      const restored=(await db.getTimeline()).workspace;
      await db.changePassword(pass,null);
      const after=(await db.getTimeline()).workspace;
      return [stale,!!raw.body&&!raw.templates&&!raw.writer, !plain.writer&&!plain.templates,
        merged.templates.length,restored.templates[0],restored.writer,after.writer];
    });
    const expected={defaults:{main:'thanks'},favorites:['user_my','thanks'],recent:['day'],emojiStars:['🥰'],emojiRecent:['🥰']};
    assert.deepEqual(result,[true,true,true,0,{name:'个人模板',text:'私人问题🌷',id:'user_my'},expected,expected]);
  },

  async prompts41(p) {
    await p.click('#emptyWriteBtn');
    const text=()=>p.textContent('#promptText');
    let question=await text();
    for (const btn of await p.locator('#moodSelector button').all()) {
      await btn.click();
      assert.notEqual(await text(),question);
      question=await text();
      await p.click('#nextPrompt');
      assert.notEqual(await text(),question);
      question=await text();
    }
    assert.equal(await p.inputValue(input),'');
    await p.click('#hidePrompt');
    await p.click('#showPrompt');
    const last=await text();
    await p.fill(input,'今天\n很好');
    await p.locator(input).evaluate(el=>el.setSelectionRange(3,3));
    await p.click('#usePrompt');
    const expected='今天\n'+last+'\n很好';
    assert.equal(await p.inputValue(input),expected);
    await p.waitForFunction(()=>document.querySelector('#draftStatus').textContent.includes('已保存'));
    await p.reload();
    await p.click('#draftNotice');
    await p.getByRole('button',{name:'续写',exact:true}).first().click();
    assert.equal(await p.inputValue(input),expected);
    assert.equal(await p.isVisible('#writingPrompt'),false);
  }
});
