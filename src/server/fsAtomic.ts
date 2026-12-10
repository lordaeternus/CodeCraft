import fs from 'node:fs';
import path from 'node:path';

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [15, 30, 60, 60];

function pause(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const until = Date.now() + ms; while (Date.now() < until) { /* espera curta */ } }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Grava o arquivo de forma atômica (temporário + rename). No Windows o rename pode falhar por instantes
 * (EPERM/EACCES/EBUSY) quando antivírus ou outro processo segura o destino: tenta de novo até 4 vezes
 * e, por fim, copia sobre o destino. O temporário sempre é removido.
 */
export function atomicWriteFileSync(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'w' });
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temp, filePath); return; }
      catch (error) {
        const code = codeOf(error);
        if (!code || !RETRYABLE.has(code)) throw error;
        if (attempt < RETRY_DELAYS_MS.length) { pause(RETRY_DELAYS_MS[attempt]); continue; }
        // Último recurso: copia o conteúdo sobre o destino; se também falhar, o erro original é o que importa.
        try { fs.copyFileSync(temp, filePath); return; } catch { throw error; }
      }
    }
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* temporário já removido ou preso: nada a fazer */ }
  }
}
