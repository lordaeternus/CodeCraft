import { describe, expect, it, vi } from 'vitest';
import { attachmentSlots, attachmentView, pickAttachments, retryBusyUpload } from './attachmentView';

const mib = 1024 * 1024;

describe('apresentação dos anexos', () => {
  it('formata tamanhos em português e classifica imagens permitidas', () => {
    expect(attachmentView({ type: 'image/jpeg', size: 1.5 * mib })).toMatchObject({
      kind: 'image', size: '1,5 MiB', warning: null, error: null,
    });
    expect(attachmentView({ type: 'image/svg+xml', size: 1024 })).toMatchObject({ kind: 'file', size: '1 KiB' });
    expect(attachmentView({ type: '', size: 5 })).toMatchObject({ kind: 'file', size: '5 B', mimeType: 'application/octet-stream' });
  });

  it('avisa que a IA pode não conseguir assistir ao vídeo', () => {
    expect(attachmentView({ type: 'video/mp4', size: 50 * mib })).toMatchObject({
      kind: 'video', warning: 'A IA recebe o arquivo, mas pode não conseguir assistir ao vídeo.', error: null,
    });
  });

  it('recusa arquivos vazios e acima do limite do tipo', () => {
    expect(attachmentView({ type: '', size: 0 }).error).toBe('O anexo está vazio.');
    expect(attachmentView({ type: 'image/png', size: 10 * mib + 1 }).error).toContain('10 MiB');
    expect(attachmentView({ type: 'video/webm', size: 50 * mib + 1 }).error).toContain('50 MiB');
  });

  it.each([false, true])('aguarda e repete só uma vez a recusa por excesso de envios (cancelado: %s)', async cancel => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const busy = { ok: false, error: 'Muitos anexos sendo enviados ao mesmo tempo. Aguarde um instante.', status: 429 } as const;
      const upload = vi.fn().mockResolvedValue(busy);
      const result = retryBusyUpload(upload, controller.signal);
      await vi.advanceTimersByTimeAsync(499);
      expect(upload).toHaveBeenCalledTimes(1);
      if (cancel) controller.abort();
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual(busy);
      expect(upload).toHaveBeenCalledTimes(cancel ? 1 : 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('não repete outros erros de upload', async () => {
    const failure = { ok: false, error: 'Não foi possível enviar o anexo.' } as const;
    const upload = vi.fn().mockResolvedValueOnce(failure).mockResolvedValueOnce({ ok: true });
    expect(await retryBusyUpload(upload, new AbortController().signal)).toEqual(failure);
    expect(upload).toHaveBeenCalledTimes(1);
    const sameText = { ok: false, error: 'Muitos anexos sendo enviados ao mesmo tempo. Aguarde um instante.', status: 502 } as const;
    const other = vi.fn().mockResolvedValue(sameText);
    expect(await retryBusyUpload(other, new AbortController().signal)).toEqual(sameText);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('permite só os arquivos que cabem no limite de oito', () => {
    expect(attachmentSlots(0, 8)).toEqual({ accepted: 8, overflow: false });
    expect(attachmentSlots(7, 3)).toEqual({ accepted: 1, overflow: true });
    expect(attachmentSlots(8, 1)).toEqual({ accepted: 0, overflow: true });
  });
});

describe('pickAttachments', () => {
  const ok = (name: string) => ({ name, type: 'image/png', size: 100 });
  const empty = (name: string) => ({ name, type: 'image/png', size: 0 });
  it('valida antes de aplicar o limite: inválidos não consomem vagas', () => {
    const files = [empty('a'), empty('b'), ...Array.from({ length: 8 }, (_, i) => ok(`ok${i}`))];
    const result = pickAttachments(files, 0);
    expect(result.rejected.map(({ name }) => name)).toEqual(['a', 'b']);
    expect(result.accepted).toHaveLength(8);
    expect(result.overflow).toBe(false);
  });
  it('respeita as vagas restantes e sinaliza excesso', () => {
    const result = pickAttachments([ok('1'), ok('2'), ok('3')], 6);
    expect(result.accepted.map(({ file }) => file.name)).toEqual(['1', '2']);
    expect(result.overflow).toBe(true);
  });
  it('não aceita nada com o limite cheio', () => {
    expect(pickAttachments([ok('1')], 8)).toMatchObject({ accepted: [], overflow: true });
  });
});
