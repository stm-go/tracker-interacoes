import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { projectsRepository } from '../server/projects.mjs';
import { weekPeriod } from '../server/week-calendar.mjs';
import { weeklyHistoryRepository } from '../server/weekly-history.mjs';

const now = new Date('2026-12-14T13:00:00Z');
const conflict = e => e.status === 409;
const invalid = e => e.status === 400;
const days = ['SEG','TER','QUA','QUI','SEX'];
const makeProject = (id, extra = {}) => ({id, name:'Fixture '+id, isArchived:false, start:'f', end:'g', percent:37, previousWeekInteractions:'3/5', unknown:{keep:true}, weekdayLogs:days.map((day,i)=>({day,done:i<2,confirmed:i===0,extra:i})), ...extra});
const a = makeProject('a'), b = makeProject('b'), z = makeProject('z',{isArchived:true});
const request = (projects = [{id:'a',version:'7'},{id:'b',version:'7'}], weekStart='2026-12-07') => ({weekStart,projects});
const copy = structuredClone;

// A transactional transport double models PostgreSQL effects. The VM runs real SQL
// against a disposable database before release; this suite tests repository decisions.
function fixture(projects=[a,b,z]) {
  let state={rows:new Map(projects.map(project=>[project.id,{project:copy(project),version:'7'}])),closures:new Map(),history:[]};
  let transaction=null, revision=7, failure=null, released=0, locked=false;
  const query=async(sql,args=[])=>{
    const s=sql.replace(/\s+/g,' ').trim();
    if(s==='BEGIN'){assert.equal(transaction,null);transaction=copy(state);return {rows:[]};}
    if(s==='COMMIT'){assert.ok(transaction);transaction=null;locked=false;return {rows:[]};}
    if(s==='ROLLBACK'){assert.ok(transaction);state=transaction;transaction=null;locked=false;return {rows:[]};}
    if(s.startsWith('SET LOCAL '))return {rows:[]};
    if(s==='LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE'){assert.ok(transaction);locked=true;return {rows:[]};}
    if(s==='SELECT metadata AS project, xmin::text AS version FROM public.projects ORDER BY id')return {rows:[...state.rows.values()].map(r=>copy(r))};
    if(s.startsWith('SELECT id, metadata AS project, xmin::text AS version FROM public.projects')){
      assert.ok(locked);return {rows:[...state.rows.entries()].map(([id,r])=>({id,...copy(r)})).sort((a,b)=>a.id.localeCompare(b.id))};
    }
    if(s.startsWith('SELECT to_char(week_start') && s.includes('FROM public.weekly_closures')){
      const weekStart=[...state.closures.keys()].sort().at(-1);return {rows:weekStart?[{weekStart}]:[]};
    }
    if(s.startsWith('INSERT INTO public.weekly_closures')){
      assert.ok(locked);assert.ok(!state.closures.has(args[0]));state.closures.set(args[0],'2026-12-14T13:00:00Z');return {rowCount:1,rows:[]};
    }
    if(s.startsWith('INSERT INTO public.project_week_history')){
      assert.ok(locked);const [id,weekStart,logs,interactions,responses,legacy]=args;
      const previous=state.history.some(h=>h.id===id);
      state.history.push({id,weekStart,weekdayLogs:JSON.parse(logs),interactions,responses,legacy:previous?null:legacy,closedAt:state.closures.get(weekStart)});
      return {rowCount:1,rows:[]};
    }
    if(s.startsWith('UPDATE public.projects SET metadata = $2')){
      assert.ok(locked);const [id,project,version]=args;
      if(failure===id)throw Object.assign(Error('injected write failure'),{code:'XX000'});
      if(state.rows.get(id)?.version!==version)return {rows:[]};
      const row={project:copy(project),version:String(++revision)};state.rows.set(id,row);return {rows:[copy(row)]};
    }
    if(s.startsWith('SELECT CASE WHEN first_snapshot.week_start IS NULL')){
      const [id,before]=args; const row=state.rows.get(id);if(!row)return {rows:[]};
      const all=state.history.filter(h=>h.id===id).sort((a,b)=>b.weekStart.localeCompare(a.weekStart));
      const entries=all.filter(h=>!before||h.weekStart<before).slice(0,53).map(({id,legacy,...h})=>({...h,weekEnd:weekPeriod(h.weekStart,now).weekEnd}));
      return {rows:[{legacyPreviousWeekInteractions:all.length?all.at(-1).legacy:row.project.previousWeekInteractions??null,entries:copy(entries)}]};
    }
    throw Error('Unexpected SQL: '+s);
  };
  const pool={query,async connect(){return {query,release(){assert.equal(transaction,null);released++;}};}};
  return {pool,repo:weeklyHistoryRepository(pool),snapshot:()=>copy(state),row:id=>copy(state.rows.get(id)),change:(id,p)=>state.rows.set(id,{project:copy(p),version:String(++revision)}),fail:id=>failure=id,seed:(entries)=>{state.history.push(...copy(entries));},released:()=>released};
}

