// Copia a arte usada pelo jogo de assets-src/ para public/assets/ts/ com nomes simples
// e gera public/assets/ts/manifest.json (lista de tudo que o Phaser deve carregar).
//
// Uso: node scripts/copy-assets.mjs
//
// NÃO edite public/assets/ts/ à mão: rode este script de novo.
// A arte é o pacote "Tiny Swords (Free Pack)" de Pixel Frog. Licença: uso pessoal e comercial
// liberado, mas é PROIBIDO redistribuir os arquivos. Por isso public/assets/ts/ e assets-src/
// ficam fora do git (.gitignore).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'assets-src', 'tiny-swords-free-pack', 'Tiny Swords (Free Pack)');
const DEST = path.join(ROOT, 'public', 'assets', 'ts');

const COLORS = ['Blue', 'Red', 'Purple', 'Yellow', 'Black'];

// [chave, caminho de origem (relativo a SRC), larguraDoQuadro, alturaDoQuadro]
// larguraDoQuadro = 0 significa "imagem simples" (não é tira de animação).
const entries = [];
const sheet = (key, src, fw, fh) => entries.push({ key, src, fw, fh });
const image = (key, src) => entries.push({ key, src, fw: 0, fh: 0 });

for (const c of COLORS) {
  const u = `Units/${c} Units`;
  // Peão (192x192 por quadro)
  sheet(`${c}_pawn_idle`, `${u}/Pawn/Pawn_Idle.png`, 192, 192);
  sheet(`${c}_pawn_run`, `${u}/Pawn/Pawn_Run.png`, 192, 192);
  sheet(`${c}_pawn_hammer`, `${u}/Pawn/Pawn_Interact Hammer.png`, 192, 192);
  sheet(`${c}_pawn_pickaxe`, `${u}/Pawn/Pawn_Interact Pickaxe.png`, 192, 192);
  sheet(`${c}_pawn_axe`, `${u}/Pawn/Pawn_Interact Axe.png`, 192, 192);
  sheet(`${c}_pawn_knife`, `${u}/Pawn/Pawn_Interact Knife.png`, 192, 192);
  sheet(`${c}_pawn_run_gold`, `${u}/Pawn/Pawn_Run Gold.png`, 192, 192);
  // Monge
  sheet(`${c}_monk_idle`, `${u}/Monk/Idle.png`, 192, 192);
  sheet(`${c}_monk_run`, `${u}/Monk/Run.png`, 192, 192);
  sheet(`${c}_monk_heal`, `${u}/Monk/Heal.png`, 192, 192);
  sheet(`${c}_monk_heal_fx`, `${u}/Monk/Heal_Effect.png`, 192, 192);
  // Guerreiro
  sheet(`${c}_warrior_idle`, `${u}/Warrior/Warrior_Idle.png`, 192, 192);
  sheet(`${c}_warrior_run`, `${u}/Warrior/Warrior_Run.png`, 192, 192);
  sheet(`${c}_warrior_guard`, `${u}/Warrior/Warrior_Guard.png`, 192, 192);
  sheet(`${c}_warrior_attack1`, `${u}/Warrior/Warrior_Attack1.png`, 192, 192);
  sheet(`${c}_warrior_attack2`, `${u}/Warrior/Warrior_Attack2.png`, 192, 192);
  // Arqueiro
  sheet(`${c}_archer_idle`, `${u}/Archer/Archer_Idle.png`, 192, 192);
  sheet(`${c}_archer_run`, `${u}/Archer/Archer_Run.png`, 192, 192);
  sheet(`${c}_archer_shoot`, `${u}/Archer/Archer_Shoot.png`, 192, 192);
  // Prédios (imagens simples)
  for (const b of ['Castle', 'Barracks', 'Archery', 'Monastery', 'Tower', 'House1', 'House2', 'House3']) {
    image(`${c}_building_${b.toLowerCase()}`, `Buildings/${c} Buildings/${b}.png`);
  }
}
// Lanceiro (guardas do Quartel-General): só azul, quadro 320x320
sheet('Blue_lancer_idle', 'Units/Blue Units/Lancer/Lancer_Idle.png', 320, 320);

