import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = { id: 'p1', name: 'Projeto teste', priority: 'Alta', type: 'Normal', sector: 'Interno', responsibleName: 'Ana Teste', responsibleRole: 'Analista', responsibleInitials: 'AT', start: '01/12/2026', end: '31/12/2026', percent: 40, status: 'Em Andamento', stage: 'Planejamento', impediments: '', sharepointLink: '', previousWeekInteractions: '2/5', weekdayLogs: ['SEG','TER','QUA','QUI','SEX'].map(day=>({day, done:false, confirmed:false})), isArchived:false };
const clone = value => structuredClone(value);
const response = (status, body) => ({ ok:status>=200 && status<300, status, json:async()=>clone(body) });
const badJson = {ok:true, status:200, json:async()=>{throw new SyntaxError('Unexpected token <');}};
const unconfirmed = /não foi possível confirmar a gravação/i;
const readError = /não foi possível carregar os projetos/i;

async function loadModules(globals, entry) {
  const context = vm.createContext(globals);
  context.window = context;
  const modules = new Map();
  function module(file) {
    file = path.resolve(root, file);
    if (!modules.has(file)) modules.set(file, new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file}));
    return modules.get(file);
  }
  const main = module(entry);
  await main.link((specifier, ref)=>module(path.resolve(path.dirname(ref.identifier),specifier)));
  await main.evaluate();
  return {context, modules};
}

async function client(reply) {
  const calls=[];
  const {modules}=await loadModules({fetch:async(url, options)=>{
    calls.push({url,method:options.method,body:options.body});
    return reply();
  }},'src/state.js');
  const db=modules.get(path.join(root,'src/db.js')).namespace.db;
  const State=modules.get(path.join(root,'src/state.js')).namespace.State;
  State.replace([{project:clone(project),version:'7'}]);
  return {db,State,calls};
}
const methods = {
  POST: db=>db.createProject({...project,id:'p2'}),
  PUT: db=>db.updateProject({...project,percent:50},'7'),
  PATCH: db=>db.updateWeek([{project,version:'7'},{project:{...project,id:'p2'},version:'8'}]),
  DELETE: db=>db.deleteProject('p1','7'),
};
for (const [method, action] of Object.entries(methods)) {
  test(`${method}: transport failure rejects without retry`, async()=>{
    const {db,calls}=await client(()=>{throw new TypeError('Failed to fetch');});
    await assert.rejects(()=>action(db),unconfirmed);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'/api/projects');
    assert.equal(calls[0].method,method);
  });
  test(`${method}: 409 preserves conflict and status`,async()=>{
    const {db,calls}=await client(()=>response(409,{error:'O projeto mudou em outra sessão. Atualize a página.'}));
    await assert.rejects(()=>action(db),e=>e.status===409 && /outra sessão/.test(e.message));
    assert.equal(calls.length,1);
  });
  test(`${method}: 503 does not confirm or retry`,async()=>{
    const {db,calls}=await client(()=>response(503,{error:'Banco temporariamente indisponível.'}));
    await assert.rejects(()=>action(db),e=>e.status===503 && unconfirmed.test(e.message));
    assert.equal(calls.length,1);
  });
  test(`${method}: 2xx with invalid JSON cannot confirm`,async()=>{
    const {db,calls}=await client(()=>badJson);
    await assert.rejects(()=>action(db),unconfirmed);
    assert.equal(calls.length,1);
  });
}
for (const [method, body] of [['POST',{}],['PUT',{version:'invalid'}],['PATCH',[{id:'p1',version:'8'}]],['PATCH',[{id:'p1',version:'8'},{id:'p1',version:'9'}]],['PATCH',[{id:'p1',version:'8'},{id:'unknown',version:'9'}]],['DELETE',{deleted:false}]]) {
  test(`${method}: invalid acknowledgment ${JSON.stringify(body)}`, async()=>{
    const {db,calls}=await client(()=>response(200,body));
    await assert.rejects(()=>methods[method](db),unconfirmed);
    assert.equal(calls.length,1);
  });
}
test('PUT: malformed acknowledgment preserves last confirmed project/version',async()=>{
  const {State}=await client(()=>response(200,{}));
  await assert.rejects(()=>State.saveProject({...project,percent:50}),unconfirmed);
  assert.equal(State.findById('p1').percent,40);
  assert.equal(State.versions.get('p1'),'7');
});
test('POST: malformed acknowledgment does not create local project',async()=>{
  const {State}=await client(()=>response(201,{}));
  await assert.rejects(()=>State.saveProject({...project,id:'p2'}),unconfirmed);
  assert.equal(State.findById('p2'),undefined);
});
for (const [name,reply] of [['offline',()=>{throw new TypeError('Failed to fetch');}],['503',()=>response(503,{error:'Unavailable'})],['invalid JSON',()=>badJson],['non-array',()=>response(200,{projects:[]})],['invalid row',()=>response(200,[{project:{id:'p1'},version:'8'}])],['duplicate IDs',()=>response(200,[{project,version:'7'},{project,version:'8'}])]]) {
  test(`GET: ${name} is not an empty database`,async()=>{
    const {db}=await client(reply);
    await assert.rejects(()=>db.loadProjects(),readError);
  });
}
test('GET: valid empty array is a confirmed empty database',async()=>{
  const {db}=await client(()=>response(200,[]));
  assert.deepEqual(await db.loadProjects(),[]);
});
test('PATCH: complete version list may arrive in a different order',async()=>{
  const versions=[{id:'p2',version:'10'},{id:'p1',version:'9'}];
  const {db}=await client(()=>response(200,versions));
  assert.deepEqual(await methods.PATCH(db),versions);
});

