// Recovered from the running migrated frontend; top-level symbols restored.
// Existing behavior is deliberately preserved for the subsequent bug audit.
import { db } from './db.js';
import { State } from './state.js';
import { collectProjectHistory, renderProjectReport } from './project-print.js';
import { parseCalendarDate } from '../server/project-dates.mjs';
import { PROJECT_TYPES, PROJECT_SECTORS } from '../server/project-classification.mjs';
import { businessDate, weekPeriod } from '../server/week-calendar.mjs';
import { summarizeWeek, closedWeekTitle } from './week-summary.js';

const classificationFields = [
    ['project-type', 'type', PROJECT_TYPES],
    ['project-sector', 'sector', PROJECT_SECTORS],
];

// Project descriptions must remain literal, including attribute quotes.
function escapeProjectText(value) {
    const entities = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
    return String(value).replace(/[&<>"']/g, char => entities[char]);
}

function displayDay(iso) { return iso.split('-').reverse().join('/'); }
function businessMonday(today = businessDate(), lastCompleted = false) {
    const date = new Date(`${today}T00:00:00Z`);
    const weekday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - weekday - (lastCompleted && weekday < 5 ? 7 : 0));
    return date.toISOString().slice(0,10);
}
function equivalentJson(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b,key) && equivalentJson(a[key],b[key]));
}
function expectedReset(project) {
    return {...project, previousWeekInteractions: `${project.weekdayLogs.filter(log => log.done).length}/5`,
        weekdayLogs: project.weekdayLogs.map(log => ({...log,done:false,confirmed:false}))};
}


function mkWeekLogs(e = [!1, !1, !1, !1, !1]) { return [`SEG`, `TER`, `QUA`, `QUI`, `SEX`].map((t, n) => ({ day: t, done: e[n] || !1, confirmed: !1 })); }

function initials(e) { let t = e.trim().split(` `).filter(Boolean); return t.length === 0 ? `XX` : t.length === 1 ? t[0].substring(0, 2).toUpperCase() : (t[0][0] + t[t.length - 1][0]).toUpperCase(); }

function parseDate(value) {
    if (typeof value !== 'string') return null;
    // Older DD/MM entries retain their current-year display behavior only.
    const text = value.trim();
    const parts = parseCalendarDate(/^\d{1,2}\/\d{1,2}$/.test(text)
        ? `${text}/${String(new Date().getFullYear()).padStart(4, '0')}` : text);
    if (!parts) return null;
    const date = new Date(0);
    date.setFullYear(parts.year, parts.month - 1, parts.day);
    date.setHours(0, 0, 0, 0);
    return date;
}

var Charts = {}, CHART_FONT = `'Segoe UI', Arial, sans-serif`, THEME = { primary: `#072249`, accent: `#9f0066`, success: `#16a34a`, danger: `#ef4444`, gray: `#64748b`, warning: `#f97316`, grid: `#dce3ed`, text: `#5e6e84` };

function tooltipDefaults() { return { backgroundColor: `#072249`, titleFont: { family: CHART_FONT, size: 12 }, bodyFont: { family: CHART_FONT, size: 12 }, padding: 10, cornerRadius: 0 }; }

function barOpts(e = {}) { return { responsive: !0, maintainAspectRatio: !1, plugins: { legend: { display: !1 }, tooltip: tooltipDefaults() }, scales: { x: { grid: { color: THEME.grid, drawBorder: !1 }, ticks: { color: THEME.text, font: { family: CHART_FONT, size: 11 } }, ...e.x }, y: { grid: { color: THEME.grid, drawBorder: !1 }, ticks: { color: THEME.text, font: { family: CHART_FONT, size: 11 } }, ...e.y } } }; }

function destroyChart(e) { Charts[e] && (Charts[e].destroy(), delete Charts[e]); }

function getProjectColor(e) { if (e.status === `Parado` || e.status === `Inativo`)
    return THEME.gray; let t = parseDate(e.start); if (!t)
    return THEME.success; let n = (new Date - t) / (1e3 * 60 * 60 * 24); if (e.type === `Normal`) {
    if (n > 60 && e.percent < 50)
        return THEME.danger;
}
else if (n > 30 && e.percent < 50)
    return THEME.danger; return THEME.success; }

