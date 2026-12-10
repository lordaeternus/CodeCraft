const imageTypes = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
const sizeFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const mib = 1024 * 1024;

export const attachmentLimitNotice = 'Você pode adicionar até 8 anexos por mensagem.';

export function attachmentSlots(current: number, incoming: number) {
  const accepted = Math.min(incoming, Math.max(0, 8 - current));
  return { accepted, overflow: incoming > accepted };
}

/** Tenta de novo uma vez quando o servidor responde 429 (envios simultâneos demais). */
export async function retryBusyUpload<T extends { ok: true } | { ok: false; error: string; status?: number }>(
  upload: () => Promise<T>, signal: AbortSignal,
): Promise<T> {
  const result = await upload();
  if (result.ok || result.status !== 429 || signal.aborted) return result;
  await new Promise(resolve => setTimeout(resolve, 500));
  return signal.aborted ? result : upload();
}

export function attachmentView(file: Pick<File, 'type' | 'size'>) {
  const mimeType = file.type || 'application/octet-stream';
  const kind = imageTypes.has(mimeType) ? 'image' : mimeType.startsWith('video/') ? 'video' : 'file';
  const limitMiB = kind === 'image' ? 10 : 50;
  const size = file.size >= mib ? `${sizeFormat.format(file.size / mib)} MiB`
    : file.size >= 1024 ? `${sizeFormat.format(file.size / 1024)} KiB` : `${file.size} B`;
  return {
    kind, mimeType, size,
    warning: kind === 'video' ? 'A IA recebe o arquivo, mas pode não conseguir assistir ao vídeo.' : null,
    error: file.size === 0 ? 'O anexo está vazio.' : file.size > limitMiB * mib ? `O anexo passou de ${limitMiB} MiB.` : null,
  };
}

/** Valida os arquivos ANTES de aplicar o limite de anexos: inválidos não consomem vagas. */
export function pickAttachments<T extends Pick<File, 'name' | 'type' | 'size'>>(files: readonly T[], used: number) {
  const valid: { file: T; display: ReturnType<typeof attachmentView> }[] = [];
  const rejected: { name: string; error: string }[] = [];
  for (const file of files) {
    const display = attachmentView(file);
    if (display.error) rejected.push({ name: file.name, error: display.error });
    else valid.push({ file, display });
  }
  const { accepted, overflow } = attachmentSlots(used, valid.length);
  return { accepted: valid.slice(0, accepted), rejected, overflow };
}
