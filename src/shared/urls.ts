export const DEFAULT_EXTERNAL_SCHEMES: readonly string[] = ['http:', 'https:', 't3code:', 'vscode:'];

function hasControlOrSpace(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0)!;
    // C0, DEL, C1, espaços (inclusive Unicode), separadores de linha/parágrafo e BOM.
    if (code <= 0x20 || (code >= 0x7f && code <= 0xa0) || code === 0x1680 || (code >= 0x2000 && code <= 0x200a)
      || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff) return true;
  }
  return false;
}

/** Links de PR seguros para `href` (só http/https, sem caracteres de controle); os inválidos somem da lista. */
export function pullRequestLinks<T extends { url: string }>(pullRequests: readonly T[]): (T & { href: string })[] {
  return pullRequests.flatMap(pr => {
    const href = safeExternalHref(pr.url, ['http:', 'https:']);
    return href ? [{ ...pr, href }] : [];
  });
}

/** Devolve a URL só se for segura para um `href`: esquema permitido, sem caracteres de controle nem espaços. */
export function safeExternalHref(
  url: string | null | undefined,
  allowedSchemes: readonly string[] = DEFAULT_EXTERNAL_SCHEMES,
): string | null {
  if (typeof url !== 'string' || !url || hasControlOrSpace(url)) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const protocol = parsed.protocol.toLowerCase();
  return allowedSchemes.some(scheme => scheme.toLowerCase() === protocol) ? url : null;
}
