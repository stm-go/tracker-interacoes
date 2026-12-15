import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectsRepository } from '../server/projects.mjs';

const project = { id:'p1',name:'Projeto teste',priority:'Alta',type:'Normal',sector:'Interno',responsibleName:'Ana Teste',responsibleRole:'Analista',responsibleInitials:'AT',start:'01/12/2026',end:'31/12/2026',percent:40,status:'Em Andamento',stage:'Planejamento',impediments:'',sharepointLink:'',previousWeekInteractions:'0/5',weekdayLogs:['SEG','TER','QUA','QUI','SEX'].map(day=>({day,done:false,confirmed:false})),isArchived:false };
const invalid = error => error.status === 400 && /data|início|término/i.test(error.message);
// Exercise actual repository methods; replace only the unavailable PG transport.
// The real SQL, xmin semantics and transaction behavior are also tested on the VM.
function fixture(initial=[]) {
  let rows = new Map(initial.map(p=>[p.id,{project:structuredClone(p),version:'7'}]));
  let revision=7, tx=null;
  const query = async (sql,args=[]) => {
    const normalized=sql.replace(/\s+/g,' ').trim();
    if(normalized==='BEGIN'){assert.equal(tx,null);tx=structuredClone(rows);return {rows:[]};}
    if(normalized==='COMMIT'){assert.ok(tx);tx=null;return {rows:[]};}
    if(normalized==='ROLLBACK'){assert.ok(tx);rows=tx;tx=null;return {rows:[]};}
    const row=rows.get(args[0]);
    if(normalized==='SELECT metadata AS project FROM public.projects WHERE id = $1 AND xmin::text = $2') {
      return {rows:row?.version===args[1]?[{project:structuredClone(row.project)}]:[]};
    }
    if(normalized==='INSERT INTO public.projects (id, metadata) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING xmin::text AS version') {
      if(row)return {rows:[]};
      const version=String(++revision);rows.set(args[0],{project:structuredClone(args[1]),version});return {rows:[{version}]};
    }
    if(normalized==='UPDATE public.projects SET metadata = $2 WHERE id = $1 AND xmin::text = $3 RETURNING xmin::text AS version') {
      if(!row||row.version!==args[2])return {rows:[]};
      const version=String(++revision);rows.set(args[0],{project:structuredClone(args[1]),version});return {rows:[{version}]};
    }
    throw Error('Unexpected SQL: '+normalized);
  };
  const pool={query,async connect(){return {query,release(){assert.equal(tx,null);}};}};
  return {repo:projectsRepository(pool), get:id=>structuredClone(rows.get(id)), size:()=>rows.size};
}

