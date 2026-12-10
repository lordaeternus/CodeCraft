// V7 — gera legendas (captions-data.js), grade de batidas (beats-data.js) e curva de ducking (ducking.json).
// Uso (raiz do repo): node docs/video/scripts/build_timing.mjs [--verbose]
// Node 24, sem dependências. Caminhos resolvidos a partir deste arquivo. Sai com código != 0 se alguma validação falhar.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = path.resolve(HERE, '..');
const A = (...p) => path.join(VIDEO, 'assets', ...p);
const VERBOSE = process.argv.includes('--verbose');

const MAX_CHARS = 22;          // texto com espaços
const MAX_WORDS = 4;
const PAUSE_BREAK = 0.18;      // pausa que sempre quebra o grupo (s)
const LEAD = 0.06;             // grupo abre um pouco antes da 1ª palavra
const HOLD = 0.45;             // grupo fica na tela depois da última palavra (máx.)
const FIRST_MIN = 0.20;
const LAST_MAX = 58.0;
const BPM = 132;
const FILM_DUR = 60.0;
const MAX_DUCK_POINTS = 120;

const fails = [];
const check = (cond, msg) => { if (!cond) fails.push(msg); };
const r3 = (x) => Math.round(x * 1000) / 1000;
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ---------------------------------------------------------------- entradas
const transcript = readJson(A('transcript.json'));
const script = readJson(path.join(HERE, 'narration-script.json'));
const words = transcript.words;
const acts = transcript.acts;
check(Array.isArray(words) && words.length > 0, 'transcript.words vazio');
check(Array.isArray(acts) && acts.length > 0, 'transcript.acts vazio');

// ---------------------------------------------------------------- alinhamento com a pontuação do roteiro
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const TRAIL = /[.,?!…—]+$/;
const meta = words.map(() => ({ punct: '', hard: false, comma: false, text: '' }));
let wi = 0;
for (const act of script) {
  const tokens = act.text.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (/^[—–-]+$/.test(tok)) { // travessão solto: quebra depois da palavra anterior
      if (wi > 0) meta[wi - 1].hard = true;
      continue;
    }
    const m = tok.match(/[.,?!…]+$/);
    const trail = m ? m[0] : '';
    const core = tok.slice(0, tok.length - trail.length);
    const target = norm(core);
    const start = wi;
    let acc = '';
    while (wi < words.length && acc !== target && target.startsWith(acc + norm(words[wi].text))) {
      acc += norm(words[wi].text);
      wi++;
    }
    if (acc !== target || wi === start) {
      check(false, `alinhamento falhou no token "${tok}" (palavra ${start}: "${words[start]?.text}")`);
      break;
    }
    const pieces = core.split('/');
    for (let k = start; k < wi; k++) {
      meta[k].text = (wi - start > 1 && pieces.length === wi - start)
        ? pieces[k - start] + (k < wi - 1 ? '/' : '')
        : words[k].text;
    }
    const last = meta[wi - 1];
    const disp = trail.replace(/\.{2,}/g, '…');
    last.punct = disp;
    last.text += disp;
    if (/[.?!…]/.test(trail)) last.hard = true;
    else if (trail.includes(',')) last.comma = true;
  }
}
check(wi === words.length, `alinhamento consumiu ${wi} de ${words.length} palavras`);
for (let i = 0; i < words.length; i++) {
  if (!meta[i].text) meta[i].text = words[i].text;
  if (i + 1 < words.length) {
    if (words[i + 1].start - words[i].end >= PAUSE_BREAK - 1e-9) meta[i].hard = true;
    if (words[i + 1].act !== words[i].act) meta[i].hard = true;
  } else meta[i].hard = true;
}

// ---------------------------------------------------------------- agrupamento (programação dinâmica)
const WEAK = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'for', 'your', 'in', 'on', 'by', 'with', 'into', 'from', 'at', 'is', 'one']);
const GLUE = new Set(['t3|code', 'claude|opus', 'gemini|pro', 'ai|chat', 'decision|queue', 'side|by', 'by|side', 'git|worktrees', 'kanban|board', 'trust|checks', 'live|diffs', 'open|source']);
const txt = (k, j) => meta.slice(k, j).map((m) => m.text).join(' ');
function groupCost(k, j) { // palavras [k, j)
  const n = j - k;
  const chars = txt(k, j).length;
  if (n > MAX_WORDS) return Infinity;
  if (n > 1 && chars > MAX_CHARS) return Infinity;
  for (let m = k; m < j - 1; m++) if (meta[m].hard) return Infinity;
  let c = [Infinity, 6, 0.8, 0, 1.0][n];
  if (chars > 19) c += (chars - 19) * 2.5;
  let commas = 0;
  for (let m = k; m < j - 1; m++) if (meta[m].comma) commas++;
  c += commas * 3;
  if (j < words.length && !meta[j - 1].hard) {
    if (meta[j - 1].text.endsWith('/')) return Infinity; // A/B nunca separa
    if (GLUE.has(norm(words[j - 1].text) + '|' + norm(words[j].text))) c += 4;
  }
  const lastCore = meta[j - 1].text.toLowerCase().replace(/[^a-z0-9]/g, '');
  const endsClean = meta[j - 1].hard || meta[j - 1].comma;
  if (!endsClean && WEAK.has(lastCore)) c += 2.5;
  return c;
}
const best = new Array(words.length + 1).fill(Infinity);
const from = new Array(words.length + 1).fill(-1);
best[0] = 0;
for (let j = 1; j <= words.length; j++) {
  for (let k = Math.max(0, j - MAX_WORDS); k < j; k++) {
    if (best[k] === Infinity) continue;
    const c = best[k] + groupCost(k, j);
    if (c < best[j]) { best[j] = c; from[j] = k; }
  }
}
check(best[words.length] !== Infinity, 'agrupamento impossível');
const spans = [];
if (best[words.length] !== Infinity) {
  for (let j = words.length; j > 0; j = from[j]) spans.unshift([from[j], j]);
}

