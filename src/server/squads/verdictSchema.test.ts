import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { ensureVerdictSchemaFile, REVIEW_VERDICT_SCHEMA } from './verdictSchema';

const dirs: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-schema-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });

it('Y13: gera data/schemas/review-verdict.json com o esquema do plano', () => {
  const dataDir = tempDir();
  const file = ensureVerdictSchemaFile(dataDir);
  expect(file).toBe(path.resolve(dataDir, 'schemas', 'review-verdict.json'));
  expect(path.isAbsolute(file)).toBe(true);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
    type: 'object', additionalProperties: false, required: ['verdict', 'summary', 'findings'],
    properties: {
      verdict: { type: 'string', enum: ['APROVADO', 'AJUSTES_NECESSARIOS'] },
      summary: { type: 'string' },
      findings: { type: 'array', items: { type: 'object', required: ['severity', 'file', 'detail'], properties: {
        severity: { type: 'string', enum: ['critico', 'alto', 'medio', 'baixo'] }, file: { type: 'string' }, detail: { type: 'string' } } } },
    },
  });
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(REVIEW_VERDICT_SCHEMA)));
});

it('Y13: não reescreve quando o arquivo já está igual e reescreve quando difere', () => {
  const dataDir = tempDir();
  const file = ensureVerdictSchemaFile(dataDir);
  const old = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(file, old, old);
  expect(ensureVerdictSchemaFile(dataDir)).toBe(file);
  expect(fs.statSync(file).mtime.getTime()).toBe(old.getTime());
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{"alterado":true}', 'utf8');
  expect(ensureVerdictSchemaFile(dataDir)).toBe(file);
  expect(fs.readFileSync(file, 'utf8')).toBe(original);
  expect(fs.readdirSync(path.dirname(file))).toEqual(['review-verdict.json']);
});
