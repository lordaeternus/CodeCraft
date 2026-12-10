const hex = (byte: number) => byte.toString(16).padStart(2, '0');

/** Gera um id único. Funciona fora de contexto seguro (ex.: abrir pelo IP da rede local), onde `crypto.randomUUID` não existe. */
export function randomId(): string {
  const cryptoApi = globalThis.crypto as Partial<Crypto> | undefined;
  try {
    const uuid = cryptoApi?.randomUUID?.();
    if (typeof uuid === 'string' && uuid) return uuid;
  } catch { /* segue para o próximo recurso */ }
  try {
    if (typeof cryptoApi?.getRandomValues === 'function') {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40; // versão 4
      bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122
      const h = Array.from(bytes, hex);
      return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`;
    }
  } catch { /* último recurso abaixo */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}