// Keep the app, its state and rendering code real; simulate only browser/HTTP boundaries.
async function browser(initialReply) {
  const nodes = new Map(), timers = new Map(), calls = [];
  let timerId=0, nextId=0, nextResponse, revision=7, confirmed=true;
  const rows=new Map([['p1',{project:clone(project),version:'7'}]]);
  function node(id='') {
    const listeners={}, attrs={}, classes=new Set();
    return {id,textContent:'',innerHTML:'',value:'',style:{},dataset:{},children:[],hidden:false,attrs,
      classList:{add(...v){v.forEach(x=>classes.add(x));},remove(...v){v.forEach(x=>classes.delete(x));},contains(v){return classes.has(v);},toggle(v,on){if(on??!classes.has(v))classes.add(v);else classes.delete(v);}},
      setAttribute(k,v){attrs[k]=String(v);},getAttribute(k){return attrs[k]??null;},querySelectorAll(){return [];},
      addEventListener(type,fn){listeners[type]=fn;},async fire(type,event={}){return listeners[type]?.({preventDefault(){},stopPropagation(){},...event});},appendChild(child){this.children.push(child);},reset(){}};
  }
  for (const [,id] of fs.readFileSync(path.join(root,'index.html'),'utf8').matchAll(/\bid="([^"]+)"/g)) nodes.set(id,node(id));
  const document={hidden:false,createElement:()=>node(),getElementById:id=>nodes.get(id)??null,querySelectorAll:()=>[],addEventListener(){},body:{appendChild(n){nodes.set(n.id,n);}}};
  nextResponse=initialReply;
  const {context,modules}=await loadModules({document,console,structuredClone,confirm:()=>confirmed,crypto:{randomUUID:()=>`test-${++nextId}`},setTimeout(fn,delay){timers.set(++timerId,{fn,delay});return timerId;},clearTimeout(id){timers.delete(id);},setInterval(){},lucide:{createIcons(){}},Chart:class{destroy(){}},fetch:async(url,opts)=>{
    assert.equal(url,'/api/projects');const method=opts.method;calls.push(method);
    if(nextResponse){const f=nextResponse;nextResponse=undefined;return f();}
    const body=opts.body?JSON.parse(opts.body):undefined;
    if(method==='GET')return response(200,Array.from(rows.values()));
    if(method==='POST'){rows.set(body.id,{project:body,version:String(++revision)});return response(201,{version:String(revision)});}
    if(method==='PUT'){assert.equal(rows.get(body.project.id)?.version,body.version);rows.set(body.project.id,{project:body.project,version:String(++revision)});return response(200,{version:String(revision)});}
    if(method==='PATCH'){const versions=body.map(({project})=>{const version=String(++revision);rows.set(project.id,{project,version});return {id:project.id,version};});return response(200,versions);}
    if(method==='DELETE'){rows.delete(body.id);return response(200,{deleted:true});}
    throw Error(method);
  }},'src/main.js');
  const app=context.App;
  const state=modules.get(path.join(root,'src/state.js')).namespace.State;
  await app.init();
  return {app,state,rows,nodes,timers,calls,setConfirm(value){confirmed=value;},failWith(f){nextResponse=f;},expire(id){const t=timers.get(id);if(t){timers.delete(id);t.fn();}},toast:()=>nodes.get('app-toast'),banner:()=>nodes.get('app-load-status')};
}
const offline=()=>{throw new TypeError('Failed to fetch');};

