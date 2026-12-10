import type { WorkflowRow } from '../../shared/types';
import type { RunT3 } from './cli';

function field(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 240) : '';
}

function parseWorkflows(stdout: string): WorkflowRow[] {
  const output = stdout.trim();
  if (!output) return [];
  if (output.startsWith('[') || output.startsWith('{')) {
    let value: unknown;
    try { value = JSON.parse(output); } catch { return []; }
    const rows: unknown = Array.isArray(value) ? value : value && typeof value === 'object'
      ? ('items' in value ? value.items : 'workflows' in value ? value.workflows : undefined) : undefined;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row: unknown): WorkflowRow[] => {
      if (!row || typeof row !== 'object' || !('id' in row) || !('status' in row)) return [];
      const id = field(row.id);
      const status = field(row.status);
      return id && status ? [{ id, status, title: ('title' in row && field(row.title)) || id,
        detail: 'detail' in row ? field(row.detail) : '' }] : [];
    });
  }

  return output.split(/\r?\n/).flatMap((line): WorkflowRow[] => {
    const [id, status, title, detail] = line.trim().split(/\t+| {2,}/).map(field);
    if (!id || !status || /^id$/i.test(id) || !/^[\w:./-]+$/.test(id) || !/^[\w-]+$/.test(status)) return [];
    return [{ id, status, title: title || id, detail: detail || '' }];
  });
}

export async function listWorkflows(getRunT3: () => RunT3 | null): Promise<{ ok: true; items: WorkflowRow[]; available: boolean }> {
  const unavailable = { ok: true as const, items: [], available: false };
  try {
    const runT3 = getRunT3();
    if (!runT3) return unavailable;
    const result = await runT3(['workflow', 'list'], undefined, 5000);
    if (result.code !== 0) return unavailable;
    return { ok: true, items: parseWorkflows(result.stdout), available: true };
  } catch {
    return unavailable;
  }
}
