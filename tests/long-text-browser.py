"""Offline Chromium layout and persistence regression (optional Playwright, no app deps).
Run: python tests/long-text-browser.py
Real DOM/CSS/JS; only HTTP and chart/icon boundaries are simulated.
"""
from pathlib import Path
from functools import lru_cache
from base64 import b64encode
import os
import re
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

@lru_cache(None)
def module_url(path):
    source = path.read_text(encoding='utf-8')
    source = re.sub(r"(from\s+['\"])(\.[^'\"]+)(['\"])",
                    lambda m: m[1] + module_url((path.parent / m[2]).resolve()) + m[3], source)
    return 'data:text/javascript;base64,' + b64encode(source.encode()).decode()

html = (ROOT / 'index.html').read_text(encoding='utf-8')
html = re.sub(r'<script\b[^>]*>.*?</script>', '', html, flags=re.S)
html = re.sub(r'<link\b[^>]*>', '', html)
html = html.replace('</head>', '<style>' + (ROOT / 'style.css').read_text(encoding='utf-8') + '</style></head>')
project = dict(id='m10-test',name='Projeto ficticio M10',priority='Alta',type='Normal',sector='Interno',
               responsibleName='Teste',responsibleRole='Analista',responsibleInitials='T',
               start='01/12/2026',end='31/12/2026',percent=30,status='Em Andamento',stage='Etapa inicial',
               impediments='Impedimento inicial',sharepointLink='',previousWeekInteractions='0/5',
               weekdayLogs=[dict(day=d,done=False,confirmed=False) for d in ['SEG','TER','QUA','QUI','SEX']],isArchived=False)
long_stage = ('Etapa de desenvolvimento e homologacao.\n' * 15) + 'Z'*500 + '\nFINAL DA ETAPA <em>literal</em> & fim.'
long_imp = ('Impedimento com detalhes e quebras de linha.\n' * 20) + 'X'*500 + '\nTexto "literal" <em>sem HTML</em> & fim.'
checks = []

