import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { projectsRepository } from './projects.mjs';
import { weeklyHistoryRepository } from './weekly-history.mjs';

const password = process.env.TRACKER_DB_PASSWORD_FILE
    ? (await readFile(process.env.TRACKER_DB_PASSWORD_FILE, 'utf8')).trim()
    : process.env.TRACKER_DB_PASSWORD;
if (!password) throw new Error('Configure a senha do banco do Tracker.');

const pool = new Pool({
    host: process.env.PGHOST || 'db',
    port: Number(process.env.PGPORT || 5432),
    database: process.env.PGDATABASE || 'tracker',
    user: process.env.PGUSER || 'tracker_app',
    password,
    connectionTimeoutMillis: 5000,
    statement_timeout: 8000,
});
const repository = projectsRepository(pool);
const weeklyHistory = weeklyHistoryRepository(pool);
const maxBodyBytes = 1024 * 1024;

function respond(response, code, body) {
    response.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    response.end(JSON.stringify(body));
}

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

async function readBody(request) {
    if (request.headers['content-type']?.split(';', 1)[0] !== 'application/json') {
        fail(415, 'Formato de dados inválido.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBodyBytes) {
            request.resume();
            fail(413, 'A solicitação excede o tamanho permitido.');
        }
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        fail(400, 'Dados JSON inválidos.');
    }
}

function validId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= 200 && !id.includes('\0');
}

function validVersion(version) {
    return typeof version === 'string' && /^[0-9]{1,10}$/.test(version);
}

function validProject(project) {
    return validId(project?.id) && typeof project.name === 'string'
        && typeof project.isArchived === 'boolean' && Array.isArray(project.weekdayLogs);
}

const server = createServer(async (request, response) => {
    try {
        const url = new URL(request.url, 'http://localhost');
        const path = url.pathname;
        if (path === '/healthz' && request.method === 'GET') {
            await pool.query('SELECT 1');
            return respond(response, 200, { status: 'ok' });
        }
        if (path === '/api/weeks/close') {
            if (request.method !== 'POST') {
                response.setHeader('Allow', 'POST');
                return respond(response, 405, { error: 'Método indisponível.' });
            }
            return respond(response, 200, await weeklyHistory.close(await readBody(request)));
        }
        if (path === '/api/projects/history') {
            if (request.method !== 'GET') {
                response.setHeader('Allow', 'GET');
                return respond(response, 405, { error: 'Método indisponível.' });
            }
            return respond(response, 200, await weeklyHistory.list(url.searchParams.get('id'), url.searchParams.get('before')));
        }
        if (path !== '/api/projects') return respond(response, 404, { error: 'Rota não encontrada.' });
        if (request.method === 'GET') return respond(response, 200, await repository.list());

        switch (request.method) {
            case 'POST': {
                const project = await readBody(request);
                if (!validProject(project)) fail(400, 'Projeto inválido.');
                const version = await repository.create(project);
                if (!version) fail(409, 'Já existe um projeto com esse identificador.');
                return respond(response, 201, { version });
            }
            case 'PUT': {
                const { project, version } = (await readBody(request)) || {};
                if (!validProject(project) || !validVersion(version)) fail(400, 'Projeto ou versão inválida.');
                const updatedVersion = await repository.update({ project, version });
                if (!updatedVersion) fail(409, 'O projeto mudou em outra sessão. Atualize a página e tente novamente.');
                return respond(response, 200, { version: updatedVersion });
            }
            case 'PATCH': {
                // Older browsers send a destructive reset without an identified period.
                request.resume();
                fail(409, 'Atualize a página para encerrar a semana com preservação do histórico.');
                break;
            }
            case 'DELETE': {
                const { id, version } = (await readBody(request)) || {};
                if (!validId(id) || !validVersion(version)) fail(400, 'Identificador ou versão inválida.');
                if (!await repository.remove(id, version)) {
                    fail(409, 'O projeto mudou em outra sessão. Atualize a página e tente novamente.');
                }
                return respond(response, 200, { deleted: true });
            }
            default:
                response.setHeader('Allow', 'GET, POST, PUT, PATCH, DELETE');
                return respond(response, 405, { error: 'Método indisponível.' });
        }
    } catch (error) {
        if (!error.status) console.error('Falha ao acessar o banco do Tracker.', error.code ?? error.name);
        respond(response, error.status ?? 503, { error: error.status ? error.message : 'Banco temporariamente indisponível.' });
    }
});
server.listen(Number(process.env.PORT || 3000), process.env.TRACKER_BIND || '127.0.0.1');
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => server.close(() => void pool.end()));
}