test('calendar spans Monday through Friday',()=>assert.deepEqual(weekPeriod('2026-12-07',now),{weekStart:'2026-12-07',weekEnd:'2026-12-11'}));
test('calendar spans year boundary',()=>assert.deepEqual(weekPeriod('2025-12-29',now),{weekStart:'2025-12-29',weekEnd:'2026-01-02'}));
test('calendar accepts current Monday only after Sao Paulo midnight',()=>{
  assert.throws(()=>weekPeriod('2026-12-14',new Date('2026-12-14T02:59:59Z')),invalid);
  assert.deepEqual(weekPeriod('2026-12-14',new Date('2026-12-14T03:00:00Z')),{weekStart:'2026-12-14',weekEnd:'2026-12-18'});
});
for(const v of ['2026-12-08','2026-02-30','2026-12-21','07/12/2026','2026-12-7','0000-01-01',' 2026-12-07',null,42])test('calendar rejects '+JSON.stringify(v),()=>assert.throws(()=>weekPeriod(v,now),invalid));
test('close stores original logs and totals, resets only active flags, preserves legacy dates and archived row',async()=>{
  const f=fixture(),before=f.snapshot();const out=await f.repo.close(request(),now);
  assert.deepEqual([out.weekStart,out.weekEnd],['2026-12-07','2026-12-11']);assert.equal(out.rows.length,2);
  const after=f.snapshot();assert.equal(after.closures.size,1);assert.equal(after.history.length,2);
  for(const p of [a,b]){
    const h=after.history.find(h=>h.id===p.id);assert.deepEqual(h.weekdayLogs,p.weekdayLogs);assert.equal(h.interactions,2);assert.equal(h.responses,1);assert.equal(h.legacy,'3/5');
    const expected={...p,previousWeekInteractions:'2/5',weekdayLogs:p.weekdayLogs.map(d=>({...d,done:false,confirmed:false}))};assert.deepEqual(f.row(p.id).project,expected);assert.deepEqual(out.rows.find(r=>r.project.id===p.id),f.row(p.id));assert.notEqual(f.row(p.id).version,'7');
  }
  assert.deepEqual(f.row('z'),before.rows.get('z'));assert.equal(f.released(),1);
});
test('second valid period preserves first snapshot and stores no invented legacy count',async()=>{
  const f=fixture();await f.repo.close(request(),now);const first=f.snapshot().history;
  const newA={...f.row('a').project,weekdayLogs:days.map((day,i)=>({day,done:i===4,confirmed:i===4}))};f.change('a',newA);
  await f.repo.close(request(['a','b'].map(id=>({id,version:f.row(id).version})),'2026-12-14'),now);
  const h=f.snapshot().history;assert.deepEqual(h.slice(0,2),first);assert.equal(h.length,4);assert.deepEqual(h[2].weekdayLogs,newA.weekdayLogs);assert.equal(h[2].interactions,1);assert.equal(h[2].responses,1);assert.equal(h[2].legacy,null);assert.equal(h[3].interactions,0);
});
for(const period of ['2026-12-07','2026-11-30'])test('duplicate or out of order '+period+' leaves all state unchanged',async()=>{
  const f=fixture();await f.repo.close(request(),now);const before=f.snapshot();await assert.rejects(()=>f.repo.close(request(['a','b'].map(id=>({id,version:f.row(id).version})),period),now),conflict);assert.deepEqual(f.snapshot(),before);
});
for(const [label,projects] of [['missing active',[{id:'a',version:'7'}]],['extra archived',[{id:'a',version:'7'},{id:'b',version:'7'},{id:'z',version:'7'}]],['stale version',[{id:'a',version:'7'},{id:'b',version:'6'}]],['unknown id',[{id:'a',version:'7'},{id:'x',version:'7'}]]])test(label+' rolls back without writes',async()=>{const f=fixture(),before=f.snapshot();await assert.rejects(()=>f.repo.close(request(projects),now),conflict);assert.deepEqual(f.snapshot(),before);});
for(const [label,projects] of [['duplicate IDs',[{id:'a',version:'7'},{id:'a',version:'7'}]],['empty',[]],['invalid version',[{id:'a',version:'no'}]],['invalid id',[{id:'',version:'7'}]],['non-array',null]])test(label+' request rejects',async()=>{const f=fixture(),before=f.snapshot();await assert.rejects(()=>f.repo.close(request(projects),now),invalid);assert.deepEqual(f.snapshot(),before);});
test('no active projects cannot close a week',async()=>{const f=fixture([z]),before=f.snapshot();await assert.rejects(()=>f.repo.close(request([{id:'z',version:'7'}]),now),conflict);assert.deepEqual(f.snapshot(),before);});
for(const [label,log] of [['wrong days',a.weekdayLogs.slice(1)],['response without interaction',a.weekdayLogs.map((d,i)=>i===4?{...d,confirmed:true}:d)],['wrong day order',a.weekdayLogs.slice().reverse()],['nonboolean flag',a.weekdayLogs.map((d,i)=>i===0?{...d,done:'true'}:d)]])test(label+' rejects without reset',async()=>{const f=fixture([a,{...b,weekdayLogs:log},z]),before=f.snapshot();await assert.rejects(()=>f.repo.close(request(),now),conflict);assert.deepEqual(f.snapshot(),before);});
test('failure updating second project rolls back first project, snapshots and closure',async()=>{const f=fixture(),before=f.snapshot();f.fail('b');await assert.rejects(()=>f.repo.close(request(),now),/injected write failure/);assert.deepEqual(f.snapshot(),before);assert.equal(f.released(),1);});
test('history without a snapshot reports only the existing undated count',async()=>{const f=fixture();assert.deepEqual(await f.repo.list('a'),{entries:[],legacyPreviousWeekInteractions:'3/5',nextBefore:null});});
test('history reads archived project and leaves original legacy count independent of current counter',async()=>{const f=fixture();await f.repo.close(request(),now);f.change('a',{...f.row('a').project,isArchived:true,previousWeekInteractions:'0/5'});const h=await f.repo.list('a');assert.equal(h.legacyPreviousWeekInteractions,'3/5');assert.equal(h.nextBefore,null);assert.deepEqual(h.entries[0],{weekStart:'2026-12-07',weekEnd:'2026-12-11',closedAt:'2026-12-14T13:00:00Z',weekdayLogs:a.weekdayLogs,interactions:2,responses:1});});
test('history missing project returns 404, invalid cursor returns 400',async()=>{const f=fixture();await assert.rejects(()=>f.repo.list('missing'),e=>e.status===404);await assert.rejects(()=>f.repo.list('a','2026-12-08'),invalid);});
test('history has 52 entries per page, exclusive cursor, no duplicate and original legacy count',async()=>{
  const f=fixture();const monday=new Date('2026-12-07T00:00:00Z');const entries=Array.from({length:54},(_,i)=>{const d=new Date(monday);d.setUTCDate(d.getUTCDate()-i*7);return {id:'a',weekStart:d.toISOString().slice(0,10),weekdayLogs:copy(a.weekdayLogs),interactions:2,responses:1,legacy:i===53?'3/5':null,closedAt:'2026-12-14T13:00:00Z'};});f.seed(entries);
  const page=await f.repo.list('a');assert.equal(page.entries.length,52);assert.equal(page.nextBefore,entries[51].weekStart);assert.equal(page.legacyPreviousWeekInteractions,'3/5');const next=await f.repo.list('a',page.nextBefore);assert.equal(next.entries.length,2);assert.equal(next.nextBefore,null);assert.equal(next.legacyPreviousWeekInteractions,'3/5');assert.equal(new Set([...page.entries,...next.entries].map(e=>e.weekStart)).size,54);
});

