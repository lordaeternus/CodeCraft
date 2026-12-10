// Uso: node scripts/shot.mjs <nome> [url] [largura,altura]
// Exige "npm run dev" rodando. Grava docs/shots/<nome>.png
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const name = process.argv[2] ?? 'tela';
const url = process.argv[3] ?? 'http://127.0.0.1:5173/?demo=1&freeze=1&canvas=1';
const size = process.argv[4] ?? '1920,1080';
if (!/^[1-9]\d*,[1-9]\d*$/.test(size)) { console.error('Use largura,altura em pixels.'); process.exit(1); }
const out = path.join(root, 'docs', 'shots', name + '.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!edge) { console.error('Edge não encontrado.'); process.exit(1); }
spawnSync(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${size}`, '--virtual-time-budget=10000', '--screenshot=' + out, url], { stdio: 'ignore' });
console.log(fs.existsSync(out) ? 'OK: ' + out : 'ERRO: captura não gerada');
