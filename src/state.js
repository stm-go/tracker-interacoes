// Estado versionado recuperado do build publicado em 04/12/2026.
import { db } from './db.js';
import { projectDateError } from '../server/project-dates.mjs';
import { projectClassificationError } from '../server/project-classification.mjs';

export const State = {
    activeProjects: [],
    archivedProjects: [],
    versions: new Map(),

    replace(rows) {
        const changed = rows.length !== this.versions.size || rows.some(
            ({ project, version }) => this.versions.get(project.id) !== version
        );
        if (!changed) return false;
        this.activeProjects = rows.filter(row => !row.project.isArchived).map(row => row.project);
        this.archivedProjects = rows.filter(row => row.project.isArchived).map(row => row.project);
        this.versions = new Map(rows.map(({ project, version }) => [project.id, version]));
        return true;
    },

    remove(id) {
        this.activeProjects = this.activeProjects.filter(project => project.id !== id);
        this.archivedProjects = this.archivedProjects.filter(project => project.id !== id);
        this.versions.delete(id);
    },

    put(project, version) {
        const list = project.isArchived ? this.archivedProjects : this.activeProjects;
        const index = list.findIndex(item => item.id === project.id);
        if (index >= 0) {
            list[index] = project;
        } else {
            this.remove(project.id);
            (project.isArchived ? this.archivedProjects : this.activeProjects).push(project);
        }
        this.versions.set(project.id, version);
    },

    async saveProject(project) {
        const version = this.versions.get(project.id);
        const previous = version ? this.findById(project.id) : null;
        const error = projectDateError(project, previous) || projectClassificationError(project, previous);
        if (error) throw Object.assign(new Error(error), { status: 400 });
        const result = version ? await db.updateProject(project, version) : await db.createProject(project);
        this.put(project, result.version);
    },

    findById(id) {
        return this.activeProjects.find(project => project.id === id)
            || this.archivedProjects.find(project => project.id === id);
    },
};
