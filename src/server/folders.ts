import fs from 'node:fs';
import path from 'node:path';
import type { T3Project } from './t3/api';

export function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

export function isInside(parent: string, child: string): boolean {
  if (!parent || !child) return false;
  const relative = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function subfolderNames(rootFolder: string): string[] {
  if (!rootFolder) return [];
  try {
    return fs.readdirSync(rootFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EPERM' || code === 'EACCES') return [];
    throw error;
  }
}

export function listFolders(rootFolder: string, projects: T3Project[], hidden: string[]) {
  const folders = subfolderNames(rootFolder).map((name) => {
    const folderPath = path.join(rootFolder, name);
    const projectId = projects.find((project) => project.archivedAt === null && samePath(project.workspaceRoot, folderPath))?.id ?? null;
    return { name, path: folderPath, projectId, visible: projectId !== null && !hidden.includes(projectId) };
  });
  const otherProjects = projects
    .filter((project) => project.archivedAt === null && !folders.some((folder) => samePath(project.workspaceRoot, folder.path)))
    .map(({ title, workspaceRoot, id }) => ({ name: title, path: workspaceRoot, projectId: id, visible: !hidden.includes(id) }));
  return { rootFolder, folders, otherProjects };
}