test('A previous success timer cannot hide a newer write error',async()=>{
  const b=await browser();
  await b.app.updateField('p1','priority','Baixa');
  // A quick-add success exists in the original app as well.
  b.nodes.get('input-quick-add-active').value='Novo projeto';
  await b.nodes.get('btn-quick-add-active').fire('click');
  const oldTimers=[...b.timers.keys()];assert.ok(oldTimers.length>0);
  b.failWith(offline);await b.app.toggleCheck('p1',0);
  assert.match(b.toast().textContent,unconfirmed);
  for(const id of oldTimers)b.expire(id);
  assert.equal(b.toast().style.opacity,'1');
  assert.equal(b.toast().dataset.kind,'error');
  assert.equal(b.toast().getAttribute('role'),'alert');
});

test('Failed interaction preserves state/KPI; successful retry gives success',async()=>{
  const b=await browser();
  b.failWith(offline);await b.app.toggleCheck('p1',0);
  assert.equal(b.state.findById('p1').weekdayLogs[0].done,false);
  assert.equal(b.nodes.get('kpi-interactions').textContent,0);
  assert.equal(b.toast().dataset.kind,'error');
  await b.app.toggleCheck('p1',0);
  assert.equal(b.state.findById('p1').weekdayLogs[0].done,true);
  assert.equal(b.nodes.get('kpi-interactions').textContent,1);
  assert.equal(b.toast().dataset.kind,'success');
  assert.equal(b.toast().getAttribute('role'),'status');
});

test('A write in progress is not shown as successful; a second write warns',async()=>{
  const b=await browser();
  let resolve;
  b.failWith(()=>new Promise(r=>{resolve=r;}));
  const pending=b.app.updateField('p1','priority','Baixa');
  assert.equal(b.toast()?.dataset.kind,'info');
  await b.app.updateField('p1','priority','Média');
  assert.equal(b.toast().dataset.kind,'warning');
  assert.equal(b.calls.filter(m=>m==='PUT').length,1);
  resolve(response(200,{version:'8'}));await pending;
  assert.equal(b.state.findById('p1').priority,'Baixa');
  assert.equal(b.toast().dataset.kind,'success');
});

test('409 is distinguished from success and preserves confirmed state',async()=>{
  const b=await browser();
  b.failWith(()=>response(409,{error:'O projeto mudou em outra sessão. Atualize a página.'}));
  await b.app.updateField('p1','priority','Baixa');
  assert.equal(b.state.findById('p1').priority,'Alta');
  assert.match(b.toast().textContent,/outra sessão/);
  assert.equal(b.toast().dataset.kind,'warning');
});

