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
async function browser(initialReply, now) {
  const nodes = new Map(), timers = new Map(), calls = [];
  let timerId=0, nextId=0, nextResponse, nextHistory, revision=7, confirmed=true;
  const weekCalls=[], historyCalls=[], history=new Map(), prints=[], charts=new Map();
  let printError;
  const rows=new Map([['p1',{project:clone(project),version:'7'}]]);
  function node(id='') {
    const listeners={}, attrs={}, classes=new Set();
    return {id,textContent:'',innerHTML:'',value:'',style:{},dataset:{},children:[],hidden:false,attrs,open:false,checked:false,disabled:false,showModal(){this.open=true;},close(){this.open=false;},replaceChildren(...children){this.children=children;},
      classList:{add(...v){v.forEach(x=>classes.add(x));},remove(...v){v.forEach(x=>classes.delete(x));},contains(v){return classes.has(v);},toggle(v,on){if(on??!classes.has(v))classes.add(v);else classes.delete(v);}},
      setAttribute(k,v){attrs[k]=String(v);},getAttribute(k){return attrs[k]??null;},querySelectorAll(){return [];},
      addEventListener(type,fn){listeners[type]=fn;},async fire(type,event={}){return listeners[type]?.({preventDefault(){},stopPropagation(){},...event});},appendChild(child){this.children.push(child);},reset(){}};
  }
  for (const [,id] of fs.readFileSync(path.join(root,'index.html'),'utf8').matchAll(/\bid="([^"]+)"/g)) nodes.set(id,node(id));
  const bodyNode=node('body');
  bodyNode.appendChild=n=>nodes.set(n.id,n);
  const document={hidden:false,createElement:tag=>Object.assign(node(),{tagName:tag.toUpperCase()}),getElementById:id=>nodes.get(id)??null,querySelectorAll:()=>[],addEventListener(){},body:bodyNode};
  const captureText=n=>n?[n.textContent,...n.children.map(captureText)].join(' '):'';
  const captureMarkup=n=>n?[n.innerHTML,...n.children.map(captureMarkup)].join(' '):'';
  nextResponse=initialReply;
  const clock = now ? {Date:class extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return new Date(now).getTime();}}} : {};
  const {context,modules}=await loadModules({...clock,document,console,structuredClone,URLSearchParams,print(){const report=nodes.get('project-print-report');prints.push({individual:bodyNode.classList.contains('printing-project'),text:captureText(report),markup:captureMarkup(report)});if(printError)throw printError;},confirm:()=>confirmed,crypto:{randomUUID:()=>`test-${++nextId}`},setTimeout(fn,delay){timers.set(++timerId,{fn,delay});return timerId;},clearTimeout(id){timers.delete(id);},setInterval(){},lucide:{createIcons(){}},Chart:class{constructor(el,config){charts.set(el.id,JSON.parse(JSON.stringify(config.data)));}destroy(){}},fetch:async(url,opts)=>{
    const method=opts.method, body=opts.body?JSON.parse(opts.body):undefined;
    if(url.startsWith('/api/projects/history?')){
      assert.equal(method,'GET');historyCalls.push(url);
      if(nextHistory){const f=nextHistory;nextHistory=undefined;return f();}
      const params=new URL(url,'http://localhost').searchParams;
      const id=params.get('id'),before=params.get('before');
      return response(200,(before===null?undefined:history.get(`${id}?${before}`))??history.get(id)??{entries:[],legacyPreviousWeekInteractions:rows.get(id)?.project.previousWeekInteractions??null,nextBefore:null});
    }
    if(url==='/api/weeks/close'){
      assert.equal(method,'POST');weekCalls.push(body);
      if(nextResponse){const f=nextResponse;nextResponse=undefined;return f();}
      assert.deepEqual(body.projects,Array.from(rows.values()).filter(r=>!r.project.isArchived).map(r=>({id:r.project.id,version:r.version})));
      const end=new Date(body.weekStart+'T00:00:00Z');end.setUTCDate(end.getUTCDate()+4);
      const result=body.projects.map(({id})=>{const old=rows.get(id).project;const project={...old,previousWeekInteractions:`${old.weekdayLogs.filter(d=>d.done).length}/5`,weekdayLogs:old.weekdayLogs.map(d=>({...d,done:false,confirmed:false}))};const row={project,version:String(++revision)};rows.set(id,row);return row;});
      return response(200,{weekStart:body.weekStart,weekEnd:end.toISOString().slice(0,10),rows:result});
    }
    assert.equal(url,'/api/projects');calls.push(method);
    if(nextResponse){const f=nextResponse;nextResponse=undefined;return f();}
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
  return {app,state,rows,nodes,timers,calls,weekCalls,historyCalls,history,prints,charts,bodyNode,failPrint(error){printError=error;},failHistory(f){nextHistory=f;},setConfirm(value){confirmed=value;},failWith(f){nextResponse=f;},expire(id){const t=timers.get(id);if(t){timers.delete(id);t.fn();}},toast:()=>nodes.get('app-toast'),banner:()=>nodes.get('app-load-status')};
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
  for(const [id,value] of Object.entries({'form-project-name':'Rascunho','form-project-type':'Normal','form-start-date':'01/12/2026','form-end-date':'31/12/2026','form-responsible-name':'Pessoa','form-responsible-role':'Analista'}))b.nodes.get(id).value=value;
  b.failWith(offline);await b.nodes.get('form-new-project').fire('submit');
  assert.equal(b.calls.filter(m=>m==='POST').length,1);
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

test('Malformed DELETE and incomplete close acknowledgment do not remove or reset confirmed data',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);
  await openClose(b);b.failWith(()=>response(200,[]));await submitClose(b);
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
  for(const [id,value] of Object.entries({'form-project-name':'Teste de datas','form-project-type':'Normal','form-start-date':start,'form-end-date':end,'form-responsible-name':'Pessoa','form-responsible-role':'Analista'})) b.nodes.get(id).value=value;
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
  assert.equal(b.calls.includes('PATCH'),false);assert.equal(b.weekCalls.length,0);assert.deepEqual(clone(b.rows.get('p1').project),{...original,isArchived:true});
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


// M04: the UI must explicitly confirm a dated period, and use the new atomic API.
async function openClose(b, period='2026-12-07') {
  await b.nodes.get('btn-reset-week-active').fire('click');
  const dialog=b.nodes.get('week-close-dialog');
  assert.ok(dialog?.open,'week confirmation must open');
  b.nodes.get('week-close-start').value=period;
  await b.nodes.get('week-close-start').fire('input');
  b.nodes.get('week-close-confirm').checked=true;
  await b.nodes.get('week-close-confirm').fire('change');
}
async function submitClose(b){await b.nodes.get('week-close-form').fire('submit');}
const historyPage=(entries=[],legacy='2/5',nextBefore=null)=>({entries,legacyPreviousWeekInteractions:legacy,nextBefore});
const historyEntry=(start='2026-12-07',end='2026-12-11')=>({weekStart:start,weekEnd:end,closedAt:'2026-12-14T12:00:00.000Z',weekdayLogs:project.weekdayLogs.map((d,i)=>({...d,done:i<2,confirmed:i===0})),interactions:2,responses:1});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const historyText=b=>b.nodes.get('drawer-history-rows').children.flatMap(row=>row.children.map(c=>c.textContent)).join(' ');

test('M04 opens explicit confirmation with period and cancellation writes nothing',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);const original=clone(b.rows.get('p1'));
  await openClose(b);assert.match(b.nodes.get('week-close-period').textContent,/07\/12\/2026.*11\/12\/2026/);
  assert.equal(b.weekCalls.length,0);assert.equal(b.calls.includes('PATCH'),false);
  await b.nodes.get('week-close-cancel').fire('click');assert.equal(b.nodes.get('week-close-dialog').open,false);
  assert.deepEqual(b.rows.get('p1'),original);
});
for(const period of ['2026-12-08','2026-02-30','9999-12-27',''])test(`M04 rejects invalid or future period ${period}`,async()=>{
  const b=await browser();await openClose(b,period);await submitClose(b);
  assert.equal(b.weekCalls.length,0);assert.equal(b.nodes.get('week-close-dialog').open,true);
});
test('M04 cannot close without explicit acknowledgment of the period',async()=>{
  const b=await browser();await openClose(b);b.nodes.get('week-close-confirm').checked=false;await submitClose(b);assert.equal(b.weekCalls.length,0);
});
test('M04 confirmed close uses only versioned active IDs and applies returned rows after success',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);await b.app.toggleConfirm('p1',0);
  const a={...project,id:'archived',isArchived:true,weekdayLogs:historyEntry().weekdayLogs};b.rows.set(a.id,{project:a,version:'20'});await b.app._refresh();
  const version=b.state.versions.get('p1');await openClose(b);await submitClose(b);
  assert.deepEqual(b.weekCalls,[{weekStart:'2026-12-07',projects:[{id:'p1',version}]}]);
  assert.equal(b.calls.includes('PATCH'),false);assert.deepEqual(clone(b.state.findById('p1')),b.rows.get('p1').project);
  assert.equal(b.state.findById('p1').previousWeekInteractions,'1/5');assert.equal(b.nodes.get('kpi-interactions').textContent,0);assert.deepEqual(clone(b.state.findById(a.id)),a);
  assert.equal(b.nodes.get('week-close-dialog').open,false);assert.equal(b.toast().dataset.kind,'success');
});
for(const [name,reply,kind] of [['offline',offline,'error'],['409',()=>response(409,{error:'Semana já encerrada'}),'warning'],['503',()=>response(503,{}),'error'],['partial',()=>response(200,{weekStart:'2026-12-07',weekEnd:'2026-12-11',rows:[]}),'error'],['wrong period',()=>response(200,{weekStart:'2026-11-30',weekEnd:'2026-12-04',rows:[{project,version:'99'}]}),'error'],['bad metadata',()=>response(200,{weekStart:'2026-12-07',weekEnd:'2026-12-11',rows:[{project:{...project,weekdayLogs:[],previousWeekInteractions:'1/5'},version:'99'}]}),'error'],['different name',()=>response(200,{weekStart:'2026-12-07',weekEnd:'2026-12-11',rows:[{project:{...project,name:'changed',previousWeekInteractions:'1/5'},version:'99'}]}),'error']])test(`M04 ${name} does not clear confirmed logs or versions`,async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);const original=clone(b.rows.get('p1'));
  await openClose(b);b.failWith(reply);await submitClose(b);assert.deepEqual(clone(b.state.findById('p1')),original.project);assert.equal(b.state.versions.get('p1'),original.version);assert.equal(b.toast().dataset.kind,kind);assert.equal(b.weekCalls.length,1);
});
test('M04 pending close cannot duplicate write or move confirmed state before acknowledgment',async()=>{
  const b=await browser();await b.app.toggleCheck('p1',0);await openClose(b);let resolve;b.failWith(()=>new Promise(r=>{resolve=r;}));
  const pending=submitClose(b);assert.equal(b.state.findById('p1').weekdayLogs[0].done,true);assert.equal(b.toast().dataset.kind,'info');await submitClose(b);await b.nodes.get('week-close-cancel').fire('click');assert.equal(b.weekCalls.length,1);assert.equal(b.nodes.get('week-close-dialog').open,true);
  resolve(response(503,{}));await pending;assert.equal(b.state.findById('p1').weekdayLogs[0].done,true);
});
test('M04 reset cannot discard an open details draft',async()=>{
  const b=await browser();b.app.openDrawer('p1');b.nodes.get('drawer-current-stage').value='Rascunho';await b.app.resetWeek();
  assert.equal(b.nodes.get('week-close-dialog').open,false);assert.equal(b.nodes.get('drawer-current-stage').value,'Rascunho');assert.equal(b.weekCalls.length,0);
});
test('M04 history displays actual dates, daily states and undated legacy count',async()=>{
  const b=await browser();b.history.set('p1',historyPage([historyEntry()]));b.app.openDrawer('p1');await settle();
  assert.match(historyText(b),/07\/12\/2026.*11\/12\/2026/);assert.match(historyText(b),/Resposta/);assert.match(historyText(b),/Interação/);assert.match(historyText(b),/2\/5/);assert.match(b.nodes.get('drawer-history-legacy').textContent,/2\/5.*sem.*período/i);assert.equal(b.historyCalls.length,1);
});
test('M04 history distinguishes loading, failure and confirmed empty',async()=>{
  const b=await browser();let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));b.app.openDrawer('p1');assert.match(b.nodes.get('drawer-history-status').textContent,/carregando/i);
  resolve(response(503,{}));await settle();assert.match(b.nodes.get('drawer-history-status').textContent,/não foi possível/i);assert.equal(b.nodes.get('btn-history-more').hidden,false);
  await b.nodes.get('btn-history-more').fire('click');assert.match(b.nodes.get('drawer-history-status').textContent,/nenhuma semana/i);
});
test('M04 history discards a stale response after switching projects',async()=>{
  const b=await browser();b.rows.set('p2',{project:{...project,id:'p2'},version:'20'});await b.app._refresh();let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));b.app.openDrawer('p1');
  b.history.set('p2',historyPage([historyEntry('2026-11-30','2026-12-04')],'0/5'));b.app.openDrawer('p2');await settle();resolve(response(200,historyPage([historyEntry()])));await settle();
  assert.match(historyText(b),/30\/11\/2026/);assert.doesNotMatch(historyText(b),/07\/12\/2026/);
});
test('M04 pagination appends once, preserves prior rows on error and retries the exclusive cursor',async()=>{
  const b=await browser();const entries=Array.from({length:52},(_,i)=>{const d=new Date('2026-12-07T00:00:00Z');d.setUTCDate(d.getUTCDate()-7*i);const start=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+4);return historyEntry(start,d.toISOString().slice(0,10));});
  const cursor=entries.at(-1).weekStart;b.history.set('p1',historyPage(entries,'2/5',cursor));b.app.openDrawer('p1');await settle();assert.equal(b.nodes.get('drawer-history-rows').children.length,52);
  b.failHistory(()=>response(503,{}));await b.nodes.get('btn-history-more').fire('click');assert.equal(b.nodes.get('drawer-history-rows').children.length,52);assert.match(b.nodes.get('drawer-history-status').textContent,/não foi possível/i);
  const d=new Date(cursor+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-7);const older=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+4);b.history.set('p1',historyPage([historyEntry(older,d.toISOString().slice(0,10))]));await b.nodes.get('btn-history-more').fire('click');assert.equal(b.nodes.get('drawer-history-rows').children.length,53);assert.equal(b.nodes.get('btn-history-more').hidden,true);assert.ok(b.historyCalls.at(-1).includes('before='+cursor));
});
test('M04 malformed history response is an error, never confirmed empty',async()=>{
  const b=await browser();b.history.set('p1',historyPage([{...historyEntry(),responses:5}]));b.app.openDrawer('p1');await settle();assert.match(b.nodes.get('drawer-history-status').textContent,/não foi possível/i);assert.equal(b.nodes.get('drawer-history-rows').children.length,0);
});