// Terreno
sheet('tiles', 'Terrain/Tileset/Tilemap_color1.png', 64, 64);
sheet('tiles_path', 'Terrain/Tileset/Tilemap_color2.png', 64, 64);
image('shadow', 'Terrain/Tileset/Shadow.png');
image('water', 'Terrain/Tileset/Water Background color.png');
sheet('foam', 'Terrain/Tileset/Water Foam.png', 192, 192);
sheet('tree1', 'Terrain/Resources/Wood/Trees/Tree1.png', 192, 256);
sheet('tree2', 'Terrain/Resources/Wood/Trees/Tree2.png', 192, 256);
sheet('tree3', 'Terrain/Resources/Wood/Trees/Tree3.png', 192, 192);
sheet('tree4', 'Terrain/Resources/Wood/Trees/Tree4.png', 192, 192);
sheet('bush1', 'Terrain/Decorations/Bushes/Bushe1.png', 128, 128);
sheet('bush2', 'Terrain/Decorations/Bushes/Bushe2.png', 128, 128);
sheet('bush3', 'Terrain/Decorations/Bushes/Bushe3.png', 128, 128);
sheet('bush4', 'Terrain/Decorations/Bushes/Bushe4.png', 128, 128);
image('rock1', 'Terrain/Decorations/Rocks/Rock1.png');
image('rock2', 'Terrain/Decorations/Rocks/Rock2.png');
image('rock3', 'Terrain/Decorations/Rocks/Rock3.png');
image('rock4', 'Terrain/Decorations/Rocks/Rock4.png');
sheet('water_rock', 'Terrain/Decorations/Rocks in the Water/Water Rocks_01.png', 64, 64);
sheet('water_rock2', 'Terrain/Decorations/Rocks in the Water/Water Rocks_02.png', 64, 64);
sheet('duck', 'Terrain/Decorations/Rubber Duck/Rubber duck.png', 32, 32);
sheet('sheep_idle', 'Terrain/Resources/Meat/Sheep/Sheep_Idle.png', 128, 128);
sheet('sheep_move', 'Terrain/Resources/Meat/Sheep/Sheep_Move.png', 128, 128);
sheet('sheep_grass', 'Terrain/Resources/Meat/Sheep/Sheep_Grass.png', 128, 128);
image('gold_resource', 'Terrain/Resources/Gold/Gold Resource/Gold_Resource.png');
image('gold_stone', 'Terrain/Resources/Gold/Gold Stones/Gold Stone 3.png');
sheet('gold_stone_shine', 'Terrain/Resources/Gold/Gold Stones/Gold Stone 3_Highlight.png', 128, 128);
image('cloud1', 'Terrain/Decorations/Clouds/Clouds_01.png');
image('cloud2', 'Terrain/Decorations/Clouds/Clouds_02.png');
image('cloud3', 'Terrain/Decorations/Clouds/Clouds_03.png');
image('cloud4', 'Terrain/Decorations/Clouds/Clouds_04.png');
// Efeitos
sheet('fx_fire', 'Particle FX/Fire_02.png', 64, 64);
sheet('fx_dust', 'Particle FX/Dust_01.png', 64, 64);
sheet('fx_explosion', 'Particle FX/Explosion_01.png', 192, 192);
// Interface
image('ribbons', 'UI Elements/UI Elements/Ribbons/BigRibbons.png');
image('avatar_lider', 'UI Elements/UI Elements/Human Avatars/Avatars_01.png');
image('avatar_implementador', 'UI Elements/UI Elements/Human Avatars/Avatars_02.png');
image('avatar_revisor', 'UI Elements/UI Elements/Human Avatars/Avatars_03.png');
image('avatar_batedor', 'UI Elements/UI Elements/Human Avatars/Avatars_04.png');
image('icon_swords', 'UI Elements/UI Elements/Swords/Swords.png');

function pngSize(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(24);
  fs.readSync(fd, buf, 0, 24, 0);
  fs.closeSync(fd);
  if (buf.toString('latin1', 1, 4) !== 'PNG') throw new Error('Não é PNG: ' + file);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

if (!fs.existsSync(SRC)) {
  console.error('ERRO: pasta de origem não encontrada: ' + SRC);
  console.error('Baixe o "Tiny Swords (Free Pack)" em https://pixelfrog-assets.itch.io/tiny-swords e descompacte em assets-src/tiny-swords-free-pack/');
  process.exit(1);
}
fs.mkdirSync(DEST, { recursive: true });

const manifest = [];
for (const e of entries) {
  const from = path.join(SRC, ...e.src.split('/'));
  if (!fs.existsSync(from)) { console.error('ERRO: arquivo de origem ausente: ' + e.src); process.exit(1); }
  const file = e.key + '.png';
  fs.copyFileSync(from, path.join(DEST, file));
  const { width, height } = pngSize(from);
  if (e.fw === 0) {
    manifest.push({ key: e.key, url: 'assets/ts/' + file, type: 'image', width, height });
  } else {
    if (width % e.fw !== 0 || height % e.fh !== 0) { console.error(`ERRO: ${e.src} (${width}x${height}) não é múltiplo do quadro ${e.fw}x${e.fh}`); process.exit(1); }
    manifest.push({ key: e.key, url: 'assets/ts/' + file, type: 'sheet', width, height, frameWidth: e.fw, frameHeight: e.fh, frames: (width / e.fw) * (height / e.fh) });
  }
}
fs.writeFileSync(path.join(DEST, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`OK: ${manifest.length} arquivos copiados para public/assets/ts/ e manifest.json gerado.`);
