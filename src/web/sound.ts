import { store } from './store';

type SoundKind = 'moeda' | 'alerta' | 'falha';

let context: AudioContext | undefined;

export function unlockAudio(): void {
  try {
    const audio = context ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  } catch { /* Som indisponível ou bloqueado pelo navegador. */ }
}

export function playSound(kind: SoundKind): void {
  if (store.get().muted) return;
  try {
    const audio = context ??= new AudioContext();
    if (audio.state === 'suspended') {
      void audio.resume().then(() => playNotes(audio, kind)).catch(() => {});
    } else {
      playNotes(audio, kind);
    }
  } catch { /* Som indisponível ou bloqueado pelo navegador. */ }
}

function playNotes(audio: AudioContext, kind: SoundKind): void {
  if (audio.state !== 'running' || store.get().muted) return;

  const now = audio.currentTime;
  const note = (type: OscillatorType, frequency: number, offset: number, duration: number, endFrequency?: number) => {
    const start = now + offset;
    const end = start + duration;
    const attackEnd = start + 0.01;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    if (endFrequency !== undefined) oscillator.frequency.linearRampToValueAtTime(endFrequency, end);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.06, attackEnd);
    const releaseStart = end - 0.04;
    if (releaseStart > attackEnd) gain.gain.setValueAtTime(0.06, releaseStart);
    gain.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(start);
    oscillator.stop(end);
  };

  switch (kind) {
    case 'moeda':
      note('triangle', 988, 0, 0.08);
      note('triangle', 1319, 0.08, 0.16);
      break;
    case 'alerta':
      note('square', 660, 0, 0.12);
      note('square', 880, 0.18, 0.18);
      break;
    case 'falha':
      note('sawtooth', 220, 0, 0.35, 110);
      break;
  }
}
