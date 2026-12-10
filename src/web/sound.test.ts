import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

test('retoma o áudio suspenso antes de agendar o som da moeda', async () => {
  let finishResume!: () => void;
  const resumed = new Promise<void>((resolve) => { finishResume = resolve; });
  const start = vi.fn();
  const oscillator = () => ({
    type: '', frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start, stop: vi.fn(),
  });
  const audio = {
    state: 'suspended',
    currentTime: 0,
    resume: vi.fn(() => resumed),
    createOscillator: vi.fn(oscillator),
    createGain: () => ({
      gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, connect: vi.fn(),
    }),
  };
  vi.stubGlobal('AudioContext', class { constructor() { return audio; } });
  const { playSound } = await import('./sound');

  playSound('moeda');
  expect(audio.resume).toHaveBeenCalledOnce();
  expect(audio.createOscillator).not.toHaveBeenCalled();

  audio.state = 'running';
  audio.currentTime = 2;
  finishResume();
  await resumed;

  expect(start.mock.calls).toEqual([[2], [2 + 0.08]]);
  expect(audio.createOscillator.mock.results.map(({ value }) => [
    value.type, value.frequency.setValueAtTime.mock.calls[0],
  ])).toEqual([
    ['triangle', [988, 2]],
    ['triangle', [1319, 2 + 0.08]],
  ]);
});
