// Exact classification values, shared by browser and repository.
export const PROJECT_TYPES = Object.freeze(['Normal', 'Rápido', 'Super Rápido']);
export const PROJECT_SECTORS = Object.freeze(['Interno', 'Externo']);

export function projectClassificationError(project, previous = null) {
    if (!(previous && project.type === previous.type) && !PROJECT_TYPES.includes(project.type)) {
        return 'Selecione um tipo de projeto válido: Normal, Rápido ou Super Rápido.';
    }
    if (!(previous && project.sector === previous.sector) && !PROJECT_SECTORS.includes(project.sector)) {
        return 'Selecione uma classificação válida: Interno ou Externo.';
    }
    return null;
}