// Load the real server module and invoke its actual HTTP handler. Substitute
// the unavailable PG transport and listening socket only, not route logic.
async function httpFixture(f=fixture()) {
  let handler;
  const context=vm.createContext({Buffer,URL,console:{error(){}},process:{env:{TRACKER_DB_PASSWORD:'fixture-only'},once(){}}});
  const modules={
    'node:http':{createServer(fn){handler=fn;return {listen(){},close(){}};}},
    'node:fs/promises':{readFile},
    'pg':{Pool:class {constructor(){return f.pool;}}},
    './projects.mjs':{projectsRepository},
    './weekly-history.mjs':{weeklyHistoryRepository},
  };
  const source=new vm.SourceTextModule(await readFile(new URL('../server/api.mjs',import.meta.url),'utf8'),{context});
  await source.link(async spec=>{
    const exports=modules[spec];assert.ok(exports,'Unexpected module: '+spec);
    return new vm.SyntheticModule(Object.keys(exports),function(){for(const [k,v] of Object.entries(exports))this.setExport(k,v);},{context});
  });
  await source.evaluate();
  async function call(method,url,body) {
    const result={};const request={method,url,headers:{'content-type':'application/json'},resume(){},async *iterator(){if(body!==undefined)yield Buffer.from(JSON.stringify(body));}};
    const response={writeHead(code,headers){result.status=code;result.headers=headers;},setHeader(){},end(value){result.body=JSON.parse(value);}};
    await handler(request,response);return result;
  }
  return {...f,call};
}