test('Initial GET failure is visible, then real empty GET removes the warning',async()=>{
  const b=await browser(offline);
  assert.ok(b.banner());assert.equal(b.banner().hidden,false);
  assert.match(b.banner().textContent,/não foi possível carregar/i);
  b.failWith(()=>response(200,[]));await b.app._refresh();
  assert.equal(b.banner().hidden,true);
  assert.equal(b.state.activeProjects.length,0);
});

test('Refresh failure preserves confirmed data and visibly marks them as stale',async()=>{
  const b=await browser();b.failWith(offline);await b.app._refresh();
  assert.equal(b.state.findById('p1').name,'Projeto teste');
  assert.equal(b.nodes.get('kpi-active-projects').textContent,1);
  assert.equal(b.banner().hidden,false);assert.match(b.banner().textContent,/últim[oa]/i);
  await b.app._refresh();assert.equal(b.banner().hidden,true);
});

test('Failed quick-add preserves draft and does not create local record',async()=>{
  const b=await browser();const input=b.nodes.get('input-quick-add-active');
  input.value='Projeto ainda não confirmado';b.failWith(offline);
  await b.nodes.get('btn-quick-add-active').fire('click');
  assert.equal(input.value,'Projeto ainda não confirmado');
  assert.equal(b.state.activeProjects.length,1);assert.equal(b.toast().dataset.kind,'error');
});

test('Failed full-form submit preserves typed fields and open form',async()=>{
  const b=await browser();await b.nodes.get('btn-open-modal-active').fire('click');
  for(const [id,value] of Object.entries({'form-project-name':'Rascunho','form-start-date':'01/12/2026','form-end-date':'31/12/2026','form-responsible-name':'Pessoa','form-responsible-role':'Analista'}))b.nodes.get(id).value=value;
  b.failWith(offline);await b.nodes.get('form-new-project').fire('submit');
  assert.equal(b.nodes.get('new-project-modal').classList.contains('open'),true);
  assert.equal(b.nodes.get('form-project-name').value,'Rascunho');
  assert.equal(b.state.activeProjects.length,1);assert.equal(b.toast().dataset.kind,'error');
});

test('Failed drawer save preserves draft and does not close drawer',async()=>{
  const b=await browser();b.app.openDrawer('p1');
  b.nodes.get('drawer-current-stage').value='Etapa ainda não confirmada';b.failWith(offline);await b.app._closeDrawer();
  assert.equal(b.app._drawerProjectId,'p1');assert.equal(b.nodes.get('drawer-current-stage').value,'Etapa ainda não confirmada');
  assert.equal(b.state.findById('p1').stage,'Planejamento');assert.equal(b.toast().dataset.kind,'error');
});

test('Malformed DELETE and partial PATCH do not remove or reset confirmed data',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);
  b.failWith(()=>response(200,[]));await b.app.resetWeek();
  assert.equal(b.state.findById('p1').weekdayLogs[0].done,true);
  assert.equal(b.toast().dataset.kind,'error');
  b.failWith(()=>response(200,{deleted:false}));await b.app.deleteProject('p1',false);
  assert.equal(b.state.activeProjects.length,1);assert.equal(b.toast().dataset.kind,'error');
});

test('A malformed GET row cannot replace confirmed data before rendering',async()=>{
  const b=await browser();
  b.failWith(()=>response(200,[{project:{...project,weekdayLogs:[null]},version:'8'}]));
  await b.app._refresh();
  assert.equal(b.state.versions.get('p1'),'7');
  assert.equal(b.state.findById('p1').weekdayLogs[0].day,'SEG');
  assert.equal(b.banner().hidden,false);
});

