import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Browser globals and the HTTP server are simulated. The app and its data logic are real.
async function exercise(root, entry, m04 = false) {
  const calls = [], historyReads = [], snapshots = [], charts = new Map();
  const p = {id:'p1',name:'Projeto teste',priority:'Alta',type:'Normal',sector:'Interno',responsibleName:'Ana Teste',responsibleRole:'Analista',responsibleInitials:'AT',start:'01/12/2026',end:'31/12/2026',percent:40,status:'Em Andamento',stage:'Planejamento',impediments:'',sharepointLink:'',previousWeekInteractions:'2/5',weekdayLogs:['SEG','TER','QUA','QUI','SEX'].map(day=>({day,done:false,confirmed:false})),isArchived:false};
  const q = {...structuredClone(p),id:'p2',name:'Projeto arquivado',sector:'Externo',isArchived:true,percent:100,status:'Concluído'};
  const rows = new Map([p,q].map(project=>[project.id,{project,version:'1'}]));
  let version=1, nextId=0, failedMethod=null;
  const nodes=new Map();
  function node(id='') {
    const listeners={};
    return {id,textContent:'',innerHTML:'',value:'',style:{},dataset:{},children:[],open:false,checked:false,disabled:false,showModal(){this.open=true;},close(){this.open=false;},replaceChildren(...children){this.children=children;},relList:{supports:()=>true},classList:{add(){},remove(){},toggle(){},contains(){return false;}},setAttribute(){},getAttribute(){return 'true';},querySelectorAll(){return [];},addEventListener(type,fn){listeners[type]=fn;},async fire(type){return listeners[type]?.({preventDefault(){}});},appendChild(child){this.children.push(child);},reset(){}};
  }
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  for (const [,id] of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(id,node(id));
  const document={hidden:false,createElement:()=>node(),getElementById:id=>nodes.get(id)??null,querySelectorAll:()=>[],addEventListener(){},body:{appendChild(n){nodes.set(n.id,n);}}};
  const ctx=vm.createContext({document,console,structuredClone,URLSearchParams,confirm:()=>true,crypto:{randomUUID:()=>`test-${++nextId}`},setTimeout(){},setInterval(){},lucide:{createIcons(){}},Chart:class{constructor(el,config){charts.set(el.id,JSON.parse(JSON.stringify(config.data,(key,value)=>key==='backgroundColor'||key==='borderRadius'?undefined:value)));}destroy(){}},fetch:async(url,opts)=>{
    const method=opts.method, data=opts.body?JSON.parse(opts.body):undefined;
    if (url.startsWith('/api/projects/history?')) {
      assert.ok(m04);assert.equal(method,'GET');historyReads.push(url);
      assert.equal(url,'/api/projects/history?id=p1');
      return {ok:true,status:200,json:async()=>({entries:[],legacyPreviousWeekInteractions:'2/5',nextBefore:null})};
    }
    if (url === '/api/weeks/close') {
      assert.ok(m04);assert.equal(method,'POST');calls.push('CLOSE');
      assert.deepEqual(data,{weekStart:'2026-12-07',projects:[{id:'p1',version:rows.get('p1').version}]});
      const old=rows.get('p1').project;
      const project={...old,previousWeekInteractions:`${old.weekdayLogs.filter(d=>d.done).length}/5`,weekdayLogs:old.weekdayLogs.map(d=>({...d,done:false,confirmed:false}))};
      const row={project,version:String(++version)};rows.set(project.id,row);
      return {ok:true,status:200,json:async()=>structuredClone({weekStart:'2026-12-07',weekEnd:'2026-12-11',rows:[row]})};
    }
    assert.equal(url,'/api/projects');if(m04)assert.notEqual(method,'PATCH','legacy reset must not be sent');calls.push(method);
    if(failedMethod===method){failedMethod=null;return {ok:false,json:async()=>({error:'Falha simulada'})};}
    let out;
    const update=(project,expected)=>{assert.equal(rows.get(project.id).version,expected); const v=String(++version);rows.set(project.id,{project,version:v});return v;};
    if(method==='GET')out=Array.from(rows.values());
    else if(method==='POST'){assert(!rows.has(data.id));const v=String(++version);rows.set(data.id,{project:data,version:v});out={version:v};}
    else if(method==='PUT')out={version:update(data.project,data.version)};
    else if(method==='PATCH')out=data.map(({project,version})=>({id:project.id,version:update(project,version)}));
    else if(method==='DELETE'){assert.equal(rows.get(data.id).version,data.version);rows.delete(data.id);out={deleted:true};}
    else throw Error(method);
    return {ok:true,json:async()=>structuredClone(out)};
  }});ctx.window=ctx;
  const modules=new Map();
  function mod(file){file=path.resolve(file);if(!modules.has(file))modules.set(file,new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context:ctx,identifier:file}));return modules.get(file);}
  const main=mod(path.join(root,entry));
  await main.link((specifier,ref)=>{assert(specifier.startsWith('.'),'unexpected external dependency: '+specifier);return mod(path.resolve(path.dirname(ref.identifier),specifier));});await main.evaluate();
  const app=ctx.App;
  const snap=label=>snapshots.push({label,kpis:Array.from(nodes).filter(([id])=>id.startsWith('kpi-')||id.startsWith('count-')).map(([id,n])=>[id,n.textContent]),rows:structuredClone(Array.from(rows.values())),charts:Array.from(charts)});
  await app.init();
  assert.equal(String(nodes.get('kpi-active-projects').textContent),'1');
  assert.equal(String(nodes.get('kpi-archived-projects').textContent),'1');snap('load');
  await app.toggleCheck('p1',0);await app.toggleConfirm('p1',0);await app.updateField('p1','priority','Baixa');
  app.openDrawer('p1');nodes.get('drawer-progress-slider').value='75';await app._closeDrawer();
  assert.equal(rows.get('p1').project.percent,75);snap('edit');
  failedMethod='PUT';await app.updateField('p1','priority','Alta');assert.equal(rows.get('p1').project.priority,'Baixa');snap('write-failure');
  await app.resetWeek();
  if(m04){
    assert.equal(nodes.get('week-close-dialog').open,true);
    nodes.get('week-close-start').value='2026-12-07';await nodes.get('week-close-start').fire('input');
    nodes.get('week-close-confirm').checked=true;await nodes.get('week-close-confirm').fire('change');
    await nodes.get('week-close-form').fire('submit');
    assert.equal(nodes.get('week-close-dialog').open,false);
  }
  assert.equal(rows.get('p1').project.previousWeekInteractions,'1/5');snap('reset');
  nodes.get('input-quick-add-active').value='Novo teste';await nodes.get('btn-quick-add-active').fire('click');
  assert.equal(rows.size,3);snap('create');
  app._currentTab='graficos';app.render();snap('charts');
  for(const id of [...rows.keys()])await app.deleteProject(id,false);
  assert.equal(rows.size,0);snap('empty');await app._refresh();assert.equal(String(nodes.get('kpi-active-projects').textContent),'0');snap('refresh-empty');
  return {calls,snapshots,historyReads};
}
const [reference,candidate,candidateEntry='src/main.js']=process.argv.slice(2);
const baseline=await exercise(reference,'assets/index-DEImWslT.js');
console.log('REFERENCE: 8 scenarios passed');
const actual=await exercise(candidate,candidateEntry,true);
assert.deepEqual(actual.snapshots,baseline.snapshots,'all eight scenario results must remain equal');
assert.deepEqual(actual.historyReads,['/api/projects/history?id=p1']);
assert.equal(actual.calls.filter(method=>method==='CLOSE').length,1);
assert.equal(actual.calls.filter(method=>method==='PATCH').length,0);
assert.deepEqual(actual.calls.map(method=>method==='CLOSE'?'PATCH':method),baseline.calls,
  'only the intentional close endpoint may differ');
console.log('PARITY: 8 scenarios; same project metadata, KPIs and chart data; only intended close endpoint and history GET differ');
