import { projectDateError } from './project-dates.mjs';
import { projectClassificationError } from './project-classification.mjs';

function validateProject(project, previous = null) {
    const message = projectDateError(project, previous) || projectClassificationError(project, previous);
    if (message) throw Object.assign(new Error(message), { status: 400 });
}

export function projectsRepository(pool) {
    async function update(queryable, { project, version }) {
        // Validate against the exact persisted version, not a client-supplied snapshot.
        const current = await queryable.query(
            'SELECT metadata AS project FROM public.projects WHERE id = $1 AND xmin::text = $2',
            [project.id, version]
        );
        if (!current.rows.length) return null;
        validateProject(project, current.rows[0].project);
        // The original conditional UPDATE still rejects a concurrent change after SELECT.
        const result = await queryable.query(
            `UPDATE public.projects SET metadata = $2
             WHERE id = $1 AND xmin::text = $3
             RETURNING xmin::text AS version`,
            [project.id, project, version]
        );
        return result.rows[0]?.version ?? null;
    }

    return {
        async list() {
            const result = await pool.query(
                'SELECT metadata AS project, xmin::text AS version FROM public.projects ORDER BY id'
            );
            return result.rows;
        },

        async create(project) {
            validateProject(project);
            const result = await pool.query(
                `INSERT INTO public.projects (id, metadata) VALUES ($1, $2)
                 ON CONFLICT (id) DO NOTHING RETURNING xmin::text AS version`,
                [project.id, project]
            );
            return result.rows[0]?.version ?? null;
        },

        update(change) {
            return update(pool, change);
        },

        async updateWeek(changes) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const versions = [];
                const ordered = [...changes].sort((a, b) => a.project.id.localeCompare(b.project.id));
                for (const change of ordered) {
                    const version = await update(client, change);
                    if (!version) {
                        await client.query('ROLLBACK');
                        return null;
                    }
                    versions.push({ id: change.project.id, version });
                }
                await client.query('COMMIT');
                return versions;
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally {
                client.release();
            }
        },

        async remove(id, version) {
            const result = await pool.query(
                'DELETE FROM public.projects WHERE id = $1 AND xmin::text = $2',
                [id, version]
            );
            return result.rowCount === 1;
        }
    };
}