test('Lost acknowledgment after server commit is reported as unconfirmed, not failed or retried',async()=>{
  const b=await browser();
  b.failWith(()=>{
    const committed=clone(project);committed.weekdayLogs[0].done=true;
    b.rows.set('p1',{project:committed,version:'8'});
    throw new TypeError('Connection lost after commit');
  });
  await b.app.toggleCheck('p1',0);
  assert.match(b.toast().textContent,unconfirmed);
  assert.equal(b.state.findById('p1').weekdayLogs[0].done,false);
  assert.equal(b.calls.filter(m=>m==='PUT').length,1);
  await b.app._refresh();
  assert.equal(b.state.findById('p1').weekdayLogs[0].done,true);
  assert.equal(b.state.versions.get('p1'),'8');
});

// M09: use the existing real-application harness to verify form and drawer behavior.
async function fillNewProject(b, start, end) {
  await b.nodes.get('btn-open-modal-active').fire('click');
  for(const [id,value] of Object.entries({'form-project-name':'Teste de datas','form-start-date':start,'form-end-date':end,'form-responsible-name':'Pessoa','form-responsible-role':'Analista'})) b.nodes.get(id).value=value;
}
for(const [name,start,end] of [['inverted','20/12/2026','10/12/2026'],['impossible','31/02/2026','N/A'],['text','f','g'],['incomplete','11/12','N/A']])test(`M09 form rejects ${name} without a write or losing the draft`,async()=>{
  const b=await browser();await fillNewProject(b,start,end);await b.nodes.get('form-new-project').fire('submit');
  assert.equal(b.calls.includes('POST'),false);assert.equal(b.state.activeProjects.length,1);
  assert.equal(b.nodes.get('new-project-modal').classList.contains('open'),true);
  assert.equal(b.nodes.get('form-start-date').value,start);assert.equal(b.nodes.get('form-end-date').value,end);
  assert.match(b.toast().textContent,/data.*(início|término)/i);assert.equal(b.toast().dataset.kind,'error');
});
for(const [name,start,end] of [['same day','11/12/2026','11/12/2026'],['N/A','11/12/2026','N/A'],['empty end','11/12/2026',''],['mixed formats','2026-12-31','01/01/2027']])test(`M09 form accepts ${name}`,async()=>{
  const b=await browser();await fillNewProject(b,start,end);await b.nodes.get('form-new-project').fire('submit');
  assert.equal(b.calls.filter(x=>x==='POST').length,1);const p=b.state.activeProjects.find(p=>p.name==='Teste de datas');assert.ok(p);assert.equal(p.start,start);assert.equal(p.end,end);
  assert.equal(b.nodes.get('new-project-modal').classList.contains('open'),false);assert.equal(b.toast().dataset.kind,'success');
});
test('M09 drawer rejects inverted edit and preserves both values',async()=>{
  const b=await browser();b.app.openDrawer('p1');b.nodes.get('drawer-start-date').value='20/12/2026';b.nodes.get('drawer-end-date').value='10/12/2026';await b.app._closeDrawer();
  assert.equal(b.calls.includes('PUT'),false);assert.equal(b.app._drawerProjectId,'p1');assert.equal(b.state.findById('p1').end,'31/12/2026');assert.equal(b.nodes.get('drawer-end-date').value,'10/12/2026');assert.match(b.toast().textContent,/anterior/);
});
async function legacyBrowser(dates) {
  const legacy={...project,...dates};const b=await browser(()=>response(200,[{project:legacy,version:'7'}]));b.rows.set('p1',{project:clone(legacy),version:'7'});return b;
}
test('M09 unchanged legacy f/g still allows unrelated drawer save and interaction',async()=>{
  const b=await legacyBrowser({start:'f',end:'g'});b.app.openDrawer('p1');b.nodes.get('drawer-current-stage').value='Execução';await b.app._closeDrawer();await b.app.toggleCheck('p1',0);
  const saved=b.state.findById('p1');assert.equal(saved.stage,'Execução');assert.equal(saved.start,'f');assert.equal(saved.end,'g');assert.equal(saved.weekdayLogs[0].done,true);assert.equal(b.app._drawerProjectId,null);
});
test('M09 invalid legacy pair can be corrected',async()=>{
  const b=await legacyBrowser({start:'f',end:'g'});b.app.openDrawer('p1');b.nodes.get('drawer-start-date').value='11/12/2026';b.nodes.get('drawer-end-date').value='N/A';await b.app._closeDrawer();
  assert.equal(b.state.findById('p1').start,'11/12/2026');assert.equal(b.state.findById('p1').end,'N/A');assert.equal(b.app._drawerProjectId,null);
});
test('M09 drawer preserves legacy null start and missing end during unrelated save',async()=>{
  const b=await legacyBrowser({start:null,end:undefined});b.app.openDrawer('p1');b.nodes.get('drawer-current-stage').value='Execução';await b.app._closeDrawer();
  const saved=b.state.findById('p1');assert.equal(saved.start,null);assert.equal(saved.end,undefined);assert.equal(saved.stage,'Execução');assert.equal(b.app._drawerProjectId,null);
});
test('M09 quick-add still creates a complete start and undefined end marker',async()=>{
  const b=await browser();b.nodes.get('input-quick-add-active').value='Rápido';await b.nodes.get('btn-quick-add-active').fire('click');
  const saved=b.state.activeProjects.find(p=>p.name==='Rápido');assert.ok(saved);assert.match(saved.start,/^\d{1,2}\/\d{1,2}\/\d{4}$/);assert.equal(saved.end,'--');
});
test('M09 ISO date drives overdue alerts consistently',async()=>{
  const b=await legacyBrowser({start:'2000-01-01',end:'2000-02-01'});assert.equal(b.nodes.get('alert-overdue-count').textContent,1);
});
test('M09 impossible legacy date does not roll into a different month in alerts',async()=>{
  const b=await legacyBrowser({start:'01/01/2000',end:'31/02/2000'});assert.equal(b.nodes.get('alert-overdue-count').textContent,0);
});


