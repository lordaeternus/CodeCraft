// V9 — audita o MP4 final do vídeo (só mede; não renderiza). Node 24, sem dependências.
// Uso: node docs/video/scripts/verify_final.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VIDEO = path.resolve(HERE, '..');
const REPO = path.resolve(VIDEO, '..', '..');
const MP4 = path.join(VIDEO, 'renders', 'codecraft-social-9x16.mp4');
const SMOKE = path.join(VIDEO, 'renders', 'smoke-arena.mp4');
const QA = path.join(VIDEO, 'renders', 'qa-frames');
const FRAME_TIMES = [0.5, 10.5, 26.2, 31.5, 46.5, 54.0];
const HF = 'hyperframes@0.10.31';

let failures = 0;
function check(name, pass, measured) {
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${measured}`);
  if (!pass) failures++;
}
function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}
function finish(code) {
  process.exit(code);
}

if (!fs.existsSync(MP4)) {
  check('mp4-existe', false, MP4);
  console.log('RESUMO indisponível: MP4 final não encontrado (rode o render antes).');
  finish(1);
}
check('mp4-existe', true, MP4);

// 1) ffprobe
const probe = run('ffprobe', [
  '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', MP4,
]);
let info = null;
try { info = JSON.parse(probe.stdout); } catch { /* tratado abaixo */ }
if (!info) {
  check('ffprobe', false, `saída inválida (status ${probe.status}) ${String(probe.stderr).trim()}`);
  finish(1);
}
const v = info.streams.find((s) => s.codec_type === 'video');
const a = info.streams.find((s) => s.codec_type === 'audio');
const duration = Number(info.format.duration);
const sizeBytes = Number(info.format.size) || fs.statSync(MP4).size;
const sizeMB = sizeBytes / 1048576;

check('video-largura', v?.width === 1080, String(v?.width));
check('video-altura', v?.height === 1920, String(v?.height));
check('video-fps', v?.r_frame_rate === '30/1', String(v?.r_frame_rate));
check('video-codec', v?.codec_name === 'h264', String(v?.codec_name));
check('video-pix_fmt', v?.pix_fmt === 'yuv420p', String(v?.pix_fmt));
check('audio-codec', a?.codec_name === 'aac', String(a?.codec_name));
check('duracao-60s', Number.isFinite(duration) && Math.abs(duration - 60) <= 0.25, `${duration.toFixed(3)}s`);
// Cadência real: conta os frames decodificados do stream de vídeo e mede a duração do próprio stream
// (o contêiner pode ter 60 s de áudio com menos vídeo; r_frame_rate sozinho não prova CFR).
const cf = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames,duration,avg_frame_rate', '-of', 'json', MP4]);
let vs = null; try { vs = JSON.parse(cf.stdout).streams[0]; } catch { /* tratado abaixo */ }
const frames = Number(vs?.nb_read_frames); const vdur = Number(vs?.duration);
check('video-frames-1800', Math.abs(frames - 1800) <= 2, `${frames} frames`);
check('video-stream-60s', Number.isFinite(vdur) && Math.abs(vdur - 60) <= 0.1, `${Number.isFinite(vdur) ? vdur.toFixed(3) : '?'}s`);
check('video-cfr-30', vs?.avg_frame_rate === '30/1', String(vs?.avg_frame_rate));

// 2) hyperframes audio --json
const hfArgs = ['-y', HF, 'audio', MP4, '--json'];
const hf = process.platform === 'win32'
  ? run('npx.cmd', hfArgs, { shell: true })
  : run('npx', hfArgs);
let hfJson = null;
const hfOut = String(hf.stdout);
try {
  hfJson = JSON.parse(hfOut);
} catch {
  const i = hfOut.indexOf('{');
  const j = hfOut.lastIndexOf('}');
  if (i >= 0 && j > i) { try { hfJson = JSON.parse(hfOut.slice(i, j + 1)); } catch { /* ignora */ } }
}
check('hyperframes-audio-json', hfJson !== null && hf.status === 0, `exit=${hf.status} json=${hfJson ? 'valido' : 'invalido'}`);
check('audio-presente', Boolean(a) && hfJson !== null, `stream=${a ? 'sim' : 'nao'} ${a?.sample_rate ?? '?'}Hz ${a?.channels ?? '?'}ch`);
const onsets = hfJson?.items?.[0]?.onsets?.events ?? [];
check('audio-onsets', Array.isArray(onsets) && onsets.length >= 50, `${Array.isArray(onsets) ? onsets.length : 0} onsets detectados`);

// 3) loudness (EBU R128) e true peak
const eb = run('ffmpeg', ['-hide_banner', '-nostats', '-i', MP4, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
const ebErr = String(eb.stderr);
const summary = ebErr.slice(ebErr.lastIndexOf('Summary:'));
const lufs = Number((/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(summary) || [])[1]);
const tp = Number((/True peak:[\s\S]*?Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/.exec(summary) || [])[1]);
check('loudness-integrado', Number.isFinite(lufs) && lufs >= -17.0 && lufs <= -13.0, `${lufs} LUFS (alvo -17.0..-13.0)`);
check('true-peak', Number.isFinite(tp) && tp <= -0.8, `${tp} dBTP (alvo <= -0.8)`);

// 4) silêncio total > 2 s
const sd = run('ffmpeg', ['-hide_banner', '-nostats', '-i', MP4, '-map', '0:a:0', '-af', 'silencedetect=noise=-60dB:d=2', '-f', 'null', '-']);
const silences = (String(sd.stderr).match(/silence_start/g) || []).length;
check('silencio-total-maior-2s', sd.status === 0 && silences === 0, `${silences} trecho(s)`);

// 5) frames de QA do MP4 final
fs.mkdirSync(QA, { recursive: true });
for (const t of FRAME_TIMES) {
  const out = path.join(QA, `final-${t}s.png`);
  try { fs.rmSync(out, { force: true }); } catch { /* ignora */ }
  const r = run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', MP4, '-frames:v', '1', out]);
  const ok = r.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 10_000;
  check(`frame-${t}s`, ok, ok ? `${path.relative(REPO, out)} (${fs.statSync(out).size} bytes)` : `falhou ${String(r.stderr).trim()}`);
}

// 6) remove o smoke
try { fs.rmSync(SMOKE, { force: true }); } catch { /* ignora */ }
check('smoke-arena-removido', !fs.existsSync(SMOKE), path.relative(REPO, SMOKE));

// Resumo
console.log('--- RESUMO ---');
console.log(`resolucao  ${v?.width}x${v?.height}`);
console.log(`fps        ${v?.r_frame_rate}`);
console.log(`duracao    ${duration.toFixed(3)} s`);
console.log(`LUFS int.  ${lufs}`);
console.log(`true peak  ${tp} dBTP`);
console.log(`tamanho    ${sizeMB.toFixed(2)} MB`);
console.log(failures === 0 ? 'RESULTADO: PASS' : `RESULTADO: FAIL (${failures})`);
finish(failures === 0 ? 0 : 1);