// ---------------------------------------------------------------- tempos dos grupos
const captions = spans.map(([k, j], gi) => ({
  id: `g${gi}`,
  start: 0,
  end: 0,
  words: words.slice(k, j).map((w, o) => ({ text: meta[k + o].text, start: r3(w.start), end: r3(w.end) })),
}));
for (let gi = 0; gi < captions.length; gi++) {
  const g = captions[gi];
  const first = g.words[0].start;
  const last = g.words[g.words.length - 1].end;
  const prevEnd = gi > 0 ? captions[gi - 1].end : 0;
  g.start = r3(Math.max(first - LEAD, prevEnd));
  const nextFirst = gi + 1 < captions.length ? captions[gi + 1].words[0].start : Infinity;
  g.end = r3(Math.max(last, Math.min(last + HOLD, nextFirst - LEAD)));
}

// ---------------------------------------------------------------- validação das legendas
check(captions.length > 20, `poucos grupos (${captions.length})`);
let totalWords = 0;
captions.forEach((g, i) => {
  const n = g.words.length;
  totalWords += n;
  const t = g.words.map((w) => w.text).join(' ');
  check(n >= 1 && n <= MAX_WORDS, `${g.id}: ${n} palavras`);
  check(n === 1 || t.length <= MAX_CHARS, `${g.id}: "${t}" tem ${t.length} caracteres`);
  check(g.start <= g.words[0].start + 1e-9, `${g.id}: start > 1ª palavra`);
  check(g.end >= g.words[n - 1].end - 1e-9, `${g.id}: end < última palavra`);
  check(g.end - g.words[n - 1].end <= 0.6 + 1e-9, `${g.id}: permanece > 0.6 s após a fala`);
  if (i + 1 < captions.length) check(g.end <= captions[i + 1].start + 1e-9, `${g.id}: sobrepõe ${captions[i + 1].id}`);
});
check(totalWords === words.length, `legendas cobrem ${totalWords}/${words.length} palavras`);
check(captions[0].start >= FIRST_MIN - 1e-9, `primeiro grupo em ${captions[0].start} s`);
check(captions[captions.length - 1].end <= LAST_MAX + 1e-9, `último grupo termina em ${captions[captions.length - 1].end} s`);

// ---------------------------------------------------------------- batidas
let beats = null;
let beatSource = 'grade 132 BPM';
try {
  const b = readJson(A('beats', 'music_8bit.json'));
  if (b && b.ok !== false && Array.isArray(b.beatTimes) && b.beatTimes.length) {
    beats = b.beatTimes.map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x <= FILM_DUR).map(r3);
    beatSource = `music_8bit.json (${b.bpm} BPM)`;
  }
} catch { /* arquivo ausente: usa a grade */ }
if (!beats || !beats.length) {
  beats = [];
  for (let i = 0; i * (60 / BPM) < FILM_DUR - 1e-9; i++) beats.push(r3(i * (60 / BPM)));
}
beats.sort((x, y) => x - y);
check(beats.length >= 100, `batidas: ${beats.length}`);