// M01: real row events and confirmed state; only DOM/HTTP are simulated.
function archiveRow(b, archived=false) {
  const table=b.nodes.get(archived?'archived-internos-body':'active-internos-body');
  const row=table.children.at(-1);
  assert.ok(row, 'Project row exists');
  const label=archived?'Restaurar projeto':'Arquivar projeto';
  assert.match(row.innerHTML,new RegExp(`<button[^>]*data-archive-toggle[^>]*title="${label}"`));
  return row;
}
function clickArchiveRow(row) {
  return row.fire('click',{target:{closest:selector=>selector==='[data-archive-toggle]'?{}:null}});
}
async function moveProject(b, archived) {
  await clickArchiveRow(archiveRow(b,!archived));
}
test('M01 row action archives last active and restores same record after reload',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);await b.app.toggleConfirm('p1',0);
  const before=clone(b.state.findById('p1'));const version=b.state.versions.get('p1');
  await moveProject(b,true);
  assert.deepEqual(clone(b.rows.get('p1').project),{...before,isArchived:true});
  assert.equal(b.rows.size,1);assert.notEqual(b.state.versions.get('p1'),version);
  assert.equal(b.nodes.get('kpi-active-projects').textContent,0);assert.equal(b.nodes.get('kpi-archived-projects').textContent,1);
  assert.equal(b.nodes.get('kpi-interactions').textContent,0);assert.equal(b.app._drawerProjectId,null);assert.match(b.toast().textContent,/arquivado/i);
  // Force a fresh state from persisted HTTP rows, not the original local arrays.
  b.state.replace([]);await b.app._refresh();assert.equal(b.state.archivedProjects.length,1);
  await moveProject(b,false);
  assert.deepEqual(clone(b.rows.get('p1').project),before);assert.equal(b.rows.size,1);
  assert.equal(b.nodes.get('kpi-active-projects').textContent,1);assert.equal(b.nodes.get('kpi-archived-projects').textContent,0);
  assert.equal(b.nodes.get('kpi-interactions').textContent,1);assert.equal(b.nodes.get('kpi-replies').textContent,1);
  assert.match(b.toast().textContent,/restaurado/i);assert.equal(b.calls.includes('DELETE'),false);assert.equal(b.calls.includes('POST'),false);
});
test('M01 cancellation leaves the confirmed project and version intact',async()=>{
  const b=await browser();b.setConfirm(false);await moveProject(b,true);
  assert.equal(b.calls.includes('PUT'),false);assert.equal(b.state.findById('p1').isArchived,false);assert.equal(b.state.versions.get('p1'),'7');assert.equal(b.app._drawerProjectId,null);
});
for(const [name,reply,kind] of [['offline',offline,'error'],['conflict',()=>response(409,{error:'O projeto mudou em outra sessão.'}),'warning'],['503',()=>response(503,{}),'error'],['invalid ack',()=>response(200,{}),'error']]){
  test(`M01 ${name} cannot move confirmed active or archived project`,async()=>{
    const b=await browser();b.failWith(reply);await moveProject(b,true);
    assert.equal(b.state.findById('p1').isArchived,false);assert.equal(b.state.versions.get('p1'),'7');assert.equal(b.toast().dataset.kind,kind);
    await moveProject(b,true);const version=b.state.versions.get('p1');b.failWith(reply);await moveProject(b,false);
    assert.equal(b.state.findById('p1').isArchived,true);assert.equal(b.state.versions.get('p1'),version);assert.equal(b.toast().dataset.kind,kind);
    assert.equal(b.nodes.get('kpi-archived-projects').textContent,1);assert.equal(b.rows.size,1);
  });
}
test('M01 pending acknowledgment does not move the project; repeated click cannot duplicate write',async()=>{
  const b=await browser();let resolve;const row=archiveRow(b);b.failWith(()=>new Promise(r=>{resolve=r;}));
  const pending=clickArchiveRow(row);assert.equal(b.state.activeProjects.length,1);assert.equal(b.toast().dataset.kind,'info');
  await clickArchiveRow(row);assert.equal(b.calls.filter(x=>x==='PUT').length,1);assert.equal(b.toast().dataset.kind,'warning');
  resolve(response(200,{version:'8'}));await pending;assert.equal(b.state.archivedProjects.length,1);
  await clickArchiveRow(row);assert.equal(b.calls.filter(x=>x==='PUT').length,1);assert.equal(b.state.archivedProjects.length,1);
});
test('M01 preserves invalid legacy dates and metadata, excludes archived project from reset',async()=>{
  const b=await legacyBrowser({start:'f',end:'g',customField:{value:'preservar'}});
  await b.app.toggleCheck('p1',2);const original=clone(b.state.findById('p1'));await moveProject(b,true);await b.app.resetWeek();
  assert.equal(b.calls.includes('PATCH'),false);assert.deepEqual(clone(b.rows.get('p1').project),{...original,isArchived:true});
  await moveProject(b,false);assert.deepEqual(clone(b.rows.get('p1').project),original);
});
test('M01 row action cannot discard an open drawer draft',async()=>{
  const b=await browser();b.app.openDrawer('p1');b.nodes.get('drawer-current-stage').value='Rascunho';
  await moveProject(b,true);assert.equal(b.calls.includes('PUT'),false);assert.equal(b.app._drawerProjectId,'p1');assert.equal(b.nodes.get('drawer-current-stage').value,'Rascunho');assert.equal(b.toast().dataset.kind,'warning');
});
test('M01 row click outside action still opens details and deletion remains separate',async()=>{
  const b=await browser();const row=archiveRow(b);await row.fire('click',{target:{closest:()=>null}});assert.equal(b.app._drawerProjectId,'p1');await b.app._closeDrawer();
  await moveProject(b,true);await b.app.deleteProject('p1',true);assert.equal(b.rows.size,0);assert.equal(b.state.archivedProjects.length,0);assert.equal(b.calls.filter(x=>x==='DELETE').length,1);
});