def check(condition, name):
    if not condition:
        checks.append(name)
        print('FAIL:',name)
    else:
        print('OK:',name)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    page = browser.new_page(viewport={'width':1280,'height':800})
    page.set_content(html)
    page.evaluate('''project => {
      window.fixture = structuredClone(project); window.revision = 1; window.failWrite = false;
      window.lucide={createIcons(){}}; window.Chart=class {destroy(){}};
      window.fetch=async (url,opts={})=>{
        if(url.startsWith('/api/projects/history?'))return {ok:true,status:200,json:async()=>({entries:[],legacyPreviousWeekInteractions:'0/5',nextBefore:null})};
        if(opts.method==='PUT'){
          if(window.failWrite)throw new TypeError('Offline fixture');
          const data=JSON.parse(opts.body);window.fixture=structuredClone(data.project);window.revision++;
          return {ok:true,status:200,json:async()=>({version:String(window.revision)})};
        }
        return {ok:true,status:200,json:async()=>structuredClone(window.tableFixtures || [{project:window.fixture,version:String(window.revision)}])};
      };
    }''', project)
    page.evaluate('async url=>{await import(url);await App.init();App.openDrawer("m10-test")}',module_url(ROOT/'src/main.js'))
    page.wait_for_timeout(350)
    stage=page.locator('#drawer-current-stage'); imp=page.locator('#drawer-impediments')
    check(stage.evaluate('e=>e.tagName')=='TEXTAREA','stage supports multiline editing')
    # Use native DOM value setters even on the old single-line input, so later assertions still run in RED.
    stage.fill(long_stage); imp.fill(long_imp)
    page.wait_for_timeout(200)
    check(stage.input_value()==long_stage,'stage preserves every newline')
    check(imp.input_value()==long_imp,'impediments preserve complete value')
    for width in [1280,360]:
        page.set_viewport_size({'width':width,'height':800});page.wait_for_timeout(200)
        for name,field in [('stage',stage),('impediments',imp)]:
            data=field.evaluate('''e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),section=e.closest('.drawer-section').getBoundingClientRect(),next=e.closest('.drawer-section').nextElementSibling.getBoundingClientRect();return {resize:s.resize,overflow:s.overflowY,width:r.width,height:r.height,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth,right:r.right,sectionRight:section.right,bottom:r.bottom,nextTop:next.top,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight}}''')
            check(data['resize']=='vertical' and data['overflow'] in ('auto','scroll'),f'{width}px {name} vertical resize and scrolling')
            check(80<=data['height']<=321 and data['bottom']<=data['nextTop']+1,f'{width}px {name} bounded and no overlap')
            check(data['right']<=data['sectionRight']+1 and data['scrollWidth']<=data['clientWidth']+1,f'{width}px {name} wraps within section')
            field.evaluate('e=>{e.scrollTop=e.scrollHeight}')
            check(field.evaluate('e=>e.scrollHeight-e.clientHeight-e.scrollTop')<=2,f'{width}px {name} end reachable')
    page.evaluate('App.toggleCheck("m10-test",0)')
    check(stage.input_value()==long_stage and imp.input_value()==long_imp,'interaction preserves draft')
    page.evaluate('window.failWrite=true;');page.evaluate('App._closeDrawer()')
    check(stage.input_value()==long_stage and imp.input_value()==long_imp and page.evaluate('App._drawerProjectId')=='m10-test','failed write preserves draft and drawer')
    page.evaluate('window.failWrite=false;');page.evaluate('App._closeDrawer()')
    saved=page.evaluate('window.fixture')
    check(saved['stage']==long_stage and saved['impediments']==long_imp and saved['weekdayLogs'][0]['done'],'successful save preserves full text and interaction')
    page.evaluate('App.openDrawer("m10-test")')
    check(stage.input_value()==long_stage and imp.input_value()==long_imp,'reopen shows complete saved text')
    check(page.locator('.td-impediments.has-block').first.text_content()==long_imp,'table preview renders literal text')
    check(page.locator('.td-impediments.has-block').first.get_attribute('title')==long_imp,'table tooltip contains full text')
    check(page.locator('.imp-text').first.text_content()==long_imp,'dashboard renders literal text')
    check(page.locator('.imp-text em').count()==0,'dashboard does not interpret markup')
    check(page.locator('.td-impediments.has-block').first.evaluate('e=>getComputedStyle(e).display')=='block','table preview width applies to block')
    page.evaluate('''window.print=()=>{window.printed=[...document.querySelectorAll('#project-print-report p')].map(e=>e.textContent)}''')
    page.evaluate('App.exportProjectPrint()')
    printed=page.evaluate('window.printed || []')
    check(long_stage in printed and long_imp in printed,'individual report includes full stage and impediments')
    page.emulate_media(media='print')
    check(page.locator('.td-impediments.has-block').first.evaluate('e=>getComputedStyle(e).whiteSpace')=='pre-wrap','general print wraps the full impediment')
    page.emulate_media(media='screen')
    stage.fill('Curta');imp.fill('Curto');page.wait_for_timeout(200)
    check(stage.evaluate('e=>e.scrollHeight<=e.clientHeight+2') and imp.evaluate('e=>e.scrollHeight<=e.clientHeight+2'),'short text fits after reducing content')
    page.set_viewport_size({'width':1280,'height':800});page.wait_for_timeout(200)
    for name,field in [('stage',stage),('impediments',imp)]:
        field.scroll_into_view_if_needed()
        box=field.bounding_box()
        x,y=box['x']+box['width']-5,box['y']+box['height']-5
        page.mouse.move(x,y);page.mouse.down();page.mouse.move(x,y+65,steps=8);page.mouse.up()
        check(field.bounding_box()['height']>=box['height']+35,f'{name} can be resized with mouse')
    # Emulate a browser without field-sizing; rows and internal scrolling remain usable.
    page.add_style_tag(content='#drawer-current-stage,#drawer-impediments{field-sizing:fixed!important}')
    stage.fill(long_stage);imp.fill(long_imp)
    check(stage.input_value()==long_stage and imp.input_value()==long_imp,'native fallback preserves full values')
    for name,field in [('stage',stage),('impediments',imp)]:
        field.evaluate('e=>{e.scrollTop=e.scrollHeight}')
        check(field.evaluate('e=>e.scrollHeight-e.clientHeight-e.scrollTop')<=2,f'{name} fallback end reachable')
    # Four actual project tables: exercise all fifteen columns, including
    # priority/type, weekdays, historical count, actions and empty states.
    page.evaluate("""async url=>{
      const {State}=await import(url);
      App._drawerProjectId=null;
      document.querySelectorAll('.project-drawer,.drawer-overlay').forEach(e=>e.classList.remove('open','active'));
      const fixtures=[];
      for(const archived of [false,true])for(const sector of ['Interno','Externo']){
        const q=structuredClone(window.fixture);
        Object.assign(q,{id:`${sector}-${archived}`,name:`Projeto ${sector}`,priority:'Alta',type:'Super Rápido',sector,isArchived:archived,previousWeekInteractions:'1/5'});
        q.weekdayLogs.forEach((day,i)=>{day.done=i<3;day.confirmed=i===1});
        fixtures.push({project:q,version:'10'});
      }
      window.tableFixtures=fixtures; State.replace(fixtures);App.render();
    }""",module_url(ROOT/'src/state.js'))
    for width in [1600,1280,768,360]:
        page.set_viewport_size({'width':width,'height':800})
        for tab,kind in [('projetos','active'),('arquivados','archived')]:
            page.evaluate("tab=>document.querySelector(`.tab-btn[data-tab=${tab}]`).click()",tab)
            for sector in ['internos','externos']:
                table=page.locator(f'#{kind}-{sector}-body').locator('..')
                facts=table.evaluate("""t=>{
                    const head=[...t.tHead.rows[0].cells];
                    const headers=head.flatMap(h=>h.colSpan===5?[...t.tHead.rows[1].cells]:[h]);
                    const cells=[...t.tBodies[0].rows[0].cells];
                    const textInfo=el=>{
                      if(!el)return null;
                      const s=getComputedStyle(el),r=el.getBoundingClientRect(),cell=el.closest('td').getBoundingClientRect();
                      const range=document.createRange();range.selectNodeContents(el);
                      const lines=[...range.getClientRects()];
                      return {text:el.textContent,wrap:s.whiteSpace,wordWrap:s.overflowWrap,ellipsis:s.textOverflow,
                        complete:el.scrollHeight<=el.clientHeight+2&&el.scrollWidth<=el.clientWidth+2&&lines.every(l=>l.right<=cell.right+1&&l.left>=cell.left-1&&l.bottom<=r.bottom+2),
                        multiline:lines.some(l=>l.top>lines[0].top+5),html:el.querySelectorAll('em').length};
                    };
                    const stage=textInfo(t.querySelector('.td-stage'));
                    const impediment=textInfo(t.querySelector('.td-impediments.has-block'));
                    const r=e=>e.getBoundingClientRect();
                    const align=headers.length===cells.length&&cells.every((c,i)=>r(c).width>0&&r(headers[i]).width>0&&Math.abs(r(c).left-r(headers[i]).left)<1.5&&Math.abs(r(c).right-r(headers[i]).right)<1.5);
                    const wrap=t.parentElement;wrap.scrollLeft=wrap.scrollWidth;
                    const reachable=r(cells.at(-1)).right<=r(wrap).right+1;
                    return {headers:headers.map(h=>h.textContent.trim()),align,reachable,previous:cells.at(-2).textContent.trim(),count:cells.length,stage,impediment,scrollable:wrap.scrollWidth<=wrap.clientWidth+1||getComputedStyle(wrap).overflowX==='auto'};
                }""")
                label=f'{width}px {kind}/{sector}'
                check(facts['headers']==['PROJETO','PRIORIDADE / TIPO','RESPONSÁVEL','DATAS','PROGRESSO','STATUS','ETAPA ATUAL','IMPEDIMENTOS','SEG','TER','QUA','QUI','SEX','SEM. ANT.','AÇÕES'],label+' complete ordered headers')
                check(facts['count']==15 and facts['align'],label+' header/body alignment')
                check(facts['previous']=='1/5',label+' previous count independent of three current interactions')
                check(facts['scrollable'] and facts['reachable'],label+' all columns accessible')
                for field,expected in [('stage',long_stage),('impediment',long_imp)]:
                    info=facts[field]
                    check(info is not None and info['text']==expected and info['html']==0,label+' '+field+' full literal text')
                    check(info is not None and info['wrap']=='pre-wrap' and info['wordWrap']=='anywhere' and info['ellipsis']!='ellipsis' and info['complete'] and info['multiline'],label+' '+field+' wraps and grows without clipping')
    # Empty legacy text and empty table states must not shift later columns.
    for kind in ['active','archived']:
        for sector in ['internos','externos']:
            body=f'{kind}-{sector}-body'
            page.evaluate("body=>App._renderRows([{...window.fixture,stage:'  ',impediments:''}],body,body.startsWith('archived'))",body)
            table=page.locator('#'+body)
            check(table.locator('.td-stage').count()==1 and table.locator('.td-stage').first.text_content()=='—',body+' blank stage is neutral')
            check(table.locator('.td-impediments.no-block').first.text_content()=='Nenhum Impedimento',body+' empty impediments remain neutral')
            page.evaluate('body=>App._renderRows([],body,body.startsWith("archived"))',body)
            check(table.locator('td').get_attribute('colspan')=='15',body+' empty row spans all columns')
    browser.close()
if checks:
    raise SystemExit(f'{len(checks)} failed: '+', '.join(checks))
print('M10 CHROMIUM VALIDADO')
