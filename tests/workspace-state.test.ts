import {beforeEach,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({owner:vi.fn(),prefs:vi.fn(),snapshot:vi.fn(),upsert:vi.fn(),photos:vi.fn(),noticeDates:vi.fn()}));
vi.mock('@/lib/workspace-state',()=>({workspaceOwner:mocks.owner,readWorkspacePreferences:mocks.prefs,latestWorkspaceSnapshot:mocks.snapshot,noticeTabs:['mercato','opportunita','privati','usciti','notizie']}));
vi.mock('@/lib/supabase/service',()=>({getSupabaseServiceClient:()=>({from:()=>({upsert:mocks.upsert,select:()=>({in:mocks.noticeDates})})})}));
vi.mock('@/lib/lifecycle-photos',()=>({readPropertyThumbnails:mocks.photos}));
import {GET,POST} from '../app/api/workspace-state/route';
const owner='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',property='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
beforeEach(()=>{vi.clearAllMocks();mocks.owner.mockResolvedValue(owner);mocks.prefs.mockResolvedValue([]);mocks.snapshot.mockResolvedValue({mercato:{[property]:'version2'},opportunita:{},privati:{},usciti:{},notizie:{}});mocks.upsert.mockResolvedValue({error:null});mocks.noticeDates.mockResolvedValue({data:[],error:null});});
const request=(body:unknown,origin='http://localhost')=>new Request('http://localhost/api/workspace-state',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)});
it('distinguishes unread new records, updates and an individually acknowledged version',async()=>{
 let data=await (await GET()).json();expect(data.notices.mercato[property]).toBe('new');
 mocks.prefs.mockResolvedValue([{key:`workspace:${owner}:read:mercato`,value:{[property]:'version1'}}]);data=await (await GET()).json();expect(data.notices.mercato[property]).toBe('updated');
 mocks.prefs.mockResolvedValue([{key:`workspace:${owner}:record:mercato:${property}`,value:'version2'}]);data=await (await GET()).json();expect(data.notices.mercato).toEqual({});
});
it('saves the authenticated account favorite and ignores a supplied different owner',async()=>{
 expect((await POST(request({action:'favorite',id:property,active:true,owner:'other'}))).status).toBe(200);
 expect(mocks.upsert).toHaveBeenCalledWith({key:`workspace:${owner}:favorite:${property}`,value:true},{onConflict:'key'});
});
it('rejects unauthenticated changes and cross origin writes',async()=>{
 mocks.owner.mockResolvedValue(null);expect((await POST(request({action:'favorite',id:property,active:true}))).status).toBe(401);
 mocks.owner.mockResolvedValue(owner);expect((await POST(request({action:'favorite',id:property,active:true},'https://evil.example'))).status).toBe(403);expect(mocks.upsert).not.toHaveBeenCalled();
});
it('acknowledges the actual current record version and rejects absent records',async()=>{
 expect((await POST(request({action:'read',tab:'mercato',id:property}))).status).toBe(200);expect(mocks.upsert).toHaveBeenCalledWith([{key:`workspace:${owner}:property:${property}`,value:'version2'}],{onConflict:'key'});
 expect((await POST(request({action:'read',tab:'mercato',id:'absent'}))).status).toBe(409);
});

it('returns authentication required rather than a false database outage for anonymous notification reads',async()=>{mocks.owner.mockResolvedValue(null);expect((await GET()).status).toBe(401);expect(mocks.snapshot).not.toHaveBeenCalled();});

