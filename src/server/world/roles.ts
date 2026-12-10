import type { Role } from '../../shared/types';

export function normalize(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function inferRole(title: string, isRoot: boolean): Role {
  const text = normalize(title);
  if (text.includes('[rev]')) return 'revisor';
  if (text.includes('[busca]')) return 'batedor';
  if (text.includes('[impl]')) return 'implementador';
  if (text.includes('[plan]') || isRoot) return 'lider';
  if (['revis', 'review', 'audit', 'adversarial', 'inspec'].some(word => text.includes(word))) return 'revisor';
  if (['pesquis', 'research', 'explor', 'investig', 'busca', 'search', 'mapear', 'levantar'].some(word => text.includes(word))) return 'batedor';
  return 'implementador';
}
