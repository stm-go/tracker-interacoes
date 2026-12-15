// Calendar dates, shared by the browser and PostgreSQL repository.
// Compare calendar components, never timezone-dependent timestamps.
export function parseCalendarDate(value) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!br && !iso) return null;
    const [year, month, day] = (br ? [br[3], br[2], br[1]] : iso.slice(1)).map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return null;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    if (day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) return null;
    return { year, month, day };
}

function unspecifiedEnd(value) {
    return value == null || (typeof value === 'string' && ['', '--', 'N/A'].includes(value.trim().toUpperCase()));
}

const calendarOrder = ({ year, month, day }) => year * 10000 + month * 100 + day;

export function projectDateError(project, previous = null) {
    // Never prevent unrelated edits or weekly resets because of legacy dates.
    // Only trust previous metadata loaded from confirmed state / current database version.
    if (previous && project.start === previous.start && project.end === previous.end) return null;
    const start = parseCalendarDate(project.start);
    if (!start) return 'Informe uma data de início válida, com dia, mês e ano (DD/MM/AAAA).';
    if (unspecifiedEnd(project.end)) return null;
    const end = parseCalendarDate(project.end);
    if (!end) return 'Informe uma data de término válida (DD/MM/AAAA) ou N/A se ainda não definida.';
    if (calendarOrder(end) < calendarOrder(start)) return 'A data de término não pode ser anterior à data de início.';
    return null;
}
