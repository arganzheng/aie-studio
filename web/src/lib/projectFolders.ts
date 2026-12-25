// Model: entity Project.extraPaths — the folders a project spans besides its
// primary `path`. Provided once by the App (every project, keyed by primary
// path) so deep renderers such as chat links can find a project's other
// folders from the `projectPath` they already have, without one more prop
// threaded through every panel.
import { createContext, useContext } from 'react';

export const ProjectFoldersContext = createContext<ReadonlyMap<string, readonly string[]>>(new Map());

const NONE: readonly string[] = [];

export function useExtraPaths(projectPath: string | null | undefined): readonly string[] {
  const map = useContext(ProjectFoldersContext);
  return (projectPath && map.get(projectPath)) || NONE;
}

// Primary path → project id, for the same deep renderers.
export const ProjectIdsContext = createContext<ReadonlyMap<string, string>>(new Map());

export function useProjectId(projectPath: string | null | undefined): string | undefined {
  const map = useContext(ProjectIdsContext);
  return projectPath ? map.get(projectPath) : undefined;
}

const idCache = new WeakMap<object, Map<string, string>>();
export function projectIdsMap(projects: readonly { id: string; path: string }[]): Map<string, string> {
  let m = idCache.get(projects);
  if (!m) { m = new Map(projects.map((p) => [p.path, p.id])); idCache.set(projects, m); }
  return m;
}

// Primary path → extra folders, for the projects that have any. Cached per
// projects array so the context value only changes when the list does.
const cache = new WeakMap<object, Map<string, readonly string[]>>();
export function projectFoldersMap(projects: readonly { path: string; extraPaths?: string[] }[]): Map<string, readonly string[]> {
  const hit = cache.get(projects);
  if (hit) return hit;
  const m = new Map<string, readonly string[]>();
  cache.set(projects, m);
  for (const p of projects) if (p.extraPaths?.length) m.set(p.path, p.extraPaths);
  return m;
}
