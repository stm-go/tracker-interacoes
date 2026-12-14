import { parseCalendarDate } from './project-dates.mjs';

const saoPaulo = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});
const badPeriod = message => Object.assign(new Error(message), { status: 400 });

export function businessDate(now = new Date()) {
    const parts = Object.fromEntries(saoPaulo.formatToParts(now).map(({type,value}) => [type,value]));
    return `${parts.year.padStart(4,'0')}-${parts.month}-${parts.day}`;
}

export function calendarWeek(weekStart) {
    const date = typeof weekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(weekStart)
        ? parseCalendarDate(weekStart) : null;
    if (!date) throw badPeriod('Informe uma segunda-feira válida (AAAA-MM-DD).');
    const monday = new Date(0);
    monday.setUTCFullYear(date.year, date.month - 1, date.day);
    if (monday.getUTCDay() !== 1) throw badPeriod('O período deve começar em uma segunda-feira.');
    const friday = new Date(monday);
    friday.setUTCDate(friday.getUTCDate() + 4);
    if (friday.getUTCFullYear() > 9999) throw badPeriod('Período inválido.');
    return { weekStart, weekEnd: friday.toISOString().slice(0,10) };
}

export function weekPeriod(weekStart, now = new Date()) {
    const period = calendarWeek(weekStart);
    if (period.weekStart > businessDate(now)) throw badPeriod('Não é possível encerrar uma semana futura.');
    return period;
}
