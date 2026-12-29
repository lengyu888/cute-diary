// node _tests/v21.cjs benchmark
// 同一页预热一次、测量五次。单篇存储与整库 JSON 写入分别计时。
async function measure(page) {
  const result = await page.evaluate(async () => {
    const db = await import('./js/storage.js');
    const result = [];
    const median = xs => xs.sort((a,b) => a-b)[2].toFixed(1);
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle('benchmark.json', {create:true});
    for (const encrypted of [false,true]) {
      if (encrypted) await db.changePassword(null,'benchmark only');
      for (const size of [100,1000,5000]) {
        const diaries = Array.from({length:size},(_,i)=>({
          id:'id'+i, date:new Date(Date.now()-i*86400000).toISOString(),
          title:'demo '+i, content:'风吹过河面。'.repeat(50), tags:['demo'], media:[]
        }));
        await db.applyImportedData({mode:'replace',...db.parseBackupData({diaries})});
        const trials=[], sync=[];
        let current=await db.getDiary('id0');
        for(let n=0;n<6;n++) {
          const diary={...current,content:current.content+'a'};
          const start=performance.now();
          const change=await db.changeDiary({expected:current,diary});
          if(n) trials.push(performance.now()-start);
          current=change.diary;
          if (!encrypted) {
            const syncStart=performance.now();
            await db.writeBackupToHandle(file,await db.buildBackupPayload());
            if(n) sync.push(performance.now()-syncStart);
          }
        }
        result.push({size,encrypted,saveMs:median(trials),fullSyncMs:sync.length ? median(sync) : 'disabled'});
      }
    }
    return result;
  });
  console.table(result);
}

module.exports = measure;
