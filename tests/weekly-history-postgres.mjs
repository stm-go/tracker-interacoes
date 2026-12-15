// Runs ONLY inside the disposable, network-isolated M04 test database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

assert.equal(process.env.TRACKER_M04_DISPOSABLE_TEST,'1','Disposable database required');
const dbName='tracker_m04_test';
const config={host:'/socket',database:dbName,port:5432,connectionTimeoutMillis:3000};
const admin=new Pool({...config,user:'postgres'});
let child;
const weekdays=['SEG','TER','QUA','QUI','SEX'];
const make=(id,extra={})=>({id,name:'M04 fixture '+id,isArchived:false,start:'01/01/2026',end:'N/A',percent:23,status:'Em Andamento',priority:'Alta',type:'Normal',sector:'Interno',responsibleName:'Teste',responsibleRole:'Analista',responsibleInitials:'T',stage:'Teste',impediments:'',sharepointLink:'',previousWeekInteractions:'3/5',weekdayLogs:weekdays.map((day,i)=>({day,done:i<2,confirmed:i===0})),...extra});
const original=[make('a',{start:'f',end:'g'}),make('b'),make('z',{isArchived:true})];
const base='http://127.0.0.1:3000';
async function call(method,path,body,status){
  const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const data=await response.json();assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(data)}`);return data;
}
const list=()=>call('GET','/api/projects',undefined,200);
const active=rows=>rows.filter(r=>!r.project.isArchived).map(({project,version})=>({id:project.id,version}));
const close=(weekStart,projects,status=200)=>call('POST','/api/weeks/close',{weekStart,projects},status);
const hist=id=>call('GET','/api/projects/history?id='+encodeURIComponent(id),undefined,200);
const counts=async()=>{const {rows}=await admin.query('SELECT (SELECT count(*)::int FROM public.weekly_closures) AS weeks, (SELECT count(*)::int FROM public.project_week_history) AS snapshots');return rows[0];};
const reset=p=>({...p,previousWeekInteractions:`${p.weekdayLogs.filter(d=>d.done).length}/5`,weekdayLogs:p.weekdayLogs.map(d=>({...d,done:false,confirmed:false}))});
const ok=msg=>console.log('OK: '+msg);
try {
  const {rows}=await admin.query("SELECT current_database() AS db, (SELECT count(*)::int FROM public.projects) AS projects, (SELECT count(*)::int FROM public.weekly_closures) AS weeks, (SELECT count(*)::int FROM public.project_week_history) AS snapshots");
  assert.deepEqual(rows[0],{db:dbName,projects:0,weeks:0,snapshots:0});
  for(const p of original)await admin.query('INSERT INTO public.projects(id,metadata) VALUES ($1,$2)',[p.id,p]);
  child=spawn(process.execPath,[fileURLToPath(new URL('../server/api.mjs',import.meta.url))],{env:{...process.env,PGHOST:'/socket',PGPORT:'5432',PGDATABASE:dbName,PGUSER:'tracker_app',TRACKER_DB_PASSWORD:'disposable-only',TRACKER_DB_PASSWORD_FILE:'',TRACKER_BIND:'127.0.0.1',PORT:'3000'},stdio:['ignore','inherit','inherit']});
  let ready=false;
  for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error('API exited during startup');try{const r=await fetch(base+'/healthz',{signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break;}}catch{}await delay(100);}
  assert.ok(ready,'API not ready');
  const baseline=await list();assert.equal(baseline.length,3);assert.deepEqual(await hist('a'),{entries:[],legacyPreviousWeekInteractions:'3/5',nextBefore:null});
  await call('PATCH','/api/projects',[{project:reset(original[0]),version:baseline[0].version}],409);
  await close('2025-12-30',active(baseline),400);await close('9999-12-27',active(baseline),400);
  await close('2025-12-29',active(baseline).slice(0,1),409);await close('2025-12-29',active(baseline).map((r,i)=>i===0?{...r,version:'0'}:r),409);
  assert.deepEqual(await list(),baseline);assert.deepEqual(await counts(),{weeks:0,snapshots:0});ok('legacy PATCH, invalid periods and stale active set/version blocked');
  // The trigger fails only the second fixture UPDATE, after the first snapshot/reset.
  await admin.query(`CREATE FUNCTION public.m04_fixture_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='b' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER m04_fixture_failure BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.m04_fixture_failure()`);
  await close('2025-12-29',active(baseline),503);assert.deepEqual(await list(),baseline);assert.deepEqual(await counts(),{weeks:0,snapshots:0});
  await admin.query('DROP TRIGGER m04_fixture_failure ON public.projects; DROP FUNCTION public.m04_fixture_failure()');ok('forced second update error rolls back all real PostgreSQL writes');
  // Two simultaneous closures: exactly one succeeds, the other conflicts.
  const results=await Promise.all([fetch(base+'/api/weeks/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({weekStart:'2025-12-29',projects:active(baseline)}),signal:AbortSignal.timeout(15000)}),fetch(base+'/api/weeks/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({weekStart:'2025-12-29',projects:active(baseline)}),signal:AbortSignal.timeout(15000)})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);const confirmed=await results.find(r=>r.status===200).json();await results.find(r=>r.status===409).json();assert.equal(confirmed.weekEnd,'2026-01-02');
  let current=await list();for(const p of original.filter(p=>!p.isArchived)){const r=current.find(r=>r.project.id===p.id);assert.deepEqual(r.project,reset(p));assert.deepEqual(confirmed.rows.find(x=>x.project.id===p.id),r);}
  assert.deepEqual(current.find(r=>r.project.id==='z'),baseline.find(r=>r.project.id==='z'));assert.deepEqual(await counts(),{weeks:1,snapshots:2});
  let h=await hist('a');assert.equal(h.legacyPreviousWeekInteractions,'3/5');assert.deepEqual(h.entries[0].weekdayLogs,original[0].weekdayLogs);assert.equal(h.entries[0].interactions,2);assert.equal(h.entries[0].responses,1);ok('concurrent closure, original snapshot, legacy count, archived project and reset verified');
  // New active set and duplicate period protection.
  const newProject=make('c',{previousWeekInteractions:'0/5'});await call('POST','/api/projects',newProject,201);
  await close('2026-01-05',active(current),409);current=await list();await close('2025-12-29',active(current),409);await close('2025-12-22',active(current),409);
  const first=current.find(r=>r.project.id==='a');const p={...first.project,weekdayLogs:weekdays.map((day,i)=>({day,done:i===4,confirmed:i===4}))};await call('PUT','/api/projects',{project:p,version:first.version},200);
  current=await list();await close('2026-01-05',active(current));h=await hist('a');assert.equal(h.entries.length,2);assert.equal(h.entries[0].interactions,1);assert.equal(h.entries[0].responses,1);assert.deepEqual(h.entries[1].weekdayLogs,original[0].weekdayLogs);assert.equal(h.legacyPreviousWeekInteractions,'3/5');assert.deepEqual(await counts(),{weeks:2,snapshots:5});ok('second period, new project and duplicate/out-of-order protection');
  current=await list();let a=current.find(r=>r.project.id==='a');await call('PUT','/api/projects',{project:{...a.project,isArchived:true},version:a.version},200);assert.deepEqual(await hist('a'),h);
  a=(await list()).find(r=>r.project.id==='a');await call('PUT','/api/projects',{project:{...a.project,isArchived:false},version:a.version},200);assert.deepEqual(await hist('a'),h);ok('archiving and restoration preserve both snapshots');
  // Seed historical pages only in this disposable DB. No real dates are backfilled.
  await admin.query(`INSERT INTO public.weekly_closures(week_start) SELECT d::date FROM generate_series('2024-01-01'::date,'2025-01-06'::date,'7 days'::interval) d`);
  await admin.query(`INSERT INTO public.project_week_history(project_id,week_start,weekday_logs,interactions,responses,legacy_previous_count) SELECT 'a',week_start,$1::jsonb,2,1,CASE WHEN week_start='2024-01-01'::date THEN '1/5' ELSE NULL END FROM public.weekly_closures WHERE week_start <= '2025-01-06'::date`,[JSON.stringify(original[0].weekdayLogs)]);
  const page=await hist('a');assert.equal(page.entries.length,52);assert.ok(page.nextBefore);const tail=await call('GET','/api/projects/history?id=a&before='+page.nextBefore,undefined,200);assert.equal(tail.entries.length,4);assert.equal(tail.nextBefore,null);assert.equal(new Set([...page.entries,...tail.entries].map(e=>e.weekStart)).size,56);assert.equal(page.legacyPreviousWeekInteractions,'1/5');assert.equal(tail.legacyPreviousWeekInteractions,'1/5');ok('real SQL cursor pagination and first undated count');
  // Delete a synthetic project only, verifying its cascade and preserved global closures.
  const c=(await list()).find(r=>r.project.id==='c');const beforeDelete=await counts();await call('DELETE','/api/projects',{id:'c',version:c.version},200);await call('GET','/api/projects/history?id=c',undefined,404);const afterDelete=await counts();assert.equal(afterDelete.weeks,beforeDelete.weeks);assert.equal(afterDelete.snapshots,beforeDelete.snapshots-1);ok('fixture-only deletion cascades history; global closure persists');
  console.log('M04 BACKEND REAL API POSTGRESQL VALIDADO');
  // M02: the same disposable API and PostgreSQL exercise the real write boundary.
  const originalHistory=await hist('a');const originalCounts=await counts();
  let selected=(await list()).find(r=>r.project.id==='a');
  const unrelated=selected.project;
  for(const type of ['Normal','Rápido','Super Rápido'])for(const sector of ['Interno','Externo']){
    const fixture=make('m02-'+type+'-'+sector,{type,sector});
    await call('POST','/api/projects',fixture,201);
    assert.deepEqual((await list()).find(r=>r.project.id===fixture.id).project,fixture);
    const changed={...unrelated,type,sector};
    await call('PUT','/api/projects',{project:changed,version:selected.version},200);
    selected=(await list()).find(r=>r.project.id==='a');assert.deepEqual(selected.project,changed);
    assert.deepEqual(await hist('a'),originalHistory);
  }
  const beforeInvalid=await list();
  for(const field of ['type','sector'])for(const value of ['Outro','',null,undefined]){
    await call('POST','/api/projects',make('m02-invalid',{[field]:value}),400);
    await call('PUT','/api/projects',{project:{...selected.project,[field]:value},version:selected.version},400);
  }
  await call('PUT','/api/projects',{project:{...selected.project,type:'Outro'},version:'0'},409);
  assert.deepEqual(await list(),beforeInvalid);assert.deepEqual(await hist('a'),originalHistory);
  const archived={...selected.project,isArchived:true};
  await call('PUT','/api/projects',{project:archived,version:selected.version},200);
  selected=(await list()).find(r=>r.project.id==='a');
  const reclassified={...archived,type:'Rápido',sector:'Interno'};
  await call('PUT','/api/projects',{project:reclassified,version:selected.version},200);
  assert.deepEqual((await list()).find(r=>r.project.id==='a').project,reclassified);
  assert.deepEqual(await hist('a'),originalHistory);assert.deepEqual(await counts(),originalCounts);
  ok('M02 six exact combinations, HTTP 400/409, archived status and historical snapshots preserved');
  console.log('M02 API REAL POSTGRESQL VALIDADA');
}finally{
  if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(2000)]);}
  await admin.end();
}