it('returns a field recap for updated properties',async()=>{
 mocks.snapshot.mockResolvedValue({mercato:{[property]:{hash:'v2',fields:{latest_asking_price:120000}}},opportunita:{},privati:{},usciti:{},notizie:{}});
 mocks.prefs.mockResolvedValue([{key:`workspace:${owner}:record:mercato:${property}`,value:{hash:'v1',fields:{latest_asking_price:130000}}}]);
 const data=await(await GET()).json();expect(data.notices.mercato[property]).toBe('updated');expect(data.updates.mercato[property].changes[0]).toMatchObject({field:'latest_asking_price',before:130000,after:120000});
});
it('acknowledges a property across all its views and rejects a stale displayed version',async()=>{
 const version={hash:'v2',fields:{latest_asking_price:120000}};mocks.snapshot.mockResolvedValue({mercato:{[property]:version},opportunita:{[property]:version},privati:{},usciti:{},notizie:{}});
 expect((await POST(request({action:'read-property',id:property,tab:'mercato',expectedHash:'v1'}))).status).toBe(409);expect(mocks.upsert).not.toHaveBeenCalled();
 expect((await POST(request({action:'read-property',id:property,tab:'mercato',expectedHash:'v2'}))).status).toBe(200);expect(mocks.upsert).toHaveBeenCalledWith([{key:`workspace:${owner}:property:${property}`,value:version}],{onConflict:'key'});
});

it('ignores coordinate-only differences and lists a civic change once across views', async () => {
 const previous = {hash:'previous',fields:{address:'Via Roma',latitude:41.1,longitude:16.69}};
 const current = {hash:'current',fields:{address:'Via Roma'},at:'2026-12-01'};
 const tabs = {privati:{},usciti:{},notizie:{}};
 mocks.prefs.mockResolvedValue(['mercato','opportunita'].map(tab=>({key:`workspace:${owner}:record:${tab}:${property}`,value:previous})));
 mocks.snapshot.mockResolvedValue({...tabs,mercato:{[property]:current},opportunita:{[property]:current}});
 expect((await (await GET()).json()).feed).toEqual([]);
 const civic = {...current,fields:{address:'Via Roma 12'}};
 mocks.snapshot.mockResolvedValue({...tabs,mercato:{[property]:civic},opportunita:{[property]:civic}});
 expect((await (await GET()).json()).feed).toEqual([expect.objectContaining({id:property,notice:'updated',title:'Via Roma 12',tab:'opportunita'})]);
});

it('keeps one notice across Intelligence tabs and honors an older read from another view', async () => {
 const previous = {hash:'read-v1',fields:{address:'Via Roma',latest_asking_price:130000}};
 const current = {hash:'current-v2',fields:{address:'Via Roma',latest_asking_price:120000}};
 const snapshot = {mercato:{[property]:current},opportunita:{[property]:current},privati:{[property]:current},usciti:{},notizie:{}};
 mocks.snapshot.mockResolvedValue(snapshot);
 mocks.prefs.mockResolvedValue([{key:`workspace:${owner}:record:mercato:${property}`,value:previous,updated_at:'2026-12-01T10:00:00Z'}]);
 let result = await (await GET()).json();
 expect(result.notices).toEqual({mercato:{},opportunita:{},privati:{[property]:'updated'},usciti:{},notizie:{}});
 expect(result.feed).toEqual([expect.objectContaining({tab:'privati',changes:[expect.objectContaining({before:130000,after:120000})]})]);
 mocks.prefs.mockResolvedValue([{key:`workspace:${owner}:property:${property}`,value:current,updated_at:'2026-12-01T11:00:00Z'}]);
 mocks.snapshot.mockResolvedValue({...snapshot,privati:{},usciti:{[property]:current}});
 result = await (await GET()).json();
 expect(result.feed).toEqual([]);
});

it('marks only displayed versions with one receipt per property and rejects a stale batch', async () => {
 const items = [{id:property,tab:'mercato',expectedHash:'version2'},{id:property,tab:'opportunita',expectedHash:'version2'}];
 expect((await POST(request({action:'read-visible',items}))).status).toBe(200);
 expect(mocks.upsert).toHaveBeenCalledWith([{key:`workspace:${owner}:property:${property}`,value:'version2'}],{onConflict:'key'});
 mocks.upsert.mockClear();
 expect((await POST(request({action:'read-visible',items:[...items,{id:property,tab:'mercato',expectedHash:'old'}]}))).status).toBe(409);
 expect(mocks.upsert).not.toHaveBeenCalled();
});

