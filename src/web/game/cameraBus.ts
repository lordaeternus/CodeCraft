export type LabelMode = 'full' | 'compact' | 'active';

type CameraCommand =
  | { type: 'focusHero' | 'focusProject'; id: string }
  | { type: 'zoomIn' | 'zoomOut' | 'resetView' }
  | { type: 'setLabelMode'; mode: LabelMode };

const listeners = new Set<(command: CameraCommand) => void>();
const emit = (command: CameraCommand) => {
  for (const listener of listeners) listener(command);
};

export const cameraBus = {
  subscribe(listener: (command: CameraCommand) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  focusHero: (id: string) => emit({ type: 'focusHero', id }),
  focusProject: (id: string) => emit({ type: 'focusProject', id }),
  zoomIn: () => emit({ type: 'zoomIn' }),
  zoomOut: () => emit({ type: 'zoomOut' }),
  resetView: () => emit({ type: 'resetView' }),
  setLabelMode: (mode: LabelMode) => emit({ type: 'setLabelMode', mode }),
};
