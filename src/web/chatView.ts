/** Cronômetro mm:ss da missão. */
export const clockLabel = (seconds: number): string =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

/** Tempo restante do limite de uso: segundos abaixo de 1 min, minutos acima. */
export const limitRemainingLabel = (remainingMs: number): string =>
  remainingMs < 60_000 ? `${Math.ceil(remainingMs / 1000)} s` : `${Math.ceil(remainingMs / 60_000)} min`;