// M07: exercise the actual PDF button and inspect the report at the print boundary.
async function printFixture({archived=false,entries=[historyEntry(),historyEntry('2026-11-30','2026-12-04')],legacy='2/5',projectChanges={}}={}) {
  const b=await browser();
  const selected={...clone(project),name:'Projeto exclusivo',responsibleName:'Isabela <b>Teste</b>',responsibleRole:'Analista',stage:'Etapa com acentuação',impediments:'Linha 1\nLinha 2 <img src=x onerror=alert(1)>',sharepointLink:'https://example.invalid/arquivo/'+ 'a'.repeat(180),isArchived:archived,weekdayLogs:historyEntry().weekdayLogs,...projectChanges};
  b.rows.set('p1',{project:selected,version:'8'});
  b.rows.set('p2',{project:{...clone(project),id:'p2',name:'OUTRO PROJETO NÃO IMPRIMIR'},version:'9'});
  b.history.set('p1',historyPage(entries,legacy));
  await b.app._refresh();b.app.openDrawer('p1');await settle();
  return b;
}
const printClick=b=>b.nodes.get('btn-export-pdf').fire('click');
const printClean=b=>{
  assert.equal(b.bodyNode.classList.contains('printing-project'),false);
  assert.equal(b.nodes.get('project-print-report')?.children.length,0);
  assert.equal(b.nodes.get('btn-export-pdf').disabled,false);
  assert.equal(b.calls.some(m=>m!=='GET'),false);
  assert.equal(b.weekCalls.length,0);
};
test('M07 individual PDF contains only the selected confirmed project and complete report fields',async()=>{
  const b=await printFixture();const original=clone([...b.rows]);await printClick(b);
  assert.equal(b.prints.length,1);const report=b.prints[0];assert.equal(report.individual,true);
  for(const expected of ['STMGO','Projeto exclusivo','Isabela <b>Teste</b>','Analista','Alta','Normal','Interno','Ativo','Em Andamento','01/12/2026','31/12/2026','40%','Etapa com acentuação','Linha 1\nLinha 2 <img src=x onerror=alert(1)>','https://example.invalid/arquivo/'+'a'.repeat(180),'SEG','TER','QUA','QUI','SEX','Resposta','Interação','07/12/2026','11/12/2026','30/11/2026','04/12/2026','2/5','sem identificação do período'])assert.ok(report.text.includes(expected),expected);
  assert.doesNotMatch(report.text,/OUTRO PROJETO/);assert.doesNotMatch(report.markup,/<img|<b>/);
  assert.deepEqual([...b.rows],original);assert.equal(b.calls.filter(m=>m==='GET').length,3);printClean(b);
});
test('M07 archived project and confirmed empty history report missing values without invented dates',async()=>{
  const b=await printFixture({archived:true,entries:[],legacy:null,projectChanges:{end:null,stage:'',previousWeekInteractions:null}});await printClick(b);
  assert.equal(b.prints.length,1);const report=b.prints[0];assert.equal(report.individual,true);assert.match(report.text,/Arquivado/);assert.match(report.text,/Nenhuma semana encerrada/);assert.match(report.text,/Não informado/);assert.doesNotMatch(report.text,/OUTRO PROJETO|sem identificação do período/);printClean(b);
});
function printPages(b){
  const entries=Array.from({length:53},(_,i)=>{const d=new Date('2026-12-07T00:00:00Z');d.setUTCDate(d.getUTCDate()-7*i);const start=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+4);return historyEntry(start,d.toISOString().slice(0,10));});
  const cursor=entries[51].weekStart;b.history.set('p1',historyPage(entries.slice(0,52),'2/5',cursor));b.history.set(`p1?${cursor}`,historyPage(entries.slice(52),'2/5'));
  return {entries,cursor};
}
test('M07 fetches all 53 weeks with exclusive cursor instead of exporting only the displayed page',async()=>{
  const b=await printFixture();const {entries,cursor}=printPages(b);await printClick(b);assert.equal(b.prints.length,1);assert.equal(b.prints[0].individual,true);
  for(const entry of entries){const date=entry.weekStart.split('-').reverse().join('/');assert.equal(b.prints[0].text.split(date).length-1,1,date);}
  assert.ok(b.historyCalls.at(-1).includes('before='+cursor));printClean(b);
});
for(const [name,page] of [['unavailable',null],['wrong legacy',historyPage([historyEntry('2025-12-08','2025-12-12')],'3/5')],['duplicate cursor',historyPage([historyEntry('2026-12-07','2026-12-11')])]])test(`M07 second history page ${name} blocks partial report`,async()=>{
  const b=await printFixture();const {cursor}=printPages(b);
  if(page)b.history.set(`p1?${cursor}`,page);else {const original=b.history.get('p1');b.failHistory(()=>{b.failHistory(()=>response(503,{}));return response(200,original);});}
  await printClick(b);assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'error');printClean(b);
});
test('M07 unsaved drawer draft warns, does not save or print',async()=>{
  const b=await printFixture();b.nodes.get('drawer-current-stage').value='Rascunho não salvo';await printClick(b);assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'warning');assert.match(b.toast().textContent,/salv/i);assert.equal(b.nodes.get('drawer-current-stage').value,'Rascunho não salvo');printClean(b);
});
test('M07 changed remote version blocks report without changing local state',async()=>{
  const b=await printFixture();const previous=clone(b.state.findById('p1'));b.rows.set('p1',{project:{...previous,stage:'Outro analista'},version:'99'});await printClick(b);assert.equal(b.prints.length,0);assert.match(b.toast().textContent,/atualiz/i);assert.deepEqual(clone(b.state.findById('p1')),previous);printClean(b);
});
test('M07 history read failure cannot print even when drawer has previously displayed history',async()=>{
  const b=await printFixture();b.failHistory(()=>response(503,{}));await printClick(b);assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'error');printClean(b);
});
test('M07 blocks a report while a write is pending',async()=>{
  const b=await printFixture();let resolve;b.failWith(()=>new Promise(r=>{resolve=r;}));const pending=b.app.updateField('p1','priority','Baixa');await printClick(b);assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'warning');resolve(response(503,{}));await pending;
});
for(const action of ['switch','reopen','draft'])test(`M07 cancels an in-flight report on ${action}`,async()=>{
  const b=await printFixture();let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));const pending=printClick(b);await settle();assert.equal(typeof resolve,'function','report must request fresh history');
  if(action==='switch')b.app.openDrawer('p2');else if(action==='reopen')b.app.openDrawer('p1');else b.nodes.get('drawer-impediments').value='Novo rascunho';
  resolve(response(200,historyPage([historyEntry()])));await pending;assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'warning');printClean(b);
});
test('M07 repeated clicks and general print while loading cannot overlap individual print',async()=>{
  const b=await printFixture();let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));const pending=printClick(b);await settle();assert.equal(b.nodes.get('btn-export-pdf').disabled,true);await printClick(b);b.app.exportPrint();assert.equal(b.prints.length,0);
  resolve(response(200,historyPage([historyEntry()])));await pending;assert.equal(b.prints.length,1);assert.equal(b.prints[0].individual,true);printClean(b);b.app.exportPrint();assert.equal(b.prints.length,2);assert.equal(b.prints[1].individual,false);assert.equal(b.prints[1].text.trim(),'');
});
test('M07 print error restores normal mode and the next general print remains independent',async()=>{
  const b=await printFixture();b.failPrint(new Error('printer unavailable'));await printClick(b);assert.equal(b.prints.length,1);assert.equal(b.toast().dataset.kind,'error');printClean(b);b.failPrint(null);b.app.exportPrint();assert.equal(b.prints.length,2);assert.equal(b.prints[1].individual,false);assert.equal(b.prints[1].text.trim(),'');
});

