import { describe, expect, it } from 'vitest';
import { demoEnergy, demoModels } from './demo';
import { energyAlertLevel, energyMeterLevel, energyResetText, energyStatusLabel, findEnergyAlternative, missionEnergyWarning } from './energyView';

const [claude, , pi] = demoEnergy.providers;
const limitedPi = { ...pi, status: 'limite_atingido' as const };
const unavailable = { ...pi, status: 'indisponivel' as const };

describe('apresentação de energia', () => {
  it('traduz os quatro estados', () => {
    expect([pi, claude, limitedPi, unavailable].map(({ status }) => energyStatusLabel(status)))
      .toEqual(['Pronto', 'Uso alto', 'Limite atingido', 'Indisponível']);
  });

  it('mostra a duração restante ou a data e hora local da recarga', () => {
    const now = Date.parse('2026-12-05T18:00:00Z');
    expect(energyResetText('2026-12-05T20:10:00Z', now)).toBe('Recarrega em 2h 10min');
    expect(energyResetText('2026-12-05T20:00:00Z', now)).toBe('Recarrega em 2h');
    expect(energyResetText('2026-12-05T18:00:01Z', now)).toBe('Recarrega em 1min');
    const expected = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    for (const iso of ['2026-12-05T17:00:00Z', '2026-12-07T20:00:00Z']) {
      expect(energyResetText(iso, now)).toBe(`Recarga: ${expected.format(new Date(iso))}`);
    }
    expect(energyResetText(null, now)).toBeNull();
    expect(energyResetText('inválido', now)).toBeNull();
  });

  it('muda a cor do medidor nos limiares inclusivos de 80% e 95%', () => {
    expect([0, 79.9, 80, 94.9, 95, 100].map(energyMeterLevel))
      .toEqual(['normal', 'normal', 'amber', 'amber', 'red', 'red']);
  });

  it('mostra o alerta mais grave e ignora provedores indisponíveis', () => {
    expect(energyAlertLevel([])).toBe('none');
    expect(energyAlertLevel([pi, unavailable])).toBe('none');
    expect(energyAlertLevel([pi, claude])).toBe('amber');
    expect(energyAlertLevel([claude, limitedPi])).toBe('red');
  });

  it('explica o aviso da missão, inclusive quando o limite não tem medidor', () => {
    expect(missionEnergyWarning(claude)).toBe('Claude está com 84% da cota de Sessão usada.');
    expect(missionEnergyWarning({ ...claude, status: 'limite_atingido' }))
      .toBe('Claude atingiu o limite de uso (84% da cota de Sessão usada).');
    expect(missionEnergyWarning(limitedPi)).toBe('Pi atingiu o limite de uso.');
    expect(missionEnergyWarning(pi)).toBeNull();
    expect(missionEnergyWarning(unavailable)).toBeNull();
    expect(missionEnergyWarning(undefined)).toBeNull();
  });

  it('seleciona só o primeiro favorito disponível na instância recomendada', () => {
    const alternative = demoEnergy.recommendedAlternative;
    const gemini = demoModels.favorites.find(({ provider }) => provider === 'antigravity')!;
    const missing = { ...gemini, model: 'modelo-removido' };
    const other = { ...gemini, model: 'gemini-flash' };
    expect(findEnergyAlternative(alternative, [missing, gemini, other], [...demoModels.all, other])).toBe(gemini);
    expect(findEnergyAlternative(alternative, [missing], demoModels.all)).toBeUndefined();
    expect(findEnergyAlternative(alternative, [{ ...gemini, provider: 'antigravity-2' }], demoModels.all)).toBeUndefined();
    expect(findEnergyAlternative(null, demoModels.favorites, demoModels.all)).toBeUndefined();
  });
});
