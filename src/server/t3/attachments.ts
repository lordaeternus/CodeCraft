import { randomUUID } from 'node:crypto';
import type { ChatAttachmentRef } from '../../shared/types';
import type { CommandResult, requestRpc as rpc } from './commands';

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const isImageAttachment = (mimeType: string) => imageMimeTypes.has(mimeType);
const imageMimeTypes = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
type Meta = Omit<ChatAttachmentRef, 'type' | 'id'>;

export function validateAttachmentMeta({ name, mimeType, sizeBytes }: Record<keyof Meta, unknown>):
  { ok: true; type: ChatAttachmentRef['type'] } | { ok: false; error: string } {
  if (typeof name !== 'string' || /^\.*$/.test(name.trim()) || name.length > 200 || /[/\\\p{Cc}]/u.test(name)) {
    return { ok: false, error: 'Nome de anexo inválido: use de 1 a 200 caracteres, sem barras, sem caracteres de controle e não apenas pontos.' };
  }
  if (typeof mimeType !== 'string' || mimeType.length > 100 || !/^[\w!#$%&'+.^`|~-]+\/[\w!#$%&'+.^`|~-]+$/.test(mimeType) || /\s/.test(mimeType)) {
    return { ok: false, error: 'Tipo de arquivo inválido.' };
  }
  const type = isImageAttachment(mimeType) ? 'image' : 'file';
  const limit = type === 'image' ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_ATTACHMENT_BYTES;
  if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > limit) {
    return { ok: false, error: `O anexo não pode estar vazio nem passar de ${limit / (1024 * 1024)} MiB.` };
  }
  return { ok: true, type };
}

export function validAttachmentId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 200 && !!id.trim() && !/\p{Cc}/u.test(id);
}

const rejected = { ok: false, failure: 'rejected', message: 'O T3 Code não aceitou o anexo.' } as const;
const failedUpload = { ok: false, failure: 'rejected', message: 'Não foi possível enviar o arquivo ao T3 Code.' } as const;
const uploadPrefix = '/api/attachments/upload/';
/** Em falhas de conexão (T3 Code fechado, sem resposta, sem permissão) a mensagem do T3 explica melhor que a genérica. */
function failureMessage(result: Exclude<CommandResult, { ok: true }>, fallback: string): string {
  return result.failure !== 'rejected' && result.message ? result.message : fallback;
}

type RpcDeps = { origin: string; token: string; requestRpc: typeof rpc };
export type UploadResult = { ok: true; attachment: ChatAttachmentRef } | Exclude<CommandResult, { ok: true }>;

export async function uploadAttachment({ origin, token, meta, bytes, requestRpc, fetcher }: RpcDeps & {
  meta: Meta; bytes: Uint8Array<ArrayBuffer>; fetcher: typeof fetch;
}): Promise<UploadResult> {
  const validation = validateAttachmentMeta(meta);
  if (!validation.ok || bytes.byteLength !== meta.sizeBytes) return rejected;
  const { type } = validation;
  const { name, mimeType, sizeBytes } = meta;
  try {
    const prepared = await requestRpc(origin, token, 'attachments.createUploadUrl', { type, name, mimeType, sizeBytes });
    if (!prepared.ok) return { ...rejected, failure: prepared.failure, message: failureMessage(prepared, rejected.message) };
    const { attachmentId, relativeUrl } = (prepared.value ?? {}) as { attachmentId?: unknown; relativeUrl?: unknown };
    if (!validAttachmentId(attachmentId) || typeof relativeUrl !== 'string' || !relativeUrl.startsWith(uploadPrefix)) return rejected;
    const target = origin + relativeUrl;
    if (!new URL(target).pathname.startsWith(uploadPrefix)) return rejected;
    const response = await fetcher(target, {
      method: 'POST', body: bytes, headers: { 'Content-Length': String(sizeBytes) },
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 204) return failedUpload;
    return { ok: true, attachment: { type, id: attachmentId, name, mimeType, sizeBytes } };
  } catch {
    return failedUpload;
  }
}

export async function dispatchMessageWithAttachments({ origin, token, threadId, text, attachments, requestRpc, newId = randomUUID }: RpcDeps & {
  threadId: string; text: string; attachments: ChatAttachmentRef[]; newId?: () => string;
}): Promise<CommandResult> {
  const result = await requestRpc(origin, token, 'orchestration.dispatchCommand', {
    type: 'message.dispatch', commandId: newId(), threadId, messageId: newId(), text, attachments,
  });
  return result.ok ? { ok: true } : { ok: false, failure: result.failure, message: failureMessage(result, 'O T3 Code não aceitou a mensagem com anexos.') };
}