// M02 client-side validation must block invalid classifications even before HTTP.
for(const field of ['type','sector'])test(`M02 invalid ${field} never sends POST or PUT`,async()=>{
  const {State,calls}=await client(()=>response(200,{version:'8'}));
  for(const id of ['p1','new']) await assert.rejects(()=>State.saveProject({...project,id,[field]:'Outro'}),e=>e.status===400);
  assert.equal(calls.length,0);assert.deepEqual(clone(State.findById('p1')),project);assert.equal(State.findById('new'),undefined);
});

const selectClassification=(b,field)=>{
  const input=b.nodes.get(`drawer-project-${field}`);assert.ok(input,`classification ${field} selector is required`);return input;
};
const editClassification=(b,type,sector)=>{selectClassification(b,'type').value=type;selectClassification(b,'sector').value=sector;};
const putCount=b=>b.calls.filter(m=>m==='PUT').length;
const countRows=(b,sector,archived=false)=>b.nodes.get(`count-${sector}-${archived?'archived':'active'}`).textContent;
const dashboardTotals=b=>b.charts.get('chart-performance-io').datasets[0].data;

test('M02 all six combinations save independently, move groups, update filters and charts',async()=>{
  const b=await browser();
  const combinations=[['Super Rápido','Externo'],['Rápido','Externo'],['Normal','Externo'],['Normal','Interno'],['Rápido','Interno'],['Super Rápido','Interno']];
  for(const [type,sector] of combinations){
    const before=clone(b.state.findById('p1')),writes=putCount(b);
    b.app.openDrawer('p1');assert.equal(selectClassification(b,'type').value,before.type);assert.equal(selectClassification(b,'sector').value,before.sector);
    editClassification(b,type,sector);assert.equal(putCount(b),writes);assert.deepEqual(clone(b.state.findById('p1')),before);
    await b.app._closeDrawer();assert.equal(putCount(b),writes+1);const expected={...before,type,sector};assert.deepEqual(clone(b.state.findById('p1')),expected);assert.deepEqual(b.rows.get('p1').project,expected);
    assert.equal(b.state.activeProjects.length,1);assert.equal(b.state.archivedProjects.length,0);assert.equal(countRows(b,'internos'),sector==='Interno'?1:0);assert.equal(countRows(b,'externos'),sector==='Externo'?1:0);assert.deepEqual(dashboardTotals(b),sector==='Interno'?[1,0]:[0,1]);
    b.nodes.get('filter-type-active').value=type==='Normal'?'Rápido':'Normal';await b.nodes.get('filter-type-active').fire('change');assert.equal(countRows(b,'internos')+countRows(b,'externos'),0);
    b.nodes.get('filter-type-active').value=type;await b.nodes.get('filter-type-active').fire('change');assert.equal(countRows(b,'internos')+countRows(b,'externos'),1);
    b.nodes.get('filter-type-active').value='';await b.nodes.get('filter-type-active').fire('change');
    b.nodes.get('filter-sector-active').value=sector==='Interno'?'Externo':'Interno';await b.nodes.get('filter-sector-active').fire('change');assert.equal(countRows(b,'internos')+countRows(b,'externos'),0);
    b.nodes.get('filter-sector-active').value='';await b.nodes.get('filter-sector-active').fire('change');
    b.app._currentTab='graficos';b.app.render();assert.equal(b.charts.get('chart-stmgo-progress').labels.length,sector==='Interno'?1:0);assert.equal(b.charts.get('chart-lightning-semaphore').labels.length,type==='Normal'?0:1);b.app._currentTab='dashboard';b.app.render();
    await b.app._refresh();b.app.openDrawer('p1');assert.equal(selectClassification(b,'type').value,type);assert.equal(selectClassification(b,'sector').value,sector);await b.app._closeDrawer();assert.equal(putCount(b),writes+1);
  }
});
test('M02 changing one selector does not alter the other',async()=>{
  const b=await browser();b.app.openDrawer('p1');selectClassification(b,'type').value='Rápido';await b.app._closeDrawer();assert.equal(b.state.findById('p1').sector,'Interno');
  b.app.openDrawer('p1');selectClassification(b,'sector').value='Externo';await b.app._closeDrawer();assert.equal(b.state.findById('p1').type,'Rápido');assert.equal(b.state.findById('p1').sector,'Externo');
});
test('M02 reclassification of archived project preserves history and archive status',async()=>{
  const b=await printFixture({archived:true});const previous=clone(b.state.findById('p1'));const h=clone(b.history.get('p1'));
  editClassification(b,'Super Rápido','Externo');await b.app._closeDrawer();assert.deepEqual(clone(b.state.findById('p1')),{...previous,type:'Super Rápido',sector:'Externo'});assert.deepEqual(b.history.get('p1'),h);assert.equal(countRows(b,'internos',true),0);assert.equal(countRows(b,'externos',true),1);
  b.app.openDrawer('p1');await settle();await printClick(b);assert.equal(b.prints.length,1);assert.match(b.prints[0].text,/Arquivado.*Externo.*Super Rápido/);assert.match(b.prints[0].text,/07\/12\/2026/);
});
test('M02 unsaved classifications survive interaction, response and field refresh without printing or saving them early',async()=>{
  const b=await browser();b.app.openDrawer('p1');await settle();editClassification(b,'Super Rápido','Externo');assert.equal(b.app._hasPrintDraft(),true);
  await b.app.toggleCheck('p1',0);await b.app.toggleConfirm('p1',0);await b.app.updateField('p1','priority','Baixa');
  assert.equal(selectClassification(b,'type').value,'Super Rápido');assert.equal(selectClassification(b,'sector').value,'Externo');assert.equal(b.state.findById('p1').type,'Normal');assert.equal(b.state.findById('p1').sector,'Interno');assert.equal(b.app._hasPrintDraft(),true);
  await printClick(b);assert.equal(b.prints.length,0);assert.equal(b.toast().dataset.kind,'warning');await b.app._closeDrawer();const p=b.state.findById('p1');assert.equal(p.type,'Super Rápido');assert.equal(p.sector,'Externo');assert.equal(p.priority,'Baixa');assert.equal(p.weekdayLogs[0].done,true);assert.equal(p.weekdayLogs[0].confirmed,true);
  b.app.openDrawer('p1');await settle();await printClick(b);assert.equal(b.prints.length,1);assert.match(b.prints[0].text,/Externo.*Super Rápido/);
});
test('M02 new drawer session does not inherit classification draft from another project',async()=>{
  const b=await printFixture();editClassification(b,'Super Rápido','Externo');b.app.openDrawer('p2');assert.equal(selectClassification(b,'type').value,'Normal');assert.equal(selectClassification(b,'sector').value,'Interno');assert.equal(b.app._hasPrintDraft(),false);
});
for(const [name,reply] of [['offline',offline],['409',()=>response(409,{error:'O projeto mudou em outra sessão.'})],['503',()=>response(503,{})],['bad acknowledgment',()=>response(200,{version:'bad'})]])test(`M02 ${name} preserves confirmed classification, group and unsaved selectors`,async()=>{
  const b=await browser();b.app.openDrawer('p1');editClassification(b,'Rápido','Externo');const previous=clone(b.state.findById('p1'));b.failWith(reply);await b.app._closeDrawer();assert.deepEqual(clone(b.state.findById('p1')),previous);assert.equal(countRows(b,'internos'),1);assert.equal(countRows(b,'externos'),0);assert.equal(b.app._drawerProjectId,'p1');assert.equal(selectClassification(b,'type').value,'Rápido');assert.equal(selectClassification(b,'sector').value,'Externo');assert.equal(b.app._hasPrintDraft(),true);assert.equal(b.toast().dataset.kind,name==='409'?'warning':'error');
});
for(const old of [{type:'Legado',sector:null},{type:undefined,sector:undefined}])test(`M02 legacy fields display blank without overwriting until corrected: ${JSON.stringify(old)}`,async()=>{
  const b=await legacyBrowser(old);b.app.openDrawer('p1');assert.equal(selectClassification(b,'type').value,'');assert.equal(selectClassification(b,'sector').value,'');assert.equal(b.app._hasPrintDraft(),false);b.nodes.get('drawer-current-stage').value='Execução';await b.app._closeDrawer();assert.equal(b.state.findById('p1').type,old.type);assert.equal(b.state.findById('p1').sector,old.sector);assert.equal(b.state.findById('p1').stage,'Execução');
  b.app.openDrawer('p1');editClassification(b,'Rápido','Externo');await b.app._closeDrawer();assert.equal(b.state.findById('p1').type,'Rápido');assert.equal(b.state.findById('p1').sector,'Externo');
});
test('M02 invalid selector change is blocked before network and draft remains open',async()=>{
  const b=await browser();b.app.openDrawer('p1');editClassification(b,'Outro','Externo');await b.app._closeDrawer();assert.equal(putCount(b),0);assert.equal(b.app._drawerProjectId,'p1');assert.equal(b.toast().dataset.kind,'error');assert.deepEqual(clone(b.state.findById('p1')),project);
});
test('M02 classification-only edit preserves unrelated legacy values exactly',async()=>{
  const b=await legacyBrowser({responsibleName:'Ana Teste',responsibleInitials:'LEG',responsibleRole:null,stage:null,impediments:null,sharepointLink:null,percent:100,status:'Parado'});const previous=clone(b.state.findById('p1'));b.app.openDrawer('p1');editClassification(b,'Rápido','Externo');await b.app._closeDrawer();assert.deepEqual(clone(b.state.findById('p1')),{...previous,type:'Rápido',sector:'Externo'});
});
test('M02 selectors are disabled during close-save and project moves only after confirmation',async()=>{
  const b=await browser();b.app.openDrawer('p1');editClassification(b,'Super Rápido','Externo');let resolve;
  b.failWith(()=>new Promise(r=>{resolve=r;}));const saving=b.app._closeDrawer();await settle();assert.equal(typeof resolve,'function');assert.equal(selectClassification(b,'type').disabled,true);assert.equal(selectClassification(b,'sector').disabled,true);assert.equal(countRows(b,'internos'),1);assert.equal(b.state.findById('p1').type,'Normal');
  const changed={...clone(project),type:'Super Rápido',sector:'Externo'};b.rows.set('p1',{project:changed,version:'8'});resolve(response(200,{version:'8'}));await saving;
  assert.equal(b.app._drawerProjectId,null);assert.equal(countRows(b,'externos'),1);assert.equal(selectClassification(b,'type').disabled,false);assert.equal(selectClassification(b,'sector').disabled,false);assert.deepEqual(clone(b.state.findById('p1')),changed);
});

