import { RACES, RACE_LABEL, faceUrl } from '../../shared/races';
import { cameraBus, type LabelMode } from '../game/cameraBus';
import { store } from '../store';
import { nextLabelMode } from './hudLogic';

const labels: Record<LabelMode, string> = { full: 'Completo', compact: 'Compacto', active: 'Só ativos' };

export function MapControls({ labelMode }: { labelMode: LabelMode }) {
  return (
    <div className="map-controls" role="group" aria-label="Controles do mapa">
      <button type="button" className="btn-secondary" aria-label="Aproximar" onClick={cameraBus.zoomIn}>+</button>
      <button type="button" className="btn-secondary" aria-label="Afastar" onClick={cameraBus.zoomOut}>−</button>
      <button type="button" className="btn-secondary" aria-label="Enquadrar ilha inteira" onClick={cameraBus.resetView}>⌖</button>
      <button type="button" className="btn-secondary" onClick={() => store.set({ labelMode: nextLabelMode(labelMode) })}>Rótulos: {labels[labelMode]}</button>
      <button type="button" className="btn-secondary" aria-label="Legenda e atalhos" popoverTarget="map-help">?</button>
      <section id="map-help" className="panel map-help" popover="auto" aria-labelledby="map-help-title">
        <h2 id="map-help-title">Legenda e atalhos</h2>
        <dl>
          <dt><span className="role-chip" data-role="lider">LÍDER</span></dt><dd>Coordena a missão.</dd>
          <dt><span className="role-chip" data-role="implementador">IMPLEMENTADOR</span></dt><dd>Faz as alterações.</dd>
          <dt><span className="role-chip" data-role="revisor">REVISOR</span></dt><dd>Confere o trabalho.</dd>
          <dt><span className="role-chip" data-role="batedor">BATEDOR</span></dt><dd>Pesquisa e investiga.</dd>
          <dt>Exclamação (!)</dt><dd>Precisa de você.</dd>
          <dt>Fogo</dt><dd>A missão falhou.</dd>
          <dt>Ouro</dt><dd>Missão concluída.</dd>
        </dl>
        <p className="race-row">{RACES.map((race) => <img key={race} src={faceUrl(race, 'Blue')} alt={RACE_LABEL[race]} title={RACE_LABEL[race]} width={28} height={28} />)}</p>
        <p>A raça de cada herói é sorteada. O papel aparece na etiqueta colorida e a camisa tem a cor do projeto.</p>
        <p><kbd>Ctrl+K</kbd> Buscar · <kbd>Ctrl+D</kbd> Decisões · <kbd>Alt+V</kbd> ou <kbd>V</kbd> Mapa/Quadro/Arena · <kbd>Esc</kbd> Fechar</p>
        <p>Use a roda do mouse para ajustar o zoom e arraste para mover o mapa.</p>
      </section>
    </div>
  );
}
