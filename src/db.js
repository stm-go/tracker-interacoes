import { calendarWeek } from '../server/week-calendar.mjs';

// API de mesma origem recuperada do build publicado em 04/12/2026.
const readFailure = 'Não foi possível carregar os projetos. Verifique a conexão.';
const writeFailure = 'Não foi possível confirmar a gravação. Verifique a conexão e confira os dados antes de tentar novamente.';

function validVersion(version) {
    return typeof version === 'string' && /^[0-9]{1,10}$/.test(version);
}

function validId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= 200 && !id.includes('\0');
}

function validResponse(method, body, result) {
    if (method === 'GET') {
        return Array.isArray(result) && result.every(row => {
            const project = row?.project;
            return validId(project?.id) && typeof project.name === 'string'
                && typeof project.isArchived === 'boolean'
                && Array.isArray(project.weekdayLogs)
                && project.weekdayLogs.every(log => log !== null && typeof log === 'object')
                && ['start', 'end', 'impediments', 'previousWeekInteractions'].every(key => !project[key] || typeof project[key] === 'string')
                && validVersion(row.version);
        }) && new Set(result.map(row => row.project.id)).size === result.length;
    }
    if (method === 'PATCH') {
        const expected = new Set(body.map(change => change.project.id));
        return Array.isArray(result) && result.length === expected.size
            && result.every(row => expected.delete(row?.id) && validVersion(row.version))
            && expected.size === 0;
    }
    if (method === 'DELETE') return result?.deleted === true;
    return validVersion(result?.version);
}

const historyFailure = 'Não foi possível carregar o histórico. Confira a conexão e tente novamente.';
const days = ['SEG','TER','QUA','QUI','SEX'];
function validLogs(logs) {
    return Array.isArray(logs) && logs.length === 5 && logs.every((log,i) =>
        log && log.day === days[i] && typeof log.done === 'boolean'
        && typeof log.confirmed === 'boolean' && (!log.confirmed || log.done));
}
function validPeriod(start, end) {
    try { return calendarWeek(start).weekEnd === end; } catch { return false; }
}
function validClose(result, body) {
    if (result?.weekStart !== body.weekStart || !validPeriod(result.weekStart, result.weekEnd)
        || !validResponse('GET', undefined, result.rows)) return false;
    const expected = new Map(body.projects.map(({id,version}) => [id,version]));
    return result.rows.length === expected.size && result.rows.every(({project,version}) =>
        expected.has(project.id) && expected.get(project.id) !== version && !project.isArchived
        && /^[0-5]\/5$/.test(project.previousWeekInteractions) && validLogs(project.weekdayLogs)
        && project.weekdayLogs.every(log => !log.done && !log.confirmed));
}
function validHistory(result, before) {
    if (!Array.isArray(result?.entries) || result.entries.length > 52
        || !(result.legacyPreviousWeekInteractions === null || typeof result.legacyPreviousWeekInteractions === 'string')) return false;
    let previous = before;
    for (const entry of result.entries) {
        if (!entry || !validPeriod(entry.weekStart, entry.weekEnd) || (previous !== null && entry.weekStart >= previous)
            || typeof entry.closedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.closedAt)
            || !Number.isFinite(Date.parse(entry.closedAt)) || !validLogs(entry.weekdayLogs)
            || entry.interactions !== entry.weekdayLogs.filter(log => log.done).length
            || entry.responses !== entry.weekdayLogs.filter(log => log.confirmed).length) return false;
        previous = entry.weekStart;
    }
    return result.nextBefore === null || (result.entries.length === 52 && result.nextBefore === previous);
}

async function request(method, body, path, fallback, validate) {
    const options = body === undefined ? { method } : {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    };
    let response;
    try {
        response = await fetch(path, options);
    } catch {
        throw new Error(fallback);
    }
    let result;
    try {
        result = await response.json();
    } catch {
        throw Object.assign(new Error(fallback), { status: response.status });
    }
    if (!response.ok) {
        const specific = method !== 'GET' && response.status >= 400 && response.status < 500
            && typeof result?.error === 'string' && result.error.trim();
        const message = specific ? result.error : fallback;
        throw Object.assign(new Error(message), { status: response.status });
    }
    if (!validate(result)) {
        throw Object.assign(new Error(fallback), { status: response.status });
    }
    return result;
}

function requestProjects(method, body) {
    return request(method, body, '/api/projects', method === 'GET' ? readFailure : writeFailure,
        result => validResponse(method, body, result));
}

export const db = {
    closeWeek: (weekStart, projects) => {
        const body = {weekStart, projects};
        return request('POST', body, '/api/weeks/close', writeFailure, result => validClose(result, body));
    },
    loadHistory: (id, before = null) => {
        const params = new URLSearchParams({id});
        if (before !== null) params.set('before', before);
        return request('GET', undefined, `/api/projects/history?${params}`, historyFailure,
            result => validHistory(result, before));
    },
    loadProjects: () => requestProjects('GET'),
    createProject: project => requestProjects('POST', project),
    updateProject: (project, version) => requestProjects('PUT', { project, version }),
    updateWeek: changes => requestProjects('PATCH', changes),
    deleteProject: (id, version) => requestProjects('DELETE', { id, version }),
};