test('HTTP legacy PATCH blocked with 409 and no writes',async()=>{
  const f=await httpFixture(),before=f.snapshot();const r=await f.call('PATCH','/api/projects',[{project:a,version:'7'}]);
  assert.equal(r.status,409);assert.match(r.body.error,/atualize/i);assert.deepEqual(f.snapshot(),before);
});
test('HTTP closes through new route and returns complete committed rows',async()=>{
  const f=await httpFixture();const r=await f.call('POST','/api/weeks/close',request(undefined,'2025-12-29'));
  assert.equal(r.status,200);assert.equal(r.body.weekEnd,'2026-01-02');assert.equal(r.body.rows.length,2);assert.equal(f.snapshot().history.length,2);assert.deepEqual(r.body.rows.map(x=>x.project),['a','b'].map(id=>f.row(id).project));
});
test('HTTP invalid close period and stale version do not change stored rows',async()=>{
  const f=await httpFixture(),before=f.snapshot();
  assert.equal((await f.call('POST','/api/weeks/close',request(undefined,'2025-12-30'))).status,400);
  assert.equal((await f.call('POST','/api/weeks/close',request([{id:'a',version:'5'},{id:'b',version:'7'}],'2025-12-29'))).status,409);
  assert.deepEqual(f.snapshot(),before);
});
test('HTTP history route preserves legacy and distinguishes missing project and invalid cursor',async()=>{
  const f=await httpFixture();const r=await f.call('GET','/api/projects/history?id=a');assert.equal(r.status,200);assert.deepEqual(r.body,{entries:[],legacyPreviousWeekInteractions:'3/5',nextBefore:null});
  assert.equal((await f.call('GET','/api/projects/history?id=missing')).status,404);
  assert.equal((await f.call('GET','/api/projects/history')).status,400);
  assert.equal((await f.call('GET','/api/projects/history?id=a&before=')).status,400);
});
test('HTTP list of projects remains unchanged and does not embed history',async()=>{
  const f=await httpFixture();const r=await f.call('GET','/api/projects');assert.equal(r.status,200);assert.deepEqual(r.body,[a,b,z].map(project=>({project,version:'7'})));
});
test('HTTP SQL failure maps to 503 without partial reset',async()=>{
  const f=await httpFixture(),before=f.snapshot();f.fail('b');const r=await f.call('POST','/api/weeks/close',request(undefined,'2025-12-29'));assert.equal(r.status,503);assert.deepEqual(f.snapshot(),before);
});