// ---------------------------------------------------------------- ducking
const V_HI = 0.72, V_START = 0.78, V_FANFARE = 0.78, V_VOICE = 0.24;
const FALL = 0.15, PRE = 0.12, TAIL = 0.04;
const pts = [];
const push = (t, v) => {
  t = r3(Math.min(FILM_DUR, Math.max(0, t))); v = r3(v);
  const prev = pts[pts.length - 1];
  if (prev && t <= prev.t + 1e-9) return;
  pts.push({ t, v });
};
push(0, V_START);
acts.forEach((act, i) => {
  const fallStart = act.speechStart - PRE;
  if (i === 0) push(fallStart, V_START);
  push(fallStart + FALL, V_VOICE);
  const holdEnd = act.speechEnd + TAIL;
  push(holdEnd, V_VOICE);
  if (i + 1 < acts.length) {
    const nextFall = acts[i + 1].speechStart - PRE;
    const gap = nextFall - holdEnd;
    const riseDur = Math.min(0.25, gap / 2);
    if (riseDur >= 0.04) {
      const hi = V_VOICE + (V_HI - V_VOICE) * (riseDur / 0.25);
      push(holdEnd + riseDur, hi);
      push(nextFall, hi);
    }
  } else {
    push(holdEnd + 0.35, V_FANFARE); // fanfarra de vitória sem ducking
    push(59.2, V_FANFARE);
    push(FILM_DUR, 0);
  }
});
const ducking = { version: 1, lanes: [{ target: 'volume', points: pts }] };
const at = (x) => {
  for (let i = 0; i + 1 < pts.length; i++) {
    if (x >= pts[i].t && x <= pts[i + 1].t) {
      const k = (x - pts[i].t) / ((pts[i + 1].t - pts[i].t) || 1);
      return pts[i].v + k * (pts[i + 1].v - pts[i].v);
    }
  }
  return pts[pts.length - 1].v;
};
check(pts.length >= 4 && pts.length <= MAX_DUCK_POINTS, `ducking com ${pts.length} pontos`);
check(pts.every((p, i) => p.v >= 0 && p.v <= 1 && (i === 0 || p.t > pts[i - 1].t)), 'ducking: tempos/valores inválidos');
check(pts[0].t === 0 && pts[pts.length - 1].t === FILM_DUR, 'ducking não cobre 0..60');
let worstSpeech = 0;
for (const w of words) {
  const v = at(w.start);
  worstSpeech = Math.max(worstSpeech, at((w.start + w.end) / 2));
  check(v <= 0.40, `ducking alto (${v.toFixed(2)}) na palavra "${w.text}" em ${w.start}`);
  check(at((w.start + w.end) / 2) <= 0.30, `ducking > 0.30 no meio de "${w.text}"`);
}
check(at(55.0) >= 0.72 && at(59.0) >= 0.72, 'fanfarra abaixo de 0.72');
check(at(59.999) <= 0.05, 'sem fade até 0');

// ---------------------------------------------------------------- saída
if (fails.length) {
  console.error(`build_timing: ${fails.length} falha(s):`);
  for (const f of fails.slice(0, 40)) console.error(`  - ${f}`);
  process.exit(1);
}
const capsJs = 'window.__CODECRAFT_CAPTIONS = [\n' + captions.map((g) => '  ' + JSON.stringify(g)).join(',\n') + '\n];\n';
const beatsJs = 'window.__CODECRAFT_BEATS = ' + JSON.stringify(beats) + ';\n';
fs.writeFileSync(A('captions-data.js'), capsJs);
fs.writeFileSync(A('beats-data.js'), beatsJs);
fs.writeFileSync(A('ducking.json'), JSON.stringify(ducking, null, 1) + '\n');
// Mantém o data-automation de #audio-bgm no index.html igual ao ducking.json recém-gerado (senão o render usaria a curva antiga).
const INDEX = path.join(path.dirname(A('ducking.json')), '..', 'index.html');
if (fs.existsSync(INDEX)) {
  const html = fs.readFileSync(INDEX, 'utf8');
  const re = /(<audio\b[^>]*\bid="audio-bgm"[^>]*\bdata-automation=")[^"]*(")/;
  if (!re.test(html)) { console.error('ERRO: #audio-bgm sem data-automation no index.html'); process.exit(1); }
  const synced = html.replace(re, `$1${JSON.stringify(ducking).replace(/"/g, '&quot;')}$2`);
  if (synced !== html) { fs.writeFileSync(INDEX, synced); console.log('  index.html: data-automation de #audio-bgm sincronizado'); }
}

if (VERBOSE) for (const g of captions) console.log(`${g.id.padEnd(4)} ${g.start.toFixed(2)}-${g.end.toFixed(2)}  ${g.words.map((w) => w.text).join(' ')}`);
const sizes = [0, 0, 0, 0, 0];
captions.forEach((g) => sizes[g.words.length]++);
const maxLen = Math.max(...captions.map((g) => g.words.map((w) => w.text).join(' ').length));
console.log(`build_timing: OK`);
console.log(`  legendas: ${captions.length} grupos (1p=${sizes[1]} 2p=${sizes[2]} 3p=${sizes[3]} 4p=${sizes[4]}), máx ${maxLen} caracteres, ${captions[0].start}s..${captions[captions.length - 1].end}s`);
console.log(`  batidas: ${beats.length} (${beatSource})`);
console.log(`  ducking: ${pts.length} pontos, pior volume no meio das falas ${worstSpeech.toFixed(2)}, v(57.5)=${at(57.5).toFixed(2)}`);
