// API de mesma origem recuperada do build publicado em 04/12/2026.
async function requestProjects(method, body) {
    const options = body === undefined ? { method } : {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    };
    const response = await fetch('/api/projects', options);
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw Error(error.error || 'Não foi possível acessar o banco do Tracker.');
    }
    return response.json();
}

export const db = {
    loadProjects: () => requestProjects('GET'),
    createProject: project => requestProjects('POST', project),
    updateProject: (project, version) => requestProjects('PUT', { project, version }),
    updateWeek: changes => requestProjects('PATCH', changes),
    deleteProject: (id, version) => requestProjects('DELETE', { id, version }),
};
