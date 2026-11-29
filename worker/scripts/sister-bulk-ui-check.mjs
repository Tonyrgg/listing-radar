import {_electron as electron} from 'playwright';
import {mkdtemp,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
const root=process.cwd(),temp=await mkdtemp(path.join(os.tmpdir(),'sister-bulk-ui-'));
await mkdir(path.join(temp,'desktop'));await mkdir('../.runtime/sister-bulk-ui',{recursive:true});
const env={...process.env,WORKER_V2_TEST_ROOT:root,WORKER_V2_DESKTOP_TEST_DIR:path.join(temp,'desktop'),TERRITORY_LAB_DATA_DIR:path.join(temp,'territory'),WORKER_V2_SIMULATION:'1',SISTER_KEEPALIVE_ENABLED:'false',CHROME_CDP_URL:'http://127.0.0.1:65531'};
delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({args:[path.join(root,'scripts/fixtures/worker-v2-host.cjs')],env});
try {
 const shell=await app.firstWindow();await shell.locator('[data-scroll="worker-v2"]').click();
 let page;for(let i=0;i<100;i++){page=app.context().pages().find(p=>p.url().endsWith('/territory/renderer/index.html'));if(page)break;await new Promise(r=>setTimeout(r,100));}
 assert.ok(page);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(()=>document.querySelector('#search')?.disabled===false);
 await page.locator('#sister-bulk-open').click();
 for(const name of ['VIA GORIZIA','VIA GIOTTO']) {
   const value=await page.locator('#sister-bulk-streets option').evaluateAll((options,name)=>options.find(o=>o.value.toUpperCase().startsWith(name+' ·'))?.value,name);
   assert.ok(value,name);await page.locator('#sister-bulk-street').fill(value);await page.locator('#sister-bulk-street').dispatchEvent('change');
   await page.locator('#sister-bulk-keyword').fill(name.slice(4));await page.locator('#sister-bulk-name').fill(name);
   await page.locator('#sister-bulk-form button').click();await page.waitForTimeout(200);
 }
 await page.locator('#sister-bulk-start').click();
 await page.waitForFunction(()=>document.querySelector('#sister-bulk-summary').textContent.includes('2/2'),{},{timeout:30000});
 await page.getByRole('button',{name:'Acquisite (2)'}).click();
 await page.screenshot({path:'../.runtime/sister-bulk-ui/desktop.png'});
 assert.equal(await page.locator('#sister-bulk-rows tr').count(),2);assert.deepEqual(errors,[]);
 await page.locator('#sister-bulk-close').click();
 await page.locator('#query-manager').click();
 const rows = page.locator('[data-query-unit]');
 await rows.first().waitFor();
 const initialCount = await rows.count();
 await page.locator('#q-all').click();
 await page.waitForFunction(count => document.querySelectorAll('[data-query-unit]').length > count, initialCount);
 const choice = page.locator('[data-query-select]:not(:disabled)').first();
 await choice.check();
 const key = await choice.getAttribute('data-query-select');
 await page.locator('[data-query-open="' + key + '"]').click();
 await page.locator('#query-unit-detail .unit-expanded').waitFor();
 await page.locator('#q-close-detail').click();
 assert.equal(await choice.isChecked(),true);
 await page.locator('#q-enqueue').click();
 await page.waitForFunction(async key => (await window.territory.snapshot()).queueKeys.includes(key), key);
 await page.locator('#detail-close').click();
 await page.locator('#queue-manager').click();
 await page.locator('[data-queue-scope="ready"]').waitFor();
 await page.locator('[data-queue-scope="attention"]').click();
 assert.equal(await page.locator('#queue-content .unit-table-row').count(),0);
 await page.locator('[data-queue-scope="ready"]').click();
 await page.locator('#queue-continue').click();
 await page.locator('#queue-import').click();
 await page.locator('#queue-content[data-phase="running"] #queue-live').waitFor();
 await page.locator('#queue-content[data-phase="result"] .queue-result-count').waitFor();
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({ok:true,streets:2,completed:2,queryDetail:true,queueScopes:true,queueRun:true,errors}));
} finally {await app.close();}
