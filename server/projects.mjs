export function projectsRepository(pool) {
    async function update(queryable, { project, version }) {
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
