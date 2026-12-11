import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Browser globals and the HTTP server are simulated. The app and its data logic are real.
async function exercise(root, entry) {
  const calls = [], snapshots = [], charts = new Map();
  const p = {id:'p1',name:'Projeto teste',priority:'Alta',type:'Normal',sector:'Interno',responsibleName:'Ana Teste',responsibleRole:'Analista',responsibleInitials:'AT',start:'01/12/2026',end:'31/12/2026',percent:40,status:'Em Andamento',stage:'Planejamento',impediments:'',sharepointLink:'',previousWeekInteractions:'2/5',weekdayLogs:['SEG','TER','QUA','QUI','SEX'].map(day=>({day,done:false,confirmed:false})),isArchived:false};
  const q = {...structuredClone(p),id:'p2',name:'Projeto arquivado',sector:'Externo',isArchived:true,percent:100,status:'Concluído'};
  const rows = new Map([p,q].map(project=>[project.id,{project,version:'1'}]));
  let version=1, nextId=0, failedMethod=null;
  const nodes=new Map();
  function node(id='') {
    const listeners={};
    return {id,textContent:'',innerHTML:'',value:'',style:{},dataset:{},children:[],relList:{supports:()=>true},classList:{add(){},remove(){},toggle(){}},setAttribute(){},getAttribute(){return 'true';},querySelectorAll(){return [];},addEventListener(type,fn){listeners[type]=fn;},async fire(type){return listeners[type]?.({preventDefault(){}});},appendChild(child){this.children.push(child);},reset(){}};
  }
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
  for (const [,id] of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(id,node(id));
  const document={hidden:false,createElement:()=>node(),getElementById:id=>nodes.get(id)??null,querySelectorAll:()=>[],addEventListener(){},body:{appendChild(n){nodes.set(n.id,n);}}};
  const ctx=vm.createContext({document,console,structuredClone,confirm:()=>true,crypto:{randomUUID:()=>`test-${++nextId}`},setTimeout(){},setInterval(){},lucide:{createIcons(){}},Chart:class{constructor(el,config){charts.set(el.id,JSON.parse(JSON.stringify(config.data)));}destroy(){}},fetch:async(url,opts)=>{
    assert.equal(url,'/api/projects'); const method=opts.method; calls.push(method);
    if(failedMethod===method){failedMethod=null;return {ok:false,json:async()=>({error:'Falha simulada'})};}
    const data=opts.body?JSON.parse(opts.body):undefined;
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
  await app.resetWeek();assert.equal(rows.get('p1').project.previousWeekInteractions,'1/5');snap('reset');
  nodes.get('input-quick-add-active').value='Novo teste';await nodes.get('btn-quick-add-active').fire('click');
  assert.equal(rows.size,3);snap('create');
  app._currentTab='graficos';app.render();snap('charts');
  for(const id of [...rows.keys()])await app.deleteProject(id,false);
  assert.equal(rows.size,0);snap('empty');await app._refresh();assert.equal(String(nodes.get('kpi-active-projects').textContent),'0');snap('refresh-empty');
  return {calls,snapshots};
}
const [reference,candidate,candidateEntry='src/main.js']=process.argv.slice(2);
const baseline=await exercise(reference,'assets/index-DEImWslT.js');
console.log('REFERENCE: 8 scenarios passed');
const actual=await exercise(candidate,candidateEntry);
assert.deepEqual(actual,baseline);
console.log('PARITY: 8 scenarios; same API requests, metadata, KPIs and chart data');
