import { describe, expect, it, vi } from 'vitest';
import { dispatchMessageWithAttachments, uploadAttachment, validateAttachmentMeta } from './attachments';
import type { requestRpc as rpc } from './commands';

const meta = { name: 'captura.png', mimeType: 'image/png', sizeBytes: 3 };
const bytes = new Uint8Array([0, 128, 255]);
const origin = 'http://127.0.0.1:1234';
const token = 'token-teste';
const relativeUrl = '/api/attachments/upload/payload.assinatura';
const attachment = { ...meta, type: 'image', id: 'anexo-1' } as const;

function doubles(url = relativeUrl, status = 204) {
  const requestRpc = vi.fn<typeof rpc>().mockResolvedValue({ ok: true, value: { attachmentId: attachment.id, relativeUrl: url } });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
  return { origin, token, meta, bytes, requestRpc, fetcher };
}

describe('anexos do T3 Code', () => {
  it('classifica imagens permitidas, vídeos e outros arquivos com os limites respectivos', () => {
    const mib = 1024 * 1024;
    for (const mimeType of ['image/gif', 'image/jpeg', 'image/png', 'image/webp']) {
      expect(validateAttachmentMeta({ ...meta, mimeType, sizeBytes: 10 * mib })).toEqual({ ok: true, type: 'image' });
      expect(validateAttachmentMeta({ ...meta, mimeType, sizeBytes: 10 * mib + 1 }).ok).toBe(false);
    }
    for (const mimeType of ['video/webm', 'application/octet-stream', 'image/svg+xml']) {
      expect(validateAttachmentMeta({ ...meta, mimeType, sizeBytes: 50 * mib })).toEqual({ ok: true, type: 'file' });
      expect(validateAttachmentMeta({ ...meta, mimeType, sizeBytes: 50 * mib + 1 }).ok).toBe(false);
    }
  });

  it('recusa metadados inválidos', () => {
    for (const patch of [{ name: '' }, { name: ' ' }, { name: '.' }, { name: '..' }, { name: ' .. ' }, { name: '...' }, { name: 'a/b' }, { name: 'a\\b' }, { name: 'a\u0085b' }, { name: 'a'.repeat(201) },
      { mimeType: '' }, { mimeType: 'vídeo' }, { mimeType: 'image/png\n' }, { mimeType: `video/${'x'.repeat(95)}` },
      { sizeBytes: 0 }, { sizeBytes: 1.5 }, { sizeBytes: NaN }]) {
      expect(validateAttachmentMeta({ ...meta, ...patch })).toMatchObject({ ok: false, error: expect.any(String) });
    }
  });

  it('aceita nomes válidos com espaços nas pontas', () => {
    expect(validateAttachmentMeta({ ...meta, name: ' captura.png ' })).toEqual({ ok: true, type: 'image' });
  });

  it('prepara, envia bytes brutos sem autorização e só então despacha com dois IDs', async () => {
    const deps = doubles();
    const result = await uploadAttachment(deps);
    expect(result).toEqual({ ok: true, attachment });
    if (!result.ok) throw new Error('Anexo não preparado.');
    const newId = vi.fn().mockReturnValueOnce('comando').mockReturnValueOnce('mensagem');
    await expect(dispatchMessageWithAttachments({ ...deps, threadId: 'conversa', text: '', attachments: [result.attachment], newId }))
      .resolves.toEqual({ ok: true });
    expect(deps.requestRpc).toHaveBeenNthCalledWith(1, origin, token, 'attachments.createUploadUrl', { ...meta, type: 'image' });
    expect(deps.fetcher).toHaveBeenCalledWith(origin + relativeUrl, {
      method: 'POST', body: bytes, headers: { 'Content-Length': '3' }, redirect: 'error', signal: expect.any(AbortSignal),
    });
    expect(deps.requestRpc).toHaveBeenNthCalledWith(2, origin, token, 'orchestration.dispatchCommand', {
      type: 'message.dispatch', commandId: 'comando', messageId: 'mensagem', threadId: 'conversa', text: '', attachments: [attachment],
    });
    const [prepare, dispatch] = deps.requestRpc.mock.invocationCallOrder;
    expect(prepare).toBeLessThan(deps.fetcher.mock.invocationCallOrder[0]);
    expect(deps.fetcher.mock.invocationCallOrder[0]).toBeLessThan(dispatch);
  });

  it.each(['https://example.com/credencial', '/api/outra-rota/credencial', '/api/attachments/upload/../../outra-rota'])('recusa URL fora da rota: %s', async (url) => {
    const deps = doubles(url);
    const result = await uploadAttachment(deps);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(url);
    expect(deps.fetcher).not.toHaveBeenCalled();
  });

  it('exige 204 e não expõe a URL assinada nem quando a requisição lança erro', async () => {
    const deps = doubles(relativeUrl, 200);
    const result = await uploadAttachment(deps);
    expect(result.ok).toBe(false);
    deps.fetcher.mockRejectedValue(new Error(relativeUrl));
    await expect(uploadAttachment(deps)).resolves.toEqual(result);
    expect(JSON.stringify(result)).not.toContain(relativeUrl);
  });
});

describe('mensagens de erro de conexão', () => {
  it.each([
    ['offline', 'O T3 Code está fechado.'],
    ['timeout', 'O T3 Code não respondeu a tempo.'],
  ] as const)('preserva a mensagem de %s ao preparar o envio', async (failure, message) => {
    const deps = doubles();
    deps.requestRpc.mockResolvedValue({ ok: false, failure, message });
    expect(await uploadAttachment(deps)).toEqual({ ok: false, failure, message });
    expect(deps.fetcher).not.toHaveBeenCalled();
  });

  it('mantém a mensagem genérica quando o T3 Code recusa o anexo', async () => {
    const deps = doubles();
    deps.requestRpc.mockResolvedValue({ ok: false, failure: 'rejected', message: 'Detalhe interno' });
    expect(await uploadAttachment(deps)).toEqual({ ok: false, failure: 'rejected', message: 'O T3 Code não aceitou o anexo.' });
  });

  it.each([
    ['offline', 'A conexão com o T3 Code caiu.', 'A conexão com o T3 Code caiu.'],
    ['timeout', 'O T3 Code não respondeu a tempo.', 'O T3 Code não respondeu a tempo.'],
    ['rejected', 'Detalhe interno', 'O T3 Code não aceitou a mensagem com anexos.'],
  ] as const)('o envio da mensagem com falha %s devolve a mensagem certa', async (failure, rpcMessage, expected) => {
    const requestRpc = vi.fn<typeof rpc>().mockResolvedValue({ ok: false, failure, message: rpcMessage });
    expect(await dispatchMessageWithAttachments({ origin, token, requestRpc, threadId: 'conversa', text: 'oi', attachments: [attachment] }))
      .toEqual({ ok: false, failure, message: expected });
  });
});