// M03: both cards represent confirmed data; browser/API boundaries are simulated.
const m03Now='2026-12-14T12:00:00Z';
const m03Text=node=>[node?.textContent||'',...(node?.children||[]).map(m03Text)].join(' ');
const m03Card=(b,which)=>({interactions:b.nodes.get(`drawer-${which}-week-value`)?.textContent,responses:b.nodes.get(`drawer-${which}-week-responses`)?.textContent});
const m03Previous=b=>({title:b.nodes.get('drawer-previous-week-title')?.textContent,period:b.nodes.get('drawer-previous-week-period')?.textContent,...m03Card(b,'previous'),status:b.nodes.get('drawer-previous-week-status')?.textContent,days:m03Text(b.nodes.get('drawer-previous-weekday-list'))});
const m03Buttons=node=>[...(node?.tagName==='BUTTON'?[node]:[]),...(node?.children||[]).flatMap(m03Buttons)];
const m03DayButtons=b=>m03Buttons(b.nodes.get('drawer-weekday-list'));
async function m03Fixture({entry=historyEntry(),archived=false,empty=false,legacy='2/5',logs=historyEntry().weekdayLogs}={}) {
  const b=await browser(undefined,m03Now);
  const p={...clone(project),isArchived:archived,weekdayLogs:clone(logs)};
  b.rows.set('p1',{project:p,version:'20'}); await b.app._refresh();
  b.history.set('p1',historyPage(empty?[]:[entry],legacy));b.app.openDrawer('p1');await settle();return b;
}
test('M03 cards distinguish current days and latest immutable snapshot',async()=>{
  const b=await m03Fixture(); assert.deepEqual(m03Card(b,'current'),{interactions:'2/5',responses:'1'});
  const previous=m03Previous(b); assert.equal(previous.title,'Semana anterior');assert.equal(previous.period,'07/12/2026 a 11/12/2026');assert.equal(previous.interactions,'2/5');assert.equal(previous.responses,'1');
  for(const list of ['drawer-weekday-list','drawer-previous-weekday-list']){const text=m03Text(b.nodes.get(list));assert.match(text,/SEG.*Resposta recebida.*TER.*Interação realizada.*QUA.*Sem interação/);}
  assert.equal(m03DayButtons(b).length,5);assert.equal(m03Buttons(b.nodes.get('drawer-previous-weekday-list')).length,0);assert.equal(putCount(b),0);assert.equal(b.historyCalls.length,1);
  await m03DayButtons(b)[2].fire('click');assert.deepEqual(m03Card(b,'current'),{interactions:'3/5',responses:'1'});assert.equal(b.state.findById('p1').weekdayLogs[2].done,true);assert.deepEqual(m03Previous(b),previous);
  await b.app.toggleConfirm('p1',2);assert.deepEqual(m03Card(b,'current'),{interactions:'3/5',responses:'2'});await m03DayButtons(b)[2].fire('click');assert.deepEqual(m03Card(b,'current'),{interactions:'2/5',responses:'1'});assert.deepEqual(m03Previous(b),previous);assert.equal(b.historyCalls.length,1);
});
for(const [name,reply] of [['offline',offline],['503',()=>response(503,{})],['409',()=>response(409,{error:'Conflito'})]])test(`M03 ${name} preserves both confirmed summaries`,async()=>{
  const b=await m03Fixture();const before=m03Previous(b);b.failWith(reply);await m03DayButtons(b)[2].fire('click');assert.deepEqual(m03Card(b,'current'),{interactions:'2/5',responses:'1'});assert.deepEqual(m03Previous(b),before);assert.equal(b.state.findById('p1').weekdayLogs[2].done,false);
});
test('M03 all pending form fields survive a confirmed interaction, response and external field refresh',async()=>{
  const b=await m03Fixture();const draft={'responsible-name':'Nome pendente','responsible-role':'Cargo pendente','start-date':'02/12/2026','end-date':'29/12/2026','current-stage':'Etapa pendente','impediments':'Impedimento pendente','status':'Parado','sharepoint-link':'https://example.invalid/pendente','progress-slider':'73','project-type':'Super Rápido','project-sector':'Externo'};
  for(const [key,value] of Object.entries(draft))b.nodes.get(`drawer-${key}`).value=value;
  await b.app.toggleCheck('p1',2);await b.app.toggleConfirm('p1',2);await b.app.updateField('p1','priority','Baixa');
  for(const [key,value] of Object.entries(draft))assert.equal(String(b.nodes.get(`drawer-${key}`).value),value,key);
  assert.equal(b.nodes.get('drawer-progress-value').textContent,'73%');assert.equal(b.nodes.get('drawer-completion-percent').textContent,'73%');assert.equal(b.app._hasPrintDraft(),true);assert.equal(b.state.findById('p1').stage,'Planejamento');assert.equal(b.state.findById('p1').percent,40);assert.equal(b.state.findById('p1').type,'Normal');
  await printClick(b);assert.equal(b.prints.length,0);await b.app._closeDrawer();assert.equal(b.state.findById('p1').percent,73);assert.equal(b.state.findById('p1').stage,'Etapa pendente');assert.equal(b.state.findById('p1').weekdayLogs[2].confirmed,true);
});
test('M03 different drawer sessions do not inherit pending stage, percent or classification',async()=>{
  const b=await m03Fixture();b.nodes.get('drawer-current-stage').value='Rascunho';b.nodes.get('drawer-progress-slider').value='88';editClassification(b,'Super Rápido','Externo');await b.app.toggleCheck('p1',2);
  await b.app._closeDrawer();b.rows.set('p2',{project:{...clone(project),id:'p2'},version:'22'});await b.app._refresh();b.app.openDrawer('p2');await settle();assert.equal(b.nodes.get('drawer-current-stage').value,'Planejamento');assert.equal(String(b.nodes.get('drawer-progress-slider').value),'40');assert.equal(selectClassification(b,'type').value,'Normal');assert.equal(b.app._hasPrintDraft(),false);
});
test('M03 loading and failed first page never show invented previous totals; retry confirms them',async()=>{
  const b=await browser(undefined,m03Now);let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));b.app.openDrawer('p1');assert.match(m03Previous(b).status,/carregando/i);assert.equal(m03Previous(b).interactions,'—');assert.equal(m03Previous(b).responses,'—');assert.equal(m03Previous(b).period,'');assert.equal(m03Previous(b).days,'');
  resolve(response(503,{}));await settle();assert.match(m03Previous(b).status,/não foi possível/i);assert.equal(m03Previous(b).interactions,'—');assert.equal(b.nodes.get('btn-history-more').hidden,false);
  b.history.set('p1',historyPage([historyEntry()]));await b.nodes.get('btn-history-more').fire('click');assert.equal(m03Previous(b).interactions,'2/5');assert.equal(m03Previous(b).status,'');
});
for(const legacy of [null,'0/5','2/5'])test(`M03 empty history and legacy ${legacy} are not dated zero snapshots`,async()=>{
  const b=await m03Fixture({empty:true,legacy});const previous=m03Previous(b);assert.equal(previous.interactions,'—');assert.equal(previous.responses,'—');assert.equal(previous.period,'');assert.equal(previous.days,'');assert.match(previous.status,/nenhuma semana encerrada/i);if(legacy!==null)assert.match(previous.status,/sem identificação do período/i);
});
test('M03 real zero snapshot is visible even for an archived project',async()=>{
  const zero={...historyEntry(),weekdayLogs:clone(project.weekdayLogs),interactions:0,responses:0};const b=await m03Fixture({entry:zero,archived:true});const previous=m03Previous(b);assert.equal(previous.interactions,'0/5');assert.equal(previous.responses,'0');assert.equal(previous.period,'07/12/2026 a 11/12/2026');assert.equal(b.nodes.get('drawer-previous-weekday-list').children.length,5);assert.equal(b.state.findById('p1').isArchived,true);
});
for(const [start,end] of [['2026-11-30','2026-12-04'],['2026-12-14','2026-12-18']])test(`M03 historical period ${start} is not mislabelled as previous week`,async()=>{
  const b=await m03Fixture({entry:historyEntry(start,end)});assert.equal(m03Previous(b).title,'Última semana encerrada');assert.equal(m03Previous(b).period,`${start.split('-').reverse().join('/')} a ${end.split('-').reverse().join('/')}`);
});
test('M03 switching projects clears the previous card and ignores a stale response',async()=>{
  const b=await browser(undefined,m03Now);b.rows.set('p2',{project:{...clone(project),id:'p2'},version:'20'});await b.app._refresh();let resolve;b.failHistory(()=>new Promise(r=>{resolve=r;}));b.app.openDrawer('p1');b.history.set('p2',historyPage([historyEntry('2026-11-30','2026-12-04')],'0/5'));b.app.openDrawer('p2');await settle();const previous=m03Previous(b);assert.equal(previous.period,'30/11/2026 a 04/12/2026');resolve(response(200,historyPage([historyEntry()])));await settle();assert.deepEqual(m03Previous(b),previous);
});
test('M03 pagination failure and retry keep latest snapshot unchanged',async()=>{
  const b=await browser(undefined,m03Now);const entries=Array.from({length:53},(_,i)=>{const d=new Date('2026-12-07T00:00:00Z');d.setUTCDate(d.getUTCDate()-7*i);const start=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()+4);return historyEntry(start,d.toISOString().slice(0,10));});
  const cursor=entries[51].weekStart;b.history.set('p1',historyPage(entries.slice(0,52),'2/5',cursor));b.history.set(`p1?${cursor}`,historyPage(entries.slice(52)));b.app.openDrawer('p1');await settle();const previous=m03Previous(b);assert.equal(previous.period,'07/12/2026 a 11/12/2026');b.failHistory(()=>response(503,{}));await b.nodes.get('btn-history-more').fire('click');assert.deepEqual(m03Previous(b),previous);await b.nodes.get('btn-history-more').fire('click');assert.deepEqual(m03Previous(b),previous);assert.equal(b.nodes.get('drawer-history-rows').children.length,53);
});
test('M03 malformed current days do not enable a missing or ambiguous action',async()=>{
  const logs=clone(project.weekdayLogs);logs[1].day='SEG';const b=await m03Fixture({logs});assert.deepEqual(m03Card(b,'current'),{interactions:'—',responses:'—'});assert.equal(m03DayButtons(b).length,3);assert.match(m03Text(b.nodes.get('drawer-weekday-list')),/SEG.*Não informado.*TER.*Não informado/);
});
