import {_electron as electron} from 'playwright';import {mkdtemp,mkdir} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const profile=await mkdtemp(path.join(os.tmpdir(),'packaged-worker-v2-'));
const env={...process.env,PACKAGED_TEST_PROFILE:profile,PACKAGED_TEST_ROOT:root,PACKAGED_TEST_ASSETS:path.join(root,'release/win-unpacked/resources/territory')};delete env.ELECTRON_RUN_AS_NODE;
const application=await electron.launch({args:[path.join(root,'scripts/fixtures/packaged-territory-host.cjs')],env});
const failures=[];
async function until(check) {
 const deadline=Date.now()+15000;
 while(Date.now()<deadline) { if(await check())return; await new Promise(resolve=>setTimeout(resolve,80)); }
 throw Error('Stato del Worker simulato non raggiunto');
}
try{const page=await application.firstWindow();page.on('pageerror',e=>failures.push(e.message));page.on('requestfailed',r=>{if(r.url().startsWith('file:'))failures.push(r.url()+': '+r.failure()?.errorText);});
 await page.waitForFunction(()=>window.territory&&document.querySelector('#map')?.classList.contains('leaflet-container')&&!document.querySelector('#search')?.disabled,{},{timeout:20000});
 const result=await page.evaluate(async()=>{const s=await window.territory.snapshot();return{streets:s.streets.length,mapLoaded:!!document.querySelector('#map canvas'),searchEnabled:!document.querySelector('#search').disabled};});
 if(!result.streets||!result.mapLoaded||failures.length)throw Error(JSON.stringify({result,failures}));
 await page.locator('#zone-streets-open').click();await page.locator('#zone-streets-dialog[open]').waitFor();await page.locator('#zone-streets-count').filter({hasText:/vie/}).waitFor();await mkdir(path.join(root,'../.runtime/packaged-worker-v2'),{recursive:true});await page.screenshot({path:path.join(root,'../.runtime/packaged-worker-v2/desktop.png')});
 await page.locator('#zone-streets-close').click();
 const street=await page.evaluate(async()=> (await window.territory.snapshot()).streets.find(s=>!s.needsReview&&s.geometry&&s.catalogKind!=='network'&&s.name.includes('CASTELLUCCI')));
 if(!street)throw Error('Via di collaudo non disponibile');
 await page.evaluate(id=>window.territory.start({streetId:id,operation:'scan'}),street.id);
 await until(()=>page.evaluate(async id=>(await window.territory.detail(id)).runs.at(-1)?.state==='completed'&&!(await window.territory.snapshot()).activeRun,street.id));
 const unit=await page.evaluate(async id=>(await window.territory.detail(id)).units[0],street.id);
 if(!unit)throw Error(JSON.stringify(await page.evaluate(async id=>{const d=await window.territory.detail(id);return {street:d.street?.id,runs:d.runs.map(r=>[r.error,r.handled,r.state]),reasons:d.quarantine.map(q=>q.reason)}},street.id)));
 await page.evaluate(key=>window.territory.enqueue({keys:[key]}),unit.key);
 await page.locator('#queue-manager').click();
 await page.locator('[data-unit-open]').first().click();
 await page.locator('[data-copy-owner]').first().evaluate(button=>button.closest('details').open=true);
 await page.locator('[data-copy-owner]').first().click();
 await until(async ()=>(await application.evaluate(({clipboard})=>clipboard.readText())).includes(unit.source.owners[0].taxCode));
 const run=await page.evaluate(key=>window.territory.start({queue:true,selected:[key],operation:'apply'}),unit.key);
 await until(()=>page.evaluate(async id=>(await window.territory.queue()).runs.find(r=>r.id===id)?.state==='completed',run));
 await page.locator('[data-disclosure="queue-history"] > summary').click();
 await page.locator('[data-run-report]').first().locator('summary').click();
 await page.locator('.run-report-table').getByText('Scheda verificata senza attività').waitFor();
 if(failures.length)throw Error(JSON.stringify(failures));
 console.log(JSON.stringify({...result,zoneDirectoryOpened:true,ownerCopy:true,runReportOpened:true,failures}));
}finally{await application.close();}
