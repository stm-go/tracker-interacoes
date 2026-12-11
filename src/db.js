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

async function requestProjects(method, body) {
    const options = body === undefined ? { method } : {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    };
    const fallback = method === 'GET' ? readFailure : writeFailure;
    let response;
    try {
        response = await fetch('/api/projects', options);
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
    if (!validResponse(method, body, result)) {
        throw Object.assign(new Error(fallback), { status: response.status });
    }
    return result;
}

export const db = {
    loadProjects: () => requestProjects('GET'),
    createProject: project => requestProjects('POST', project),
    updateProject: (project, version) => requestProjects('PUT', { project, version }),
    updateWeek: changes => requestProjects('PATCH', changes),
    deleteProject: (id, version) => requestProjects('DELETE', { id, version }),
};