it('returns structured address details without changing the property version', async () => {
 const row={hash:'version2',fields:{address:'Appartamento Bitonto Santi Medici',street_number:'12/A'},street:'Via Roma'};
 mocks.snapshot.mockResolvedValue({mercato:{[property]:row},opportunita:{},privati:{},usciti:{},notizie:{}});
 const {feed}=await (await GET()).json();
 expect(feed[0]).toMatchObject({title:'Appartamento Bitonto Santi Medici',street:'Via Roma',civic:'12/A',hash:'version2'});
 expect(mocks.photos).not.toHaveBeenCalled();
});

it('loads thumbnails in an authenticated, bounded batch without reading the full feed', async () => {
 const url='http://localhost/api/workspace-state?thumbnails=';
 mocks.photos.mockResolvedValue({[property]:'/photo'});
 expect(await (await GET(new Request(url+property+','+property))).json()).toEqual({photos:{[property]:'/photo'}});
 expect(mocks.photos).toHaveBeenCalledWith([property]);
 expect(mocks.snapshot).not.toHaveBeenCalled();
 expect((await GET(new Request(url+'invalid'))).status).toBe(400);
 expect((await GET(new Request(url+Array(26).fill(property).join(',')))).status).toBe(400);
 mocks.owner.mockResolvedValue(null);
 expect((await GET(new Request(url+property))).status).toBe(401);
});

it('returns the original notice creation date instead of the property observation date', async () => {
 const key=`workspace:${owner}:notice-created:property:${property}`;
 const version={hash:'version2',fields:{address:'Via Roma'},at:'2026-11-25T10:00:00Z'};
 const createdAt='2026-12-04T16:20:00.000Z';
 mocks.snapshot.mockResolvedValue({mercato:{[property]:version},opportunita:{[property]:version},privati:{},usciti:{},notizie:{}});
 mocks.noticeDates.mockResolvedValue({data:[{key,value:createdAt}],error:null});
 const initial=await (await GET()).json();
 expect(initial.feed).toEqual([expect.objectContaining({createdAt,at:version.at})]);
 expect(mocks.upsert).toHaveBeenCalledWith([{key,value:expect.any(String)}],{onConflict:'key',ignoreDuplicates:true});
 mocks.upsert.mockClear();
 mocks.prefs.mockResolvedValue([{key,value:createdAt}]);
 const reopened=await (await GET()).json();
 expect(reopened.feed[0].createdAt).toBe(createdAt);
 expect(mocks.upsert).not.toHaveBeenCalled();
});

it('keeps the timestamp of an update across views and creates a new one for a later version', async () => {
 const key=`workspace:${owner}:property:${property}`;
 const receipt={key,value:{hash:'read-v1',fields:{latest_asking_price:140000}},updated_at:'2026-12-03T10:00:00Z'};
 const createdAt='2026-12-04T16:20:00.000Z';
 let version={hash:'v2',fields:{latest_asking_price:130000}};
 const snapshot=()=>({mercato:{[property]:version},opportunita:{[property]:version},privati:{},usciti:{},notizie:{}});
 mocks.snapshot.mockResolvedValue(snapshot());
 mocks.prefs.mockResolvedValue([receipt]);
 mocks.noticeDates.mockImplementation(async (column,keys) => ({data:[{key:keys[0],value:createdAt}]}));
 expect((await (await GET()).json()).feed).toEqual([expect.objectContaining({notice:'updated',createdAt,tab:'opportunita'})]);
 const creationKey=mocks.upsert.mock.calls[0][0][0].key;
 expect(creationKey).toMatch(/:notice-created:property:.*:updated:/);
 mocks.upsert.mockClear();
 mocks.prefs.mockResolvedValue([receipt,{key:creationKey,value:createdAt}]);
 mocks.snapshot.mockResolvedValue({...snapshot(),opportunita:{},usciti:{[property]:version}});
 expect((await (await GET()).json()).feed).toEqual([expect.objectContaining({notice:'updated',createdAt,tab:'usciti'})]);
 expect(mocks.upsert).not.toHaveBeenCalled();
 version={hash:'v3',fields:{latest_asking_price:120000}};
 mocks.snapshot.mockResolvedValue(snapshot());
 await GET();
 expect(mocks.upsert.mock.calls[0][0][0].key).not.toBe(creationKey);
});
