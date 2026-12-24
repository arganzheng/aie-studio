import { NO_PROJECT_ID, type Project } from '../types';

// Model: web.NewSession — the project the page shows: the one asked for, or,
// when that can't be picked (archived, removed), No Project. A server from
// before No Project doesn't list it; then it is the project on screen or the
// first one, so what the page says is always one of its choices.
export function newSessionProject(projects: readonly Project[], wanted: string, activeId: string | null): string {
  const visible = projects.filter((p) => !p.archived);
  const pick = [wanted, NO_PROJECT_ID, activeId].find((id) => visible.some((p) => p.id === id));
  return pick ?? visible[0]?.id ?? NO_PROJECT_ID;
}
