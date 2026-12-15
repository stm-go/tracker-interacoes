import { calendarWeek, weekPeriod } from './week-calendar.mjs';

const days = ['SEG','TER','QUA','QUI','SEX'];
const pageSize = 52;
const fail = (status, message) => Object.assign(new Error(message), { status });
const conflict = () => fail(409, 'Os projetos ou suas versões mudaram. Atualize a página e confira os dados antes de encerrar a semana.');
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 200 && !id.includes('\0');
const validVersion = version => typeof version === 'string' && /^[0-9]{1,10}$/.test(version);

function checkLogs(logs) {
    return Array.isArray(logs) && logs.length === days.length && logs.every((log, i) =>
        log && typeof log === 'object' && !Array.isArray(log) && log.day === days[i]
        && typeof log.done === 'boolean' && typeof log.confirmed === 'boolean'
        && (!log.confirmed || log.done));
}

export function weeklyHistoryRepository(pool) {
    return {
        async close(input, now = new Date()) {
            const { weekStart, projects } = input || {};
            const period = weekPeriod(weekStart, now);
            if (!Array.isArray(projects) || !projects.length || projects.some(p => !validId(p?.id) || !validVersion(p.version))
                || new Set(projects.map(p => p.id)).size !== projects.length) {
                throw fail(400, 'Informe a lista completa de projetos ativos e suas versões.');
            }
            const expected = new Map(projects.map(({id,version}) => [id,version]));
            const client = await pool.connect();
            let began = false, releaseError;
            try {
                await client.query('BEGIN');
                began = true;
                await client.query("SET LOCAL lock_timeout = '5s'");
                // This conflicts with project INSERT/UPDATE/DELETE and other closures.
                // Keep the active set stable through the entire snapshot/reset transaction.
                await client.query('LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE');
                const { rows: all } = await client.query(
                    'SELECT id, metadata AS project, xmin::text AS version FROM public.projects ORDER BY id');
                if (all.some(({id,project}) => project?.id !== id || typeof project.isArchived !== 'boolean')) {
                    throw fail(409, 'Existem projetos com dados inconsistentes. Nenhuma interação foi apagada.');
                }
                const active = all.filter(({project}) => !project.isArchived);
                if (!active.length || active.length !== expected.size || active.some(({id,version}) => expected.get(id) !== version)) {
                    throw conflict();
                }
                const last = await client.query(
                    `SELECT to_char(week_start, 'YYYY-MM-DD') AS "weekStart"
                     FROM public.weekly_closures ORDER BY week_start DESC LIMIT 1`);
                if (last.rows.length && weekStart <= last.rows[0].weekStart) {
                    throw fail(409, 'Esta semana já foi encerrada ou é anterior ao último encerramento. Confira o histórico.');
                }
                if (active.some(({project}) => !checkLogs(project.weekdayLogs))) {
                    throw fail(409, 'Existem marcações semanais inconsistentes. Nenhuma interação foi apagada.');
                }
                await client.query('INSERT INTO public.weekly_closures (week_start) VALUES ($1::date)', [weekStart]);
                const rows = [];
                for (const {id,project,version} of active) {
                    const logs = project.weekdayLogs;
                    const interactions = logs.filter(log => log.done).length;
                    const responses = logs.filter(log => log.confirmed).length;
                    const legacy = project.previousWeekInteractions == null ? null :
                        typeof project.previousWeekInteractions === 'string' ? project.previousWeekInteractions : JSON.stringify(project.previousWeekInteractions);
                    await client.query(
                        `INSERT INTO public.project_week_history
                         (project_id, week_start, weekday_logs, interactions, responses, legacy_previous_count)
                         VALUES ($1, $2::date, $3::jsonb, $4, $5,
                           CASE WHEN EXISTS (SELECT 1 FROM public.project_week_history WHERE project_id = $1)
                                THEN NULL ELSE $6::text END)`,
                        [id, weekStart, JSON.stringify(logs), interactions, responses, legacy]);
                    const updated = {...project, previousWeekInteractions: `${interactions}/5`,
                        weekdayLogs: logs.map(log => ({...log,done:false,confirmed:false}))};
                    const result = await client.query(
                        `UPDATE public.projects SET metadata = $2 WHERE id = $1 AND xmin::text = $3
                         RETURNING metadata AS project, xmin::text AS version`, [id,updated,version]);
                    if (result.rows.length !== 1) throw conflict();
                    rows.push(result.rows[0]);
                }
                await client.query('COMMIT');
                began = false;
                return {...period, rows};
            } catch (error) {
                if (began) {
                    try { await client.query('ROLLBACK'); }
                    catch (rollbackError) { releaseError = rollbackError; }
                }
                // Only explicit uniqueness violations represent a duplicate closure.
                // Other DB failures are handled by the existing 503/M08 path.
                if (error.code === '23505') throw fail(409, 'Encerramento já registrado. Confira o histórico.');
                throw error;
            } finally {
                client.release(releaseError);
            }
        },
        async list(projectId, before = null) {
            if (!validId(projectId)) throw fail(400, 'Identificador de projeto inválido.');
            if (before !== null) calendarWeek(before);
            // A single statement gives a consistent view of the project, its first
            // snapshot and the requested page, including concurrent deletion.
            const { rows } = await pool.query(
                `SELECT CASE WHEN first_snapshot.week_start IS NULL
                          THEN p.metadata->>'previousWeekInteractions'
                          ELSE first_snapshot.legacy_previous_count END AS "legacyPreviousWeekInteractions",
                        page.entries
                 FROM public.projects p
                 LEFT JOIN LATERAL (
                   SELECT week_start, legacy_previous_count FROM public.project_week_history
                   WHERE project_id = p.id ORDER BY week_start ASC LIMIT 1
                 ) first_snapshot ON true
                 LEFT JOIN LATERAL (
                   SELECT COALESCE(jsonb_agg(entry ORDER BY week_start DESC), '[]'::jsonb) AS entries
                   FROM (
                     SELECT h.week_start, jsonb_build_object(
                       'weekStart', to_char(h.week_start, 'YYYY-MM-DD'),
                       'weekEnd', to_char(h.week_start + 4, 'YYYY-MM-DD'),
                       'closedAt', to_char(w.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                       'weekdayLogs', h.weekday_logs, 'interactions', h.interactions,
                       'responses', h.responses) AS entry
                     FROM public.project_week_history h JOIN public.weekly_closures w USING (week_start)
                     WHERE h.project_id = p.id AND ($2::date IS NULL OR h.week_start < $2::date)
                     ORDER BY h.week_start DESC LIMIT 53
                   ) selected_page
                 ) page ON true
                 WHERE p.id = $1`, [projectId,before]);
            if (!rows.length) throw fail(404, 'Projeto não encontrado.');
            const { entries, legacyPreviousWeekInteractions } = rows[0];
            const page = entries.slice(0,pageSize);
            return { entries: page, legacyPreviousWeekInteractions,
                nextBefore: entries.length > pageSize ? page.at(-1).weekStart : null };
        },
    };
}