const invalidPeriods=[
  ['inverted',{start:'20/12/2026',end:'10/12/2026'}],
  ['February 31',{end:'31/02/2026'}],
  ['non-leap February 29',{start:'29/02/2025',end:'N/A'}],
  ['century non-leap',{start:'29/02/1900',end:'N/A'}],
  ['month 13',{start:'01/13/2026'}],
  ['day 0',{start:'00/12/2026'}],
  ['year 0',{start:'01/12/0000'}],
  ['arbitrary text',{start:'f',end:'g'}],
  ['missing year',{start:'01/12'}],
  ['ambiguous short end',{end:'02/01'}],
  ['invalid ISO',{end:'2026-02-30'}],
  ['missing start',{start:null}],
  ['non-string date',{end:42}],
  ['N/A start',{start:'N/A'}],
  ['mixed-format inversion',{start:'2027-01-01',end:'31/12/2026'}],
];
for(const [name,change] of invalidPeriods)test(`POST rejects ${name} before insert`,async()=>{
  const f=fixture();await assert.rejects(()=>f.repo.create({...project,...change}),invalid);assert.equal(f.size(),0);
});
const validPeriods=[
  ['same day',{end:'01/12/2026'}],
  ['N/A',{end:'N/A'}],
  ['lowercase N/A',{end:' n/a '}],
  ['quick-add marker',{end:'--'}],
  ['empty end',{end:''}],
  ['null end',{end:null}],
  ['missing end',{end:undefined}],
  ['leap year',{start:'29/02/2024',end:'01/03/2024'}],
  ['leap century',{start:'29/02/2000',end:'01/03/2000'}],
  ['year boundary',{start:'31/12/2026',end:'01/01/2027'}],
  ['ISO and Brazilian mixed',{start:'2026-12-01',end:'31/12/2026'}],
  ['single-digit day/month',{start:'1/2/2026',end:'2/2/2026'}],
];
for(const [name,change] of validPeriods)test(`POST accepts ${name} without rewriting input`,async()=>{
  const f=fixture(),p={...project,...change};assert.equal(await f.repo.create(p),'8');assert.deepEqual(f.get(p.id).project,p);
});
test('PUT rejects inverted edit and leaves confirmed row unchanged',async()=>{
  const f=fixture([project]);await assert.rejects(()=>f.repo.update({project:{...project,end:'30/11/2026'},version:'7'}),invalid);assert.deepEqual(f.get('p1'),{project,version:'7'});
});
for(const dates of [{start:'f',end:'g'},{start:'31/12/2026',end:'01/12/2026'},{start:'01/12',end:'N/A'},{start:null,end:undefined}])test(`PUT preserves unchanged legacy dates ${JSON.stringify(dates)}`,async()=>{
  const p={...project,...dates};const f=fixture([p]);const changed={...p,percent:50};assert.equal(await f.repo.update({project:changed,version:'7'}),'8');assert.deepEqual(f.get('p1').project,changed);
});
test('PUT permits correcting legacy dates',async()=>{
  const f=fixture([{...project,start:'f',end:'g'}]);assert.equal(await f.repo.update({project,version:'7'}),'8');assert.deepEqual(f.get('p1').project,project);
});
test('PUT rejects changed but still invalid legacy dates',async()=>{
  const p={...project,start:'f',end:'g'};const f=fixture([p]);await assert.rejects(()=>f.repo.update({project:{...p,start:'01/12/2026'},version:'7'}),invalid);assert.deepEqual(f.get('p1').project,p);
});
test('PUT stale version returns conflict without overwriting even if period invalid',async()=>{
  const f=fixture([project]);assert.equal(await f.repo.update({project:{...project,end:'f'},version:'6'}),null);assert.deepEqual(f.get('p1'),{project,version:'7'});
});
test('PATCH invalid second period rolls back first valid edit',async()=>{
  const q={...project,id:'p2'};const f=fixture([project,q]);await assert.rejects(()=>f.repo.updateWeek([{project:{...project,percent:50},version:'7'},{project:{...q,end:'31/02/2026'},version:'7'}]),invalid);assert.deepEqual(f.get('p1'),{project,version:'7'});assert.deepEqual(f.get('p2'),{project:q,version:'7'});
});
test('PATCH stale second version rolls back first valid edit',async()=>{
  const q={...project,id:'p2'};const f=fixture([project,q]);assert.equal(await f.repo.updateWeek([{project:{...project,percent:50},version:'7'},{project:q,version:'6'}]),null);assert.deepEqual(f.get('p1'),{project,version:'7'});assert.deepEqual(f.get('p2'),{project:q,version:'7'});
});
test('PATCH supports resetting legacy rows without rewriting dates',async()=>{
  const q={...project,id:'p2',start:'f',end:'g'};const f=fixture([project,q]);const changed={...q,previousWeekInteractions:'2/5'};assert.deepEqual(await f.repo.updateWeek([{project:changed,version:'7'},{project,version:'7'}]),[{id:'p1',version:'8'},{id:'p2',version:'9'}]);assert.deepEqual(f.get('p2').project,changed);
});

// M02: classifications are independent, exact, and validated before SQL writes.
for (const type of ['Normal','Rápido','Super Rápido']) for (const sector of ['Interno','Externo']) test(`M02 repository persists ${type}/${sector} exactly`, async()=>{
  const p={...project,type,sector}; const created=fixture();
  assert.equal(await created.repo.create(p),'8');assert.deepEqual(created.get('p1'),{project:p,version:'8'});
  const updated=fixture([project]);assert.equal(await updated.repo.update({project:p,version:'7'}),'8');assert.deepEqual(updated.get('p1'),{project:p,version:'8'});
});
const invalidClass=error=>error.status===400 && /tipo|classifica/i.test(error.message);
for (const field of ['type','sector']) for (const value of ['',null,undefined,'Outro',42]) test(`M02 rejects new or changed ${field}=${JSON.stringify(value)}`,async()=>{
  const p={...project,[field]:value};if(value===undefined)delete p[field];
  const created=fixture();await assert.rejects(()=>created.repo.create(p),invalidClass);assert.equal(created.size(),0);
  const updated=fixture([project]);await assert.rejects(()=>updated.repo.update({project:p,version:'7'}),invalidClass);assert.deepEqual(updated.get('p1'),{project,version:'7'});
});
for (const old of [{type:'Legado',sector:null},{type:undefined,sector:undefined}]) test(`M02 unchanged legacy classification can be preserved and corrected: ${JSON.stringify(old)}`,async()=>{
  const legacy={...project,...old};const f=fixture([legacy]);const edited={...legacy,stage:'Execução',isArchived:true};
  assert.equal(await f.repo.update({project:edited,version:'7'}),'8');assert.deepEqual(f.get('p1').project,edited);
  const fixed={...edited,type:'Super Rápido',sector:'Externo'};assert.equal(await f.repo.update({project:fixed,version:'8'}),'9');assert.deepEqual(f.get('p1').project,fixed);
});
test('M02 stale version wins over invalid classification and preserves stored project',async()=>{
  const f=fixture([project]);assert.equal(await f.repo.update({project:{...project,sector:'Outro'},version:'6'}),null);assert.deepEqual(f.get('p1'),{project,version:'7'});
});
