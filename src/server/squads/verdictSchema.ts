import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../fsAtomic';

/** JSON Schema do veredito estruturado da revisão (`thread start --output-schema`). */
export const REVIEW_VERDICT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['APROVADO', 'AJUSTES_NECESSARIOS'] },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'detail'],
        properties: {
          severity: { type: 'string', enum: ['critico', 'alto', 'medio', 'baixo'] },
          file: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
  },
} as const;

const SCHEMA_TEXT = `${JSON.stringify(REVIEW_VERDICT_SCHEMA, null, 2)}\n`;

/**
 * Garante `<dataDir>/schemas/review-verdict.json` e devolve o caminho absoluto.
 * Só grava quando o arquivo não existe ou o conteúdo difere do esperado.
 */
export function ensureVerdictSchemaFile(dataDir: string): string {
  const file = path.resolve(dataDir, 'schemas', 'review-verdict.json');
  let current: string | null = null;
  try { current = fs.readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (current !== SCHEMA_TEXT) atomicWriteFileSync(file, SCHEMA_TEXT);
  return file;
}
