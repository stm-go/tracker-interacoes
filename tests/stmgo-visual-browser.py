"""Offline Chromium acceptance for M06. Run with optional Playwright/Chromium.
The application HTML/CSS/JS and logo are real; API, icon and Chart.js CDN are simulated.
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
    source = re.sub(r"(from\s+['\"])(\.[^'\"]+)(['\"])", lambda m: m[1]+module_url((path.parent/m[2]).resolve())+m[3], source)
    return 'data:text/javascript;base64,'+b64encode(source.encode()).decode()

html = (ROOT/'index.html').read_text(encoding='utf-8')
html = re.sub(r'<script\b[^>]*>.*?</script>', '', html, flags=re.S)
html = re.sub(r'<link\b[^>]*>', '', html)
html = html.replace('</head>', '<style>'+(ROOT/'style.css').read_text(encoding='utf-8')+'</style></head>')
project = dict(id='m06-test',name='Projeto piloto',priority='Alta',type='Normal',sector='Interno',responsibleName='Ana',responsibleRole='Analista',responsibleInitials='A',start='01/12/2026',end='31/12/2026',percent=65,status='Em Andamento',stage='Primeira linha\nSegunda linha',impediments='Aguardando retorno\n'+'x'*300,sharepointLink='',previousWeekInteractions='2/5',weekdayLogs=[dict(day=d,done=i<2,confirmed=i==0) for i,d in enumerate(['SEG','TER','QUA','QUI','SEX'])],isArchived=False)
checks=[]
count=0
def check(condition,name):
    global count
    count+=1
    print(('OK: ' if condition else 'FAIL: ')+name)
    if not condition: checks.append(name)

with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1440,'height':1000})
    # Embed the exact local logo for the offline DOM test.
    logo_file=ROOT/'public/logo-stmgo-dark.webp'
    test_html=html.replace('/logo-stmgo-dark.webp','data:image/webp;base64,'+b64encode(logo_file.read_bytes()).decode()) if logo_file.is_file() else html
    page.set_content(test_html)
    page.set_default_timeout(5000)
    page.evaluate('''project=>{window.fixture=project;window.charts={};window.lucide={createIcons(){}};window.Chart=class {constructor(el,config){window.charts[el.id]=config.data}destroy(){}};window.fetch=async(url,opts={})=>({ok:true,status:200,json:async()=>url.startsWith('/api/projects/history?')?{entries:[],legacyPreviousWeekInteractions:'2/5',nextBefore:null}:[{project,version:'1'}]});}''',project)
    page.evaluate('async url=>{await import(url);await App.init()}',module_url(ROOT/'src/main.js'))
    page.wait_for_timeout(250)
    check(page.locator('.app-header h1').text_content()=='Tracker de Interações','app has correct institutional title')
    check(page.locator('.table-tip-banner').count()==0,'obsolete tips are removed')
    sidebar=page.locator('.stmgo-sidebar')
    check(sidebar.count()==1,'institutional sidebar exists')
    if sidebar.count():
        check(sidebar.evaluate('e=>getComputedStyle(e).backgroundColor')=='rgb(7, 34, 73)','official navy sidebar')
        logo=sidebar.locator('img[alt="STMGO"]')
        check(logo.count()==1 and logo.evaluate('e=>e.complete&&e.naturalWidth>0'),'supplied logo loads from local asset')
        if logo.count():
            check(logo.evaluate('e=>getComputedStyle(e).backgroundColor')=='rgba(0, 0, 0, 0)' and logo.evaluate('e=>getComputedStyle(e.parentElement).backgroundColor')=='rgba(0, 0, 0, 0)','no white logo panel')
        check(sidebar.evaluate('e=>getComputedStyle(e).position')=='fixed','desktop sidebar remains fixed')
        check(sidebar.evaluate('e=>e.getBoundingClientRect().right')<=page.locator('.app-header').evaluate('e=>e.getBoundingClientRect().left'),'sidebar does not cover header')
    check(page.locator('.kpi-card').first.evaluate('e=>getComputedStyle(e).borderTopLeftRadius')=='0px','square KPI panels')
    check(page.locator('.chart-card').first.evaluate('e=>getComputedStyle(e).borderTopLeftRadius')=='0px','square chart panels')
    check(page.locator('#kpi-active-projects').text_content()=='1','active count retained')
    check(page.locator('#kpi-interactions').text_content()=='2','interaction count retained')
    check(page.locator('#kpi-replies').text_content()=='1','response count retained')
    check(page.evaluate('window.charts["chart-status-distribution"].datasets[0].backgroundColor[0]')=='#9f0066','status chart uses institutional magenta')
    check(page.evaluate('window.charts["chart-daily-volume"].datasets[1].backgroundColor')=='#9f0066','responses use magenta')
    for width in [1440,1024,360]:
        page.set_viewport_size({'width':width,'height':850})
        for tab in ['dashboard','graficos','projetos','arquivados']:
            page.locator(f'.tab-btn[data-tab="{tab}"]').click()
            check(page.locator(f'#tab-{tab}').is_visible() and page.locator('.tab-content.active').count()==1,f'{width}px: {tab} navigation')
        check(page.evaluate('document.documentElement.scrollWidth <= innerWidth+2'),f'{width}px: no page-wide horizontal overflow')
        page.locator('.tab-btn[data-tab="projetos"]').click()
        page.evaluate('App.openDrawer("m06-test")')
        page.wait_for_timeout(350)
        check(page.locator('#project-drawer').evaluate('e=>{let r=e.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1}'),f'{width}px: drawer stays in viewport')
        check(page.locator('#drawer-current-stage').input_value()==project['stage'],f'{width}px: full stage in drawer')
        check(page.locator('#drawer-impediments').input_value()==project['impediments'],f'{width}px: full impediments in drawer')
        page.locator('#btn-close-drawer').click()
        page.wait_for_timeout(300)
        page.locator('#btn-open-modal-active').click()
        check(page.locator('#new-project-modal').evaluate('e=>e.classList.contains("open")'),f'{width}px: create dialog opens')
        page.locator('#btn-close-modal').click()
        page.wait_for_timeout(300)
    page.emulate_media(media='print')
    check(not sidebar.count() or sidebar.evaluate('e=>getComputedStyle(e).display')=='none','sidebar excluded from print')
    page.emulate_media(media='screen')
    browser.close()
if checks: raise SystemExit(f'{len(checks)}/{count} failures: '+', '.join(checks))
print(f'M06 CHROMIUM: {count}/{count} checks passed')