window.App = {
    _drawerProjectId: null,
    _activeFilters: { priority: ``, type: ``, status: ``, sector: ``, search: `` },
    _archFilters: { priority: ``, sector: ``, search: `` },
    _currentTab: `dashboard`,
    async init() { this._bindTabs(), this._bindFilters(), this._bindQuickAdd(), this._bindModal(), this._bindDrawer(), this._bindCollapsibles(), this._bindResetWeek(), lucide.createIcons(), this.render(), await this._refresh(), setInterval(() => void this._refresh(), 1e4); },
    _showLoadStatus(message, kind = 'error') {
        const banner = document.getElementById('app-load-status');
        if (!banner) return;
        banner.hidden = !message;
        banner.textContent = message || '';
        banner.dataset.kind = kind;
        banner.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    },
    async _refresh() {
        if (this._reading || this._writing || this._drawerProjectId || this._weekClose || document.hidden) return;
        this._reading = true;
        const revision = this._writeRevision;
        try {
            const rows = await db.loadProjects();
            if (revision !== this._writeRevision || this._drawerProjectId || this._weekClose) return;
            if (State.replace(rows)) this.render();
            this._hasLoaded = true;
            this._loadFailed = false;
            this._showLoadStatus('');
        } catch (error) {
            if (revision !== this._writeRevision) return;
            this._showLoadStatus(this._hasLoaded
                ? 'Não foi possível atualizar os projetos. Exibindo os últimos dados confirmados.'
                : 'Não foi possível carregar os projetos. Verifique a conexão. Os indicadores ainda não foram confirmados.');
            this._loadFailed = true;
        } finally {
            this._reading = false;
        }
    },
    async _write(action) {
        if (this._writing) {
            this._toast('Aguarde a gravação em andamento e tente novamente.', 'warning');
            return false;
        }
        this._writing = true;
        this._writeRevision = (this._writeRevision || 0) + 1;
        this._toast('Salvando alterações...', 'info');
        try {
            await action();
            this._toast('Alterações salvas.', 'success');
            return true;
        } catch (error) {
            this._toast(error.message, error.status === 409 ? 'warning' : 'error');
            return false;
        } finally {
            this._writing = false;
        }
    },
    render() { this._renderKPIs(), this._renderAlerts(), this._renderTables(), this._renderCharts(), this._renderDashboardImpediments(), lucide.createIcons(); },
    _renderKPIs() { let e = State.activeProjects, t = State.archivedProjects, r = 0, i = 0; e.forEach(e => { e.weekdayLogs.forEach(e => { e.done && r++, e.confirmed && i++; }); }); let a = r > 0 ? Math.round(i / r * 100) : 0; document.getElementById(`kpi-active-projects`).textContent = e.length, document.getElementById(`kpi-archived-projects`).textContent = t.length, document.getElementById(`kpi-interactions`).textContent = r, document.getElementById(`kpi-replies`).textContent = i, document.getElementById(`kpi-rate`).textContent = a + `%`; },
    _renderAlerts() { let e = new Date; e.setHours(0, 0, 0, 0); let t = [], r = []; State.activeProjects.forEach(n => { let i = parseDate(n.end); i && i < e && n.status !== `Concluído` && t.push(n), n.weekdayLogs.some(e => e.done) || r.push(n); }), this._setAlertDOM(`alert-overdue-count`, `alert-overdue-list`, t), this._setAlertDOM(`alert-noint-count`, `alert-noint-list`, r); let i = document.getElementById(`alert-overdue-count2`), o = document.getElementById(`alert-noint-count2`); i && (i.textContent = t.length), o && (o.textContent = r.length); },
    _setAlertDOM(e, t, n) { let r = document.getElementById(e), i = document.getElementById(t); r && (r.textContent = n.length), i && (i.innerHTML = n.map(e => `<a onclick="App.openDrawer('${e.id}')">• ${e.name}</a>`).join(``)); },
    _renderTables() { let e = this._activeFilters, t = State.activeProjects.filter(t => { if (e.priority && t.priority !== e.priority || e.type && t.type !== e.type || e.status && t.status !== e.status || e.sector && t.sector !== e.sector)
    return !1; if (e.search) {
    let n = e.search.toLowerCase();
    if (!t.name.toLowerCase().includes(n) && !t.responsibleName.toLowerCase().includes(n))
        return !1;
} return !0; }), r = t.filter(e => e.sector === `Interno`), i = t.filter(e => e.sector === `Externo`); document.getElementById(`count-internos-active`).textContent = r.length, document.getElementById(`count-externos-active`).textContent = i.length, this._renderRows(r, `active-internos-body`, !1), this._renderRows(i, `active-externos-body`, !1); let a = document.getElementById(`active-filters-tag`); a && (a.style.display = Object.values(e).some(e => e !== ``) ? `inline-flex` : `none`); let o = this._archFilters, s = State.archivedProjects.filter(e => { if (o.priority && e.priority !== o.priority || o.sector && e.sector !== o.sector)
    return !1; if (o.search) {
    let t = o.search.toLowerCase();
    if (!e.name.toLowerCase().includes(t) && !e.responsibleName.toLowerCase().includes(t))
        return !1;
} return !0; }), c = s.filter(e => e.sector === `Interno`), l = s.filter(e => e.sector === `Externo`); document.getElementById(`count-internos-archived`).textContent = c.length, document.getElementById(`count-externos-archived`).textContent = l.length, this._renderRows(c, `archived-internos-body`, !0), this._renderRows(l, `archived-externos-body`, !0); },
    _renderRows(e, t, n) {
    let r = document.getElementById(t);
    if (r) {
        if (r.innerHTML = ``, e.length === 0) {
            r.innerHTML = `<tr><td colspan="15" style="text-align:center;padding:22px;color:var(--color-text-muted);">Nenhum projeto encontrado.</td></tr>`;
            return;
        }
        e.forEach(e => {
            let t = document.createElement(`tr`), previousCount = typeof e.previousWeekInteractions === `string` && /^[0-5]\/5$/.test(e.previousWeekInteractions) ? e.previousWeekInteractions : `—`, a = e.type === `Rápido` ? `type-rapido` : e.type === `Super Rápido` ? `type-super` : ``, o = e.type === `Normal` ? `` : `<span class="project-type-badge ${a}">${e.type}</span>`, s = e.impediments && e.impediments.trim() !== `` && e.impediments.toLowerCase() !== `nenhum impedimento` ? `<span class="td-impediments has-block" title="${escapeProjectText(e.impediments)}">${escapeProjectText(e.impediments)}</span>` : `<span class="td-impediments no-block">Nenhum Impedimento</span>`, c = [`Em Andamento`, `Parado`, `Concluído`].map(t => `<option value="${t}"${e.status === t ? ` selected` : ``}>${t}</option>`).join(``), l = [`Alta`, `Média`, `Baixa`].map(t => `<option value="${t}"${e.priority === t ? ` selected` : ``}>${t}</option>`).join(``), u = e.sharepointLink ? `<button class="btn-row-action action-link" title="Abrir SharePoint" onclick="event.stopPropagation();window.open('${e.sharepointLink}','_blank')"><i data-lucide="external-link"></i></button>` : ``;
            t.innerHTML = `
                <td>
                    <div style="font-weight:600;font-size:.8125rem;">${e.name}</div>
                </td>
                <td>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <select class="inline-select" style="width:auto;padding:2px 4px;font-size:0.7rem;" onchange="App.updateField('${e.id}','priority',this.value)" onclick="event.stopPropagation()">
                            ${l}
                        </select>
                        ${o}
                    </div>
                </td>
                <td>
                    <div class="td-responsible">
                        <span class="responsible-badge">${e.responsibleInitials}</span>
                        <span style="font-size:.78rem;">${e.responsibleName}</span>
                    </div>
                </td>
                <td class="td-dates">
                    <div>Início: ${e.start}</div>
                    <div style="margin-top:3px;">Fim: ${e.end}</div>
                </td>
                <td>
                    <div class="progress-bar-container">
                        <div class="progress-bar-track">
                            <div class="progress-bar-fill" style="width:${e.percent}%; background:${getProjectColor(e)};"></div>
                        </div>
                        <span style="font-size:.75rem;font-weight:700;min-width:30px;">${e.percent}%</span>
                    </div>
                </td>
                <td>
                    <select class="inline-select" onchange="App.updateField('${e.id}','status',this.value)" onclick="event.stopPropagation()">
                        ${c}
                    </select>
                </td>
                <td class="td-description"><span class="td-stage">${typeof e.stage === `string` && e.stage.trim() !== `` ? escapeProjectText(e.stage) : `—`}</span></td>
                <td class="td-description">${s}</td>
                ${e.weekdayLogs.map((t, n) => `
                    <td class="checkbox-cell">
                        <div class="week-checkbox-wrapper">
                            <div class="custom-checkbox ${t.done ? `checked` : ``}"
                                 onclick="event.stopPropagation();App.toggleCheck('${e.id}',${n})"></div>
                            <span class="response-badge-mini ${t.confirmed ? `active` : ``}"
                                  onclick="event.stopPropagation();App.toggleConfirm('${e.id}',${n})">R</span>
                        </div>
                    </td>
                `).join(``)}
                <td style="font-weight:600;text-align:center;font-size:.78rem;">${previousCount}</td>
                <td>
                    <div class="action-buttons-group">
                        <button class="btn-row-action action-details" title="Detalhes" onclick="event.stopPropagation();App.openDrawer('${e.id}')">
                            <i data-lucide="file-text"></i>
                        </button>
                        ${u}
                        <button type="button" class="btn-row-action action-archive" data-archive-toggle title="${n ? `Restaurar projeto` : `Arquivar projeto`}" aria-label="${n ? `Restaurar projeto` : `Arquivar projeto`}">
                            <i data-lucide="${n ? `archive-restore` : `archive`}"></i>
                        </button>
                        <button class="btn-row-action action-delete" title="Excluir" onclick="event.stopPropagation();App.deleteProject('${e.id}',${n})">
                            <i data-lucide="trash-2"></i>
                        </button>
                    </div>
                </td>`;
            t.style.cursor = `pointer`;
            t.addEventListener(`click`, event => {
                if (event.target?.closest?.('[data-archive-toggle]')) {
                    return App.setArchived(e.id, !n);
                }
                App.openDrawer(e.id);
            });
            r.appendChild(t);
        });
    }
},
    _renderDashboardImpediments() {
    let e = document.getElementById(`dashboard-impediments-body`);
    if (!e)
        return;
    e.innerHTML = ``;
    let t = State.activeProjects.filter(e => e.impediments && e.impediments.trim() !== `` && e.impediments.toLowerCase() !== `nenhum impedimento`);
    if (t.length === 0) {
        e.innerHTML = `<tr><td style="padding:18px;text-align:center;color:var(--color-text-muted);">Nenhum impedimento crítico registrado.</td></tr>`;
        return;
    }
    t.forEach(t => {
        let n = t.priority === `Alta` ? `badge-alta` : t.priority === `Baixa` ? `badge-baixa` : `badge-media`, r = document.createElement(`tr`);
        r.style.cursor = `pointer`, r.innerHTML = `
                <td style="width:40%;">
                    <div class="imp-project-name">${t.name}</div>
                    <div class="imp-text">${escapeProjectText(t.impediments)}</div>
                </td>
                <td style="text-align:right;">
                    <span class="project-priority-badge ${n} imp-badge">${t.priority}</span>
                </td>`, r.addEventListener(`click`, () => App.openDrawer(t.id)), e.appendChild(r);
    });
},
    _renderCharts() { this._currentTab === `dashboard` ? this._drawDashboardCharts() : this._currentTab === `graficos` && this._drawGraficosCharts(); },
    _drawDashboardCharts() {
    let e = State.activeProjects, t = e.filter(e => e.status === `Em Andamento`).length, r = e.filter(e => e.status === `Parado`).length, i = e.filter(e => e.status === `Concluído`).length;
    destroyChart(`statusDist`);
    let a = document.getElementById(`chart-status-distribution`);
    a && (Charts.statusDist = new Chart(a, { type: `doughnut`, data: { labels: [`Em Andamento`, `Parado`, `Concluído`], datasets: [{ data: [t, r, i], backgroundColor: [THEME.accent, THEME.gray, THEME.success], borderWidth: 0, hoverOffset: 4 }] }, options: { responsive: !0, maintainAspectRatio: !1, cutout: `72%`, plugins: { legend: { display: !1 }, tooltip: tooltipDefaults() } } }), document.getElementById(`legend-status`).innerHTML = `
                <span class="legend-item"><span class="legend-color color-blue"></span> Em Andamento: ${t}</span>
                <span class="legend-item"><span class="legend-color color-gray"></span> Parado: ${r}</span>
                <span class="legend-item"><span class="legend-color color-green"></span> Concluído: ${i}</span>`);
    let s = e.filter(e => e.sector === `Interno`), f = e.filter(e => e.sector === `Externo`);
    destroyChart(`perfIO`);
    let p = document.getElementById(`chart-performance-io`);
    p && (Charts.perfIO = new Chart(p, { type: `bar`, data: { labels: [`Projetos Internos`, `Projetos Externos`], datasets: [{ label: `Total`, data: [s.length, f.length], backgroundColor: THEME.gray, barThickness: 16, borderRadius: 0 }, { label: `Em Andamento`, data: [s.filter(e => e.status === `Em Andamento`).length, f.filter(e => e.status === `Em Andamento`).length], backgroundColor: THEME.primary, barThickness: 16, borderRadius: 0 }, { label: `Concluídos`, data: [s.filter(e => e.status === `Concluído`).length, f.filter(e => e.status === `Concluído`).length], backgroundColor: THEME.success, barThickness: 16, borderRadius: 0 }] }, options: { ...barOpts({ x: { max: Math.max(10, e.length) } }), indexAxis: `y`, plugins: { legend: { display: !0, position: `bottom` }, tooltip: tooltipDefaults() } } }));
    let m = 0;
    e.forEach(e => { m += e.weekdayLogs.filter(e => e.done).length; });
    let h = 0;
    e.forEach(e => { h += parseInt((e.previousWeekInteractions || `0`).split(`/`)[0]) || 0; }), destroyChart(`interactions`);
    let g = document.getElementById(`chart-interactions-comparison`);
    g && (Charts.interactions = new Chart(g, { type: `bar`, data: { labels: [`Semana Atual`, `Semana Anterior`], datasets: [{ label: `Total de Interações`, data: [m, h], backgroundColor: THEME.primary, borderRadius: 0, barThickness: 50 }] }, options: { ...barOpts({ y: { max: Math.max(30, m + 5, h + 5) } }), plugins: { legend: { display: !0, position: `bottom` }, tooltip: tooltipDefaults() } } }));
    let _ = s.length ? Math.round(s.reduce((e, t) => e + t.percent, 0) / s.length) : 0, v = f.length ? Math.round(f.reduce((e, t) => e + t.percent, 0) / f.length) : 0;
    destroyChart(`avgComp`);
    let y = document.getElementById(`chart-avg-completion`);
    y && (Charts.avgComp = new Chart(y, { type: `bar`, data: { labels: [`Interno`, `Externo`], datasets: [{ label: `Conclusão %`, data: [_, v], backgroundColor: THEME.primary, borderRadius: 0, barThickness: 60 }] }, options: { ...barOpts({ y: { max: 100, ticks: { stepSize: 25 } } }), plugins: { legend: { display: !0, position: `bottom` }, tooltip: tooltipDefaults() } } }));
    let b = [`SEG`, `TER`, `QUA`, `QUI`, `SEX`], x = b.map((t, n) => e.reduce((e, t) => e + +!!t.weekdayLogs[n]?.done, 0)), S = b.map((t, n) => e.reduce((e, t) => e + +!!t.weekdayLogs[n]?.confirmed, 0));
    destroyChart(`dailyVol`);
    let C = document.getElementById(`chart-daily-volume`);
    C && (Charts.dailyVol = new Chart(C, { type: `bar`, data: { labels: b, datasets: [{ label: `Interações`, data: x, backgroundColor: THEME.primary, borderRadius: 0, barThickness: 18 }, { label: `Respostas`, data: S, backgroundColor: THEME.accent, borderRadius: 0, barThickness: 18 }] }, options: { ...barOpts({ y: { max: Math.max(10, ...x) + 1 } }), plugins: { legend: { display: !0, position: `bottom` }, tooltip: tooltipDefaults() } } }));
},
    _drawGraficosCharts() { let e = State.activeProjects, t = e.map(e => e.name.toUpperCase()), r = e.map(e => e.percent), i = e.map(e => getProjectColor(e)); destroyChart(`percentAll`); let a = document.getElementById(`chart-percent-completed`); a && (Charts.percentAll = new Chart(a, { type: `bar`, data: { labels: t, datasets: [{ data: r, backgroundColor: i, borderRadius: 0, barThickness: 16 }] }, options: barOpts({ x: { ticks: { font: { family: CHART_FONT, size: 8, weight: `600` }, maxRotation: 45, minRotation: 45 } }, y: { max: 100, ticks: { stepSize: 20 } } }) })); let c = e.filter(e => e.sector === `Interno`); destroyChart(`stmgo`); let p = document.getElementById(`chart-stmgo-progress`); p && (Charts.stmgo = new Chart(p, { type: `bar`, data: { labels: c.map(e => e.name.substring(0, 15).toUpperCase()), datasets: [{ data: c.map(e => e.percent), backgroundColor: c.map(e => getProjectColor(e)), borderRadius: 0, barThickness: 14 }] }, options: { ...barOpts({ x: { ticks: { font: { family: CHART_FONT, size: 8, weight: `600` }, maxRotation: 45, minRotation: 45 } }, y: { max: 100, ticks: { stepSize: 20 } } }), plugins: { legend: { display: !1 }, tooltip: { ...tooltipDefaults(), callbacks: { title: e => c[e[0].dataIndex]?.name || ``, label: e => `${e.raw}%` } } } } })); let m = e.filter(e => e.type === `Rápido` || e.type === `Super Rápido`), h = m.map(e => getProjectColor(e)); destroyChart(`lightning`); let g = document.getElementById(`chart-lightning-semaphore`); g && (Charts.lightning = new Chart(g, { type: `bar`, data: { labels: m.map(e => e.name.substring(0, 15).toUpperCase()), datasets: [{ data: m.map(e => e.percent), backgroundColor: h, borderRadius: 0, barThickness: 14 }] }, options: barOpts({ x: { ticks: { font: { family: CHART_FONT, size: 8, weight: `600` }, maxRotation: 45, minRotation: 45 } }, y: { max: 100, ticks: { stepSize: 20 } } }) })); },
    async toggleCheck(e, t) { let r = State.findById(e); if (!r)
    return; let i = structuredClone(r); if (i.weekdayLogs[t].done = !i.weekdayLogs[t].done, i.weekdayLogs[t].done || (i.weekdayLogs[t].confirmed = !1), !await this._write(() => State.saveProject(i))) {
    this.render();
    return;
} this.render(), this._drawerProjectId === e && this._fillDrawer(i, true); },
    async toggleConfirm(e, t) { let r = State.findById(e); if (!r)
    return; let i = structuredClone(r); if (!i.weekdayLogs[t].done) {
    this._toast(`Marque a interação antes de confirmar a resposta!`, `warning`);
    return;
} if (i.weekdayLogs[t].confirmed = !i.weekdayLogs[t].confirmed, !await this._write(() => State.saveProject(i))) {
    this.render();
    return;
} this.render(), this._drawerProjectId === e && this._fillDrawer(i, true), i.weekdayLogs[t].confirmed && this._toast(`Resposta confirmada para "${i.name}" na ${i.weekdayLogs[t].day}!`, `success`); },
    async updateField(e, t, r) { let i = State.findById(e); if (!i)
    return; let a = structuredClone(i); if (t === `percent` ? (a.percent = parseInt(r), a.percent === 100 && (a.status = `Concluído`)) : a[t] = r, !await this._write(() => State.saveProject(a))) {
    this.render();
    return;
} this.render(), this._drawerProjectId === e && this._fillDrawer(a, true); },
    async setArchived(id, archived) {
        const previous = State.findById(id);
        if (!previous || typeof archived !== 'boolean' || previous.isArchived === archived) return;
        // A row action must not discard an unsaved details form.
        if (this._drawerProjectId) {
            this._toast('Salve e feche os detalhes antes de arquivar ou restaurar.', 'warning');
            return;
        }
        const action = archived ? 'arquivar' : 'restaurar';
        if (!confirm(`Deseja realmente ${action} este projeto?`)) return;
        const project = structuredClone(previous);
        project.isArchived = archived;
        if (!await this._write(() => State.saveProject(project))) return;
        this.render();
        this._toast(archived ? 'Projeto arquivado com sucesso.' : 'Projeto restaurado com sucesso.', 'success');
    },
    async deleteProject(e, r) { confirm(`Deseja realmente excluir este projeto e todo o histórico semanal vinculado? Esta exclusão é definitiva. Para conservar as informações, arquive o projeto.`) && await this._write(async () => { await db.deleteProject(e, State.versions.get(e)), State.remove(e); }) && (this.render(), this._toast(`Projeto excluído com sucesso.`, `success`)); },
    resetWeek() {
        if (this._weekClose) return;
        if (this._drawerProjectId || document.getElementById('new-project-modal').classList.contains('open')) {
            this._toast('Salve e feche os detalhes ou o cadastro antes de encerrar a semana.', 'warning');
            return;
        }
        if (this._reading || this._writing || !this._hasLoaded || this._loadFailed) {
            this._toast('Atualize a página e aguarde a confirmação dos dados antes de encerrar.', 'warning');
            return;
        }
        if (!State.activeProjects.length) return;
        const today = businessDate();
        this._weekClose = {pending:false, projects: State.activeProjects.map(project => ({id:project.id,version:State.versions.get(project.id)})),
            original: new Map(State.activeProjects.map(project => [project.id,structuredClone(project)]))};
        const input = document.getElementById('week-close-start');
        input.value = businessMonday(today,true);
        input.max = businessMonday(today);
        document.getElementById('week-close-count').textContent = `${this._weekClose.projects.length} projeto(s) ativo(s) serão incluídos.`;
        document.getElementById('week-close-confirm').checked = false;
        document.getElementById('week-close-dialog').showModal();
        this._renderClosePeriod();
    },
    _renderClosePeriod() {
        const state = this._weekClose;
        if (!state) return;
        const input = document.getElementById('week-close-start');
        const period = document.getElementById('week-close-period');
        const warning = document.getElementById('week-close-warning');
        let valid = false;
        try {
            const selected = weekPeriod(input.value);
            period.textContent = `${displayDay(selected.weekStart)} a ${displayDay(selected.weekEnd)}`;
            warning.textContent = selected.weekEnd >= businessDate()
                ? 'Atenção: a semana selecionada ainda não terminou. Confirme somente se deseja encerrá-la antecipadamente.' : '';
            valid = true;
        } catch (error) {
            period.textContent = error.message;
            warning.textContent = '';
        }
        const checked = document.getElementById('week-close-confirm');
        input.disabled = checked.disabled = document.getElementById('week-close-cancel').disabled = state.pending;
        document.getElementById('week-close-submit').disabled = state.pending || !valid || !checked.checked;
        document.getElementById('week-close-status').textContent = state.pending ? 'Gravando histórico e encerrando a semana...' : '';
    },
    _cancelWeekClose() {
        if (!this._weekClose || this._weekClose.pending) return;
        this._weekClose = null;
        document.getElementById('week-close-dialog').close();
    },
    async _confirmWeekClose() {
        const state = this._weekClose;
        if (!state || state.pending || this._writing || this._drawerProjectId) return;
        const weekStart = document.getElementById('week-close-start').value;
        try { weekPeriod(weekStart); } catch { this._renderClosePeriod(); return; }
        if (!document.getElementById('week-close-confirm').checked) return;
        state.pending = true;
        this._renderClosePeriod();
        const ok = await this._write(async () => {
            const {rows} = await db.closeWeek(weekStart,state.projects);
            // No partial or unexpected metadata may replace any confirmed project.
            if (rows.some(({project}) => !equivalentJson(project,expectedReset(state.original.get(project.id))))) {
                throw new Error('Não foi possível confirmar a gravação. Atualize a página e confira os dados antes de tentar novamente.');
            }
            rows.forEach(({project,version}) => State.put(project,version));
        });
        state.pending = false;
        this._cancelWeekClose();
        if (ok) {
            this.render();
            this._toast('Semana encerrada e histórico registrado com sucesso!', 'success');
        } else {
            // A lost acknowledgment may mean the server committed. Require a
            // successful reload before offering another manual closure.
            this._loadFailed = true;
            this._showLoadStatus('Encerramento não confirmado. Atualize a página e confira os projetos e o histórico antes de repetir.');
        }
    },
    exportPrint() {
        if (this._printingProject) {
            this._toast('Aguarde a preparação do relatório individual.', 'warning');
            return;
        }
        window.print();
    },
    _printDrawerFields() {
        return Object.fromEntries(['responsible-name','responsible-role','start-date','end-date','current-stage',
            'impediments','status','sharepoint-link','progress-slider','project-type','project-sector']
            .map(name=>[name,String(document.getElementById(`drawer-${name}`).value)]));
    },
    _hasPrintDraft() {
        return !equivalentJson(this._printDrawerFields(),this._printDrawerBaseline);
    },
    async exportProjectPrint() {
        if (this._printingProject) return;
        const id = this._drawerProjectId, session = this._historyState;
        const project = State.findById(id), version = State.versions.get(id);
        if (!project || !session || !version) return;
        if (this._writing || this._weekClose || this._reading) {
            this._toast('Aguarde a conclusão da operação antes de exportar.', 'warning');
            return;
        }
        if (this._hasPrintDraft()) {
            this._toast('Há alterações não salvas. Salve e reabra os detalhes antes de exportar.', 'warning');
            return;
        }
        const snapshot = structuredClone(project);
        const root = document.getElementById('project-print-report');
        const button = document.getElementById('btn-export-pdf');
        const stillCurrent = () => this._drawerProjectId === id && this._historyState === session
            && !this._writing && !this._weekClose && !this._reading
            && State.versions.get(id) === version && equivalentJson(State.findById(id),snapshot)
            && !this._hasPrintDraft();
        const changed = () => this._toast('Os detalhes ou dados do projeto mudaram. Salve se necessário, feche os detalhes, atualize a página e tente novamente.', 'warning');
        this._printingProject = true;
        button.disabled = true;
        this._toast('Preparando relatório e histórico completo...', 'info');
        try {
            const history = await collectProjectHistory(id,db.loadHistory);
            if (!stillCurrent()) { changed(); return; }
            const current = (await db.loadProjects()).find(row=>row.project.id === id);
            if (!stillCurrent() || !current || current.version !== version || !equivalentJson(current.project,snapshot)) {
                changed(); return;
            }
            renderProjectReport(root,snapshot,history);
            document.body.classList.add('printing-project');
            window.print();
        } catch (error) {
            this._toast('Não foi possível preparar a impressão individual. Confira a conexão e tente novamente.', 'error');
        } finally {
            document.body.classList.remove('printing-project');
            root.replaceChildren();
            button.disabled = false;
            this._printingProject = false;
        }
    },
    openDrawer(id) {
        const project = State.findById(id);
        if (!project || this._weekClose) return;
        this._drawerProjectId = id;
        this._fillDrawer(project);
        document.getElementById('project-drawer-overlay').classList.add('open');
        document.getElementById('project-drawer').classList.add('open');
        document.getElementById('project-drawer').setAttribute('aria-hidden','false');
        this._historyState = {id,entries:[],legacy:null,nextBefore:null,loaded:false,loading:false,error:false};
        void this._loadHistory();
    },
    async _loadHistory() {
        const state = this._historyState;
        if (!state || state.id !== this._drawerProjectId || state.loading || (state.loaded && !state.nextBefore)) return;
        const before = state.loaded ? state.nextBefore : null;
        state.loading = true;
        state.error = false;
        this._renderHistory();
        try {
            const page = await db.loadHistory(state.id,before);
            if (state !== this._historyState || state.id !== this._drawerProjectId) return;
            state.entries.push(...page.entries);
            state.legacy = page.legacyPreviousWeekInteractions;
            state.nextBefore = page.nextBefore;
            state.loaded = true;
        } catch {
            if (state !== this._historyState || state.id !== this._drawerProjectId) return;
            state.error = true;
        } finally {
            if (state === this._historyState && state.id === this._drawerProjectId) {
                state.loading = false;
                this._renderHistory();
            }
        }
    },
    _renderHistory() {
        const state = this._historyState;
        this._renderPreviousWeek();
        const rows = document.getElementById('drawer-history-rows');
        rows.replaceChildren();
        for (const entry of state.entries) {
            const row = document.createElement('tr');
            const cell = (value, title) => {
                const td = document.createElement('td');
                td.textContent = value;
                if (title) td.title = title;
                row.appendChild(td);
            };
            cell(`${displayDay(entry.weekStart)} a ${displayDay(entry.weekEnd)}`);
            for (const log of entry.weekdayLogs) cell(log.confirmed ? 'Resposta' : log.done ? 'Interação' : '—',
                `${log.day}: ${log.confirmed ? 'Interação com resposta' : log.done ? 'Interação sem resposta' : 'Sem interação'}`);
            cell(`${entry.interactions}/5`);
            cell(String(entry.responses));
            rows.appendChild(row);
        }
        const status = document.getElementById('drawer-history-status');
        status.textContent = state.loading ? 'Carregando histórico...' : state.error
            ? 'Não foi possível carregar o histórico. Tente novamente.' : !state.entries.length
                ? 'Nenhuma semana encerrada registrada.' : '';
        document.getElementById('drawer-history-legacy').textContent = state.loaded && state.legacy !== null
            ? `Contagem anterior: ${state.legacy} (sem identificação do período).` : '';
        document.getElementById('drawer-history-table').hidden = !state.entries.length;
        const more = document.getElementById('btn-history-more');
        more.hidden = !state.error && !state.nextBefore;
        more.disabled = state.loading;
        more.textContent = state.error ? 'Tentar novamente' : 'Carregar semanas anteriores';
    },
    _renderWeekDays(listId, summary, projectId = null) {
        const list = document.getElementById(listId);
        list.replaceChildren();
        for (const day of summary.days) {
            const li = document.createElement('li');
            li.className = 'weekday-item';
            const editable = projectId !== null && day.index !== null;
            const row = document.createElement(editable ? 'button' : 'div');
            row.className = 'week-day-row';
            if (editable) {
                row.type = 'button';
                row.setAttribute('aria-pressed', String(day.done));
                row.setAttribute('aria-label', `${day.day}: ${day.label}. ${day.done ? 'Desmarcar' : 'Marcar'} interação`);
                row.addEventListener('click', () => {
                    if (this._drawerProjectId === projectId) return this.toggleCheck(projectId, day.index);
                });
            }
            const name = document.createElement('span'); name.className = 'day-label'; name.textContent = day.day;
            const status = document.createElement('span');
            status.className = `day-status${day.done ? ' interacted' : ''}${day.confirmed ? ' responded' : ''}`;
            status.textContent = day.label;
            row.appendChild(name); row.appendChild(status); li.appendChild(row); list.appendChild(li);
        }
    },
    _renderCurrentWeek(project) {
        const summary = summarizeWeek(project.weekdayLogs);
        document.getElementById('drawer-current-week-value').textContent = summary.interactions === null ? '—' : `${summary.interactions}/5`;
        document.getElementById('drawer-current-week-responses').textContent = summary.responses === null ? '—' : String(summary.responses);
        this._renderWeekDays('drawer-weekday-list', summary, project.id);
    },
    _renderPreviousWeek() {
        const state = this._historyState;
        const entry = state?.entries[0];
        const set = (id,value) => { document.getElementById(`drawer-previous-week-${id}`).textContent = value; };
        set('title', entry ? closedWeekTitle(entry.weekStart) : 'Semana anterior');
        set('period', entry ? `${displayDay(entry.weekStart)} a ${displayDay(entry.weekEnd)}` : '');
        set('value', entry ? `${entry.interactions}/5` : '—');
        set('responses', entry ? String(entry.responses) : '—');
        if (entry) {
            set('status','');
            this._renderWeekDays('drawer-previous-weekday-list', summarizeWeek(entry.weekdayLogs));
            return;
        }
        document.getElementById('drawer-previous-weekday-list').replaceChildren();
        let message = state?.loading ? 'Carregando histórico...' : state?.error
            ? 'Não foi possível carregar o histórico. Tente novamente na seção abaixo.'
            : 'Nenhuma semana encerrada registrada.';
        if (state?.loaded && state.legacy !== null) message += ` Contagem anterior: ${state.legacy} (sem identificação do período).`;
        set('status', message);
    },
    _fillDrawer(e, preserveDraft = false) {
        // A confirmed interaction refreshes the displayed project, never consumes
        // unsaved fields. The baseline always describes confirmed values only.
        const pending = preserveDraft && this._printDrawerBaseline
            ? Object.entries(this._printDrawerFields()).filter(([name,value])=>value !== this._printDrawerBaseline[name]) : [];
        for (const [name, field, allowed] of classificationFields) {
            document.getElementById(`drawer-${name}`).value = allowed.includes(e[field]) ? e[field] : '';
        }
        document.getElementById(`drawer-project-title`).textContent = e.name, document.getElementById(`drawer-start-date`).value = e.start || ``, document.getElementById(`drawer-end-date`).value = e.end || ``, document.getElementById(`drawer-responsible-name`).value = e.responsibleName || ``, document.getElementById(`drawer-responsible-role`).value = e.responsibleRole || ``, document.getElementById(`drawer-responsible-avatar`).textContent = e.responsibleInitials || `--`, document.getElementById(`drawer-current-stage`).value = e.stage || ``, document.getElementById(`drawer-impediments`).value = e.impediments || ``, document.getElementById(`drawer-status`).value = e.status || `Em Andamento`, document.getElementById(`drawer-sharepoint-link`).value = e.sharepointLink || ``; let n = e.percent || 0; document.getElementById(`drawer-completion-percent`).textContent = `${n}%`, document.getElementById(`drawer-progress-slider`).value = n, document.getElementById(`drawer-progress-value`).textContent = `${n}%`; let r = 2 * Math.PI * 55, i = document.getElementById(`drawer-donut-ring`); i.style.strokeDasharray = `${r} ${r}`, i.style.strokeDashoffset = r - n / 100 * r, i.style.stroke = getProjectColor(e); this._renderCurrentWeek(e); let s = document.getElementById(`drawer-status-badges`), c = ``; e.status === `Concluído` ? c += `<span class="badge badge-success">Concluído</span>` : e.status === `Parado` ? c += `<span class="badge badge-danger">Parado</span>` : c += `<span class="badge badge-warning">Em Andamento</span>`, c += e.sector === `Externo` ? `<span class="badge badge-purple">Externo</span>` : e.sector === `Interno` ? `<span class="badge badge-gray">Interno</span>` : `<span class="badge badge-gray">Classificação não informada</span>`, c += e.type === `Normal` ? `` : `<span class="badge badge-gray">${PROJECT_TYPES.includes(e.type) ? e.type : 'Tipo não informado'}</span>`, s.innerHTML = c;
        this._printDrawerBaseline = this._printDrawerFields();
        for (const [name, value] of pending) document.getElementById(`drawer-${name}`).value = value;
        if (pending.some(([name])=>name === 'progress-slider')) {
            const percent = parseInt(document.getElementById('drawer-progress-slider').value);
            document.getElementById('drawer-progress-value').textContent = `${percent}%`;
            document.getElementById('drawer-completion-percent').textContent = `${percent}%`;
            i.style.strokeDashoffset = r - percent / 100 * r;
        }

    },
    async _closeDrawer() {
        const id = this._drawerProjectId;
        if (!id) return;
        if (this._writing) {
            this._toast('Aguarde a gravação em andamento e tente novamente.', 'warning');
            return;
        }
        const previous = State.findById(id);
        if (previous) {
            const project = structuredClone(previous);
            const value = name => document.getElementById(`drawer-${name}`).value;
            const changed = name => String(value(name)) !== this._printDrawerBaseline[name];
            for (const [name, field] of classificationFields) {
                // Unchanged placeholders also preserve unknown or missing legacy values.
                if (changed(name)) project[field] = value(name);
            }
            // Compare the displayed baseline, not normalized defaults in the form.
            // A classification-only edit must preserve every other stored field.
            if (changed('responsible-name')) {
                project.responsibleName = value('responsible-name');
                project.responsibleInitials = initials(project.responsibleName);
            }
            for (const [name, field] of [['responsible-role','responsibleRole'],['start-date','start'],
                ['end-date','end'],['current-stage','stage'],['impediments','impediments'],
                ['status','status'],['sharepoint-link','sharepointLink']]) {
                if (changed(name)) project[field] = value(name);
            }
            if (changed('progress-slider')) project.percent = parseInt(value('progress-slider')) || 0;
            if (project.percent === 100 && (changed('progress-slider') || changed('status'))) project.status = 'Concluído';
            if (!equivalentJson(project, previous)) {
                const selects = classificationFields.map(([name])=>document.getElementById(`drawer-${name}`));
                selects.forEach(select=>{select.disabled = true;});
                const session = this._historyState;
                try {
                    if (!await this._write(() => State.saveProject(project))) return;
                } finally {
                    selects.forEach(select=>{select.disabled = false;});
                }
                // Do not close a different drawer if the user changed sessions.
                if (this._drawerProjectId !== id || this._historyState !== session) { this.render(); return; }
            }
        }
        this._drawerProjectId = null;
        this._historyState = null;
        document.getElementById('project-drawer-overlay').classList.remove('open');
        document.getElementById('project-drawer').classList.remove('open');
        document.getElementById('project-drawer').setAttribute('aria-hidden', 'true');
        this.render();
    },
    _bindDrawer() { document.getElementById(`btn-close-drawer`).addEventListener(`click`, () => this._closeDrawer()), document.getElementById(`project-drawer-overlay`).addEventListener(`click`, () => this._closeDrawer()), document.addEventListener(`keydown`, e => { e.key === `Escape` && this._closeDrawer(); }); let e = document.getElementById(`drawer-progress-slider`); e.addEventListener(`input`, () => { let t = parseInt(e.value); document.getElementById(`drawer-progress-value`).textContent = `${t}%`, document.getElementById(`drawer-completion-percent`).textContent = `${t}%`; let n = 2 * Math.PI * 55, r = document.getElementById(`drawer-donut-ring`); r.style.strokeDashoffset = n - t / 100 * n; }), document.getElementById(`btn-sharepoint`).addEventListener(`click`, () => { let e = document.getElementById(`drawer-sharepoint-link`).value.trim(); e ? window.open(e, `_blank`) : this._toast(`Nenhum link do SharePoint cadastrado para este projeto.`, `warning`); }), document.getElementById(`btn-export-pdf`).addEventListener(`click`, () => this.exportProjectPrint()); },
    _bindModal() { let e = document.getElementById(`new-project-modal-overlay`), t = document.getElementById(`new-project-modal`), a = document.getElementById(`btn-close-modal`), o = document.getElementById(`btn-cancel-modal`), s = document.getElementById(`form-new-project`), c = document.getElementById(`form-project-sector`), l = t.querySelectorAll(`.btn-toggle`); function u() { s.reset(), document.getElementById(`form-initial-stage`).value = `Planejamento`, c.value = `Interno`, l.forEach(e => e.classList.toggle(`active`, e.dataset.sector === `Interno`)), e.classList.add(`open`), t.classList.add(`open`), t.setAttribute(`aria-hidden`, `false`); } function d() { e.classList.remove(`open`), t.classList.remove(`open`), t.setAttribute(`aria-hidden`, `true`); } l.forEach(e => e.addEventListener(`click`, () => { l.forEach(e => e.classList.remove(`active`)), e.classList.add(`active`), c.value = e.dataset.sector; })), a.addEventListener(`click`, d), o.addEventListener(`click`, d), e.addEventListener(`click`, d), [`btn-open-modal-active`, `btn-open-modal-archived`].forEach(e => { let t = document.getElementById(e); t && t.addEventListener(`click`, u); }), s.addEventListener(`submit`, async (e) => { e.preventDefault(); let t = document.getElementById(`form-project-name`).value.trim(), a = document.getElementById(`form-start-date`).value.trim(), o = document.getElementById(`form-end-date`).value.trim(), s = document.getElementById(`form-responsible-name`).value.trim(), l = document.getElementById(`form-responsible-role`).value.trim(); if (!t || !a || !s || !l) {
    this._toast(`Preencha todos os campos obrigatórios (*).`, `warning`);
    return;
} let u = document.getElementById(`form-priority`).value.replace(/[\u{1F300}-\u{1FFFF}]/gu, ``).trim(), f = { id: `p_` + crypto.randomUUID(), name: t, priority: u || `Média`, type: document.getElementById(`form-project-type`).value, sector: c.value, responsibleName: s, responsibleRole: l, responsibleInitials: initials(s), start: a, end: o, percent: 0, status: `Em Andamento`, stage: document.getElementById(`form-initial-stage`).value || `Planejamento`, impediments: ``, sharepointLink: document.getElementById(`form-sharepoint-link`).value.trim(), previousWeekInteractions: `0/5`, weekdayLogs: mkWeekLogs(), isArchived: !1 }; await this._write(() => State.saveProject(f)) && (d(), this.render(), this._toast(`Projeto "${t}" criado com sucesso!`, `success`)); }); },
    _bindQuickAdd() { let e = (e, t) => { let i = document.getElementById(e), a = document.getElementById(t); if (!i || !a)
    return; let o = async () => { let e = i.value.trim(); if (!e) {
    this._toast(`Digite um nome para o projeto!`, `warning`);
    return;
} let t = { id: `p_` + crypto.randomUUID(), name: e, priority: `Média`, type: `Normal`, sector: `Interno`, responsibleName: `Sem Responsável`, responsibleRole: `Indefinido`, responsibleInitials: `SR`, start: new Date().toLocaleDateString(`pt-BR`), end: `--`, percent: 0, status: `Em Andamento`, stage: `Planejamento`, impediments: ``, sharepointLink: ``, previousWeekInteractions: `0/5`, weekdayLogs: mkWeekLogs(), isArchived: !1 }; await this._write(() => State.saveProject(t)) && (i.value = ``, this.render(), this._toast(`Projeto "${e}" adicionado!`, `success`)); }; a.addEventListener(`click`, o), i.addEventListener(`keydown`, e => { e.key === `Enter` && o(); }); }; e(`input-quick-add-active`, `btn-quick-add-active`), e(`input-quick-add-archived`, `btn-quick-add-archived`); },
    _bindFilters() { let e = (e, t, n) => { let r = document.getElementById(e); r && r.addEventListener(`change`, () => { n ? this._archFilters[t] = r.value : this._activeFilters[t] = r.value, this._renderTables(); }); }, t = (e, t, n) => { let r = document.getElementById(e); r && r.addEventListener(`input`, () => { n ? this._archFilters[t] = r.value : this._activeFilters[t] = r.value, this._renderTables(); }); }; e(`filter-priority-active`, `priority`, !1), e(`filter-type-active`, `type`, !1), e(`filter-status-active`, `status`, !1), e(`filter-sector-active`, `sector`, !1), t(`input-search-active`, `search`, !1), e(`filter-priority-archived`, `priority`, !0), e(`filter-sector-archived`, `sector`, !0), t(`input-search-archived`, `search`, !0); },
    _bindTabs() { let e = document.querySelectorAll(`.tab-btn`); e.forEach(t => { t.addEventListener(`click`, () => { let n = t.dataset.tab; e.forEach(e => e.classList.remove(`active`)), t.classList.add(`active`), document.querySelectorAll(`.tab-content`).forEach(e => { e.classList.remove(`active`); }); let r = document.getElementById(`tab-${n}`); r && r.classList.add(`active`), this._currentTab = n, this._renderCharts(); }); }); },
    _bindCollapsibles() { document.querySelectorAll(`.collapsible-header`).forEach(e => { e.addEventListener(`click`, () => { let t = e.getAttribute(`aria-expanded`) === `true`; e.setAttribute(`aria-expanded`, !t); }); }); },
    _bindResetWeek() {
        document.getElementById('btn-reset-week-active').addEventListener('click', () => this.resetWeek());
        document.getElementById('week-close-start').addEventListener('input', () => {
            document.getElementById('week-close-confirm').checked = false;
            this._renderClosePeriod();
        });
        document.getElementById('week-close-confirm').addEventListener('change', () => this._renderClosePeriod());
        document.getElementById('week-close-cancel').addEventListener('click', () => this._cancelWeekClose());
        document.getElementById('week-close-dialog').addEventListener('cancel', event => {
            event.preventDefault();
            this._cancelWeekClose();
        });
        document.getElementById('week-close-form').addEventListener('submit', event => {
            event.preventDefault();
            return this._confirmWeekClose();
        });
        document.getElementById('btn-history-more').addEventListener('click', () => this._loadHistory());
    },
    _toast(message, kind = 'info') {
        let toast = document.getElementById('app-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'app-toast';
            document.body.appendChild(toast);
        }
        if (this._toastTimer !== undefined) clearTimeout(this._toastTimer);
        toast.dataset.kind = kind;
        toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
        toast.textContent = message;
        toast.style.opacity = '1';
        this._toastTimer = setTimeout(() => {
            toast.style.opacity = '0';
            this._toastTimer = undefined;
        }, kind === 'error' ? 10000 : kind === 'warning' ? 6000 : 3000);
    }
};

document.addEventListener(`DOMContentLoaded`, () => { App.init(); });
