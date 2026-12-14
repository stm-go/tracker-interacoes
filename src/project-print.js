import { parseCalendarDate } from '../server/project-dates.mjs';

const DAYS = ['SEG','TER','QUA','QUI','SEX'];
const historyChanged = () => new Error('Não foi possível confirmar o histórico completo. Atualize a página e tente novamente.');

// Fetch from the first page even if the drawer already has a cached page.
export async function collectProjectHistory(id, loadHistory) {
    const entries = [];
    let before = null, legacy, first = true;
    do {
        const page = await loadHistory(id, before);
        if (first) { legacy = page.legacyPreviousWeekInteractions; first = false; }
        else if (page.legacyPreviousWeekInteractions !== legacy) throw historyChanged();
        let previous = before;
        for (const entry of page.entries) {
            if (previous !== null && entry.weekStart >= previous) throw historyChanged();
            previous = entry.weekStart;
            entries.push(entry);
        }
        if (page.nextBefore !== null && (!page.entries.length || page.nextBefore !== previous || (before !== null && page.nextBefore >= before))) throw historyChanged();
        before = page.nextBefore;
    } while (before !== null);
    return {entries, legacyPreviousWeekInteractions:legacy};
}

function display(value, fallback = 'Não informado') {
    return value === null || value === undefined || String(value).trim() === '' ? fallback : String(value);
}
function dateLabel(value) {
    if (typeof value === 'string') {
        const parts = parseCalendarDate(value);
        if (parts) return `${String(parts.day).padStart(2,'0')}/${String(parts.month).padStart(2,'0')}/${String(parts.year).padStart(4,'0')}`;
    }
    return display(value);
}
function mark(log) {
    if (!log || typeof log.done !== 'boolean' || typeof log.confirmed !== 'boolean' || (log.confirmed && !log.done)) return 'Não informado';
    return log.confirmed ? 'Resposta' : log.done ? 'Interação' : '—';
}

// All database-provided values are assigned through textContent, never HTML.
export function renderProjectReport(root, project, history, generatedAt = new Date()) {
    root.replaceChildren();
    const add = (parent, tag, text, className) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = String(text);
        parent.appendChild(element);
        return element;
    };
    const heading = text => add(root,'h2',text);
    const paragraph = (text, className) => add(root,'p',text,className);
    const field = (parent, label, value) => {
        const line = add(parent,'div',undefined,'project-report-field');
        add(line,'h3',label);
        add(line,'p',display(value));
    };
    const table = (headings, rows, className) => {
        const result = add(root,'table',undefined,className);
        const head = add(add(result,'thead'),'tr');
        for (const label of headings) { const th = add(head,'th',label); th.setAttribute('scope','col'); }
        const body = add(result,'tbody');
        for (const values of rows) {
            const row = add(body,'tr');
            for (const value of values) add(row,'td',value);
        }
    };

    const header = add(root,'header',undefined,'project-report-header');
    add(header,'p','STMGO | Tracker de Interações','project-report-brand');
    add(header,'p','Relatório individual de projeto','project-report-subtitle');
    add(root,'h1',display(project.name));
    paragraph(`${project.isArchived ? 'Arquivado' : 'Ativo'} | ${display(project.status)} | ${display(project.sector)} | ${display(project.type)}`,'project-report-status');
    heading('Informações do projeto');
    const details = add(root,'div',undefined,'project-report-details');
    field(details,'Responsável',project.responsibleName);
    field(details,'Cargo',project.responsibleRole);
    field(details,'Prioridade',project.priority);
    field(details,'Início',dateLabel(project.start));
    field(details,'Previsão de término',dateLabel(project.end));
    heading('Progresso do projeto');
    const percent = project.percent;
    if ((typeof percent === 'number' || (typeof percent === 'string' && percent.trim())) && Number.isFinite(Number(percent)) && Number(percent) >= 0 && Number(percent) <= 100) {
        paragraph(`${percent}%`,'project-report-progress-number');
        const bar = add(root,'div',undefined,'project-report-progress');
        const fill = add(bar,'div');
        fill.style.width = `${Number(percent)}%`;
    } else paragraph('Não informado');
    heading('Etapa atual');
    paragraph(display(project.stage));
    heading('Impedimentos');
    paragraph(display(project.impediments,'Nenhum impedimento informado.'));

    heading('Interações da semana atual');
    const logs = Array.isArray(project.weekdayLogs) ? project.weekdayLogs : [];
    const daily = DAYS.map(day => {
        const matches = logs.filter(log=>log?.day === day);
        return mark(matches.length === 1 ? matches[0] : null);
    });
    table(DAYS,[daily],'project-report-current');
    if (logs.length === DAYS.length && daily.every(value=>value !== 'Não informado')) {
        paragraph(`Interações: ${daily.filter(value=>value !== '—').length}/5 | Respostas: ${daily.filter(value=>value === 'Resposta').length}`);
    } else paragraph('Marcações incompletas ou inconsistentes; totais não confirmados.');
    paragraph(`Contagem da semana anterior: ${display(project.previousWeekInteractions)}`);
    heading('Histórico semanal');
    if (history.legacyPreviousWeekInteractions !== null) paragraph(`Contagem anterior ao histórico: ${display(history.legacyPreviousWeekInteractions)} (sem identificação do período).`);
    if (!history.entries.length) paragraph('Nenhuma semana encerrada registrada.');
    else {
        table(['Período',...DAYS,'Interações','Respostas'], history.entries.map(entry=>[
            `${dateLabel(entry.weekStart)} a ${dateLabel(entry.weekEnd)}`,
            ...entry.weekdayLogs.map(mark),`${entry.interactions}/5`,String(entry.responses)
        ]),'project-report-history');
    }
    paragraph('Legenda: Resposta = interação com resposta; Interação = sem resposta; — = sem interação.','project-report-note');
    heading('Referência SharePoint');
    paragraph(display(project.sharepointLink,'Nenhum link informado.'));
    const footer = add(root,'footer',undefined,'project-report-footer');
    const date = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(generatedAt);
    add(footer,'p',`Documento gerado pelo Tracker de Interações em ${date} (horário de Brasília).`);
}
