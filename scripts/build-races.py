# Gera os personagens das 8 raças da Guarnição a partir da arte LPC (Liberated Pixel Cup).
#
# Uso:  python scripts/build-races.py
# Precisa de Python 3 com Pillow (pip install pillow) e internet na primeira vez
# (as camadas baixadas ficam em assets-src/lpc-cache/, fora do git).
#
# Saída (ENTRA no git): public/assets/races/
#   race_<raça>_<Cor>_<anim>.png   tiras de quadros 192x192 (idle, walk, work, cast)
#   face_<raça>_<Cor>.png          rosto 72x72 para os painéis
#   manifest.json                  lista para o Phaser (mesmo formato de assets/ts/manifest.json)
#   CREDITS.md                     autores e licenças das camadas usadas
#
# NÃO edite public/assets/races/ à mão: rode este script de novo.
import csv
import io
import json
import os
import sys
import urllib.request
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
CACHE = os.path.join(ROOT, 'assets-src', 'lpc-cache')
DEST = os.path.join(ROOT, 'public', 'assets', 'races')
REPO = 'https://raw.githubusercontent.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/master/'
BASE = REPO + 'spritesheets/'

FRAME = 64          # quadro da arte LPC
OUT = 192           # quadro de saída (igual ao das unidades antigas)
SCALE = 2           # ampliação da arte
FEET_Y = 128        # linha dos pés no quadro de saída (origem 0.6667 * 192)
LPC_FEET = 62       # linha dos pés no quadro LPC
ROW_DOWN, ROW_RIGHT = 2, 3

# animação de saída -> (arquivo LPC, linha, ordem dos quadros)
ANIMS = {
    'idle': ('idle', ROW_DOWN, [0] * 6 + [1] * 6),
    'walk': ('walk', ROW_RIGHT, [0, 1, 2, 3, 4, 5, 6, 7, 8]),
    'work': ('slash', ROW_RIGHT, [0, 1, 2, 3, 4, 5, 5, 0, 0]),
    'cast': ('spellcast', ROW_DOWN, [0, 1, 2, 3, 4, 5, 6, 6, 5, 4]),
}

FACTIONS = {
    'Blue': (74, 127, 193), 'Red': (201, 74, 68), 'Purple': (138, 91, 184),
    'Yellow': (217, 169, 58), 'Black': (74, 74, 85),
}

def ramp(*colors):
    return [tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in colors]

LIGHT = ramp('#271920', '#99423c', '#cc8665', '#e4a47c', '#f9d5ba', '#faece7')
GREEN = ramp('#140c09', '#09320b', '#19541d', '#228236', '#39aa4e', '#53bf71')
BLUE = ramp('#16171b', '#2d4a66', '#3f7392', '#56a0b4', '#86cfd0', '#c8e8e8')
LAVENDER = ramp('#16171b', '#3b3566', '#6a5fa8', '#8f86cf', '#b9b2ec', '#e6e0fb')
BROWN = ramp('#1e120e', '#4a2a1c', '#7a4a30', '#975f43', '#cf7b49', '#e3a273')


def fetch(path):
    """Baixa (uma vez) um arquivo do repositório LPC. Devolve o caminho local ou None."""
    local = os.path.join(CACHE, *path.split('/'))
    if os.path.exists(local):
        return local if os.path.getsize(local) > 0 else None
    os.makedirs(os.path.dirname(local), exist_ok=True)
    url = (REPO if path.endswith('.csv') else BASE) + path
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            data = response.read()
    except Exception:
        open(local, 'wb').close()   # lembra que não existe
        return None
    with open(local, 'wb') as file:
        file.write(data)
    return local


USED = []   # pastas de camada efetivamente usadas (para os créditos)


def load(folders, anim):
    """Abre a primeira pasta candidata que tiver a animação pedida."""
    for folder in folders if isinstance(folders, (list, tuple)) else [folders]:
        local = fetch(f'{folder}/{anim}.png')
        if local:
            if folder not in USED:
                USED.append(folder)
            return Image.open(local).convert('RGBA')
    return None


def swap(image, source, target):
    """Troca exata de paleta: cada cor de `source` vira a cor de mesma posição em `target`."""
    table = dict(zip(source, target))
    pixels = image.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b, a = pixels[x, y]
            if a and (r, g, b) in table:
                pixels[x, y] = (*table[(r, g, b)], a)
    return image


def tint(image, color, floor=0.18):
    """Pinta a camada com uma cor, preservando claro/escuro."""
    pixels = image.load()
    top = 1
    for y in range(image.height):
        for x in range(image.width):
            r, g, b, a = pixels[x, y]
            if a:
                top = max(top, r * 0.299 + g * 0.587 + b * 0.114)
    for y in range(image.height):
        for x in range(image.width):
            r, g, b, a = pixels[x, y]
            if not a:
                continue
            level = floor + (1 - floor) * ((r * 0.299 + g * 0.587 + b * 0.114) / top)
            pixels[x, y] = (min(255, int(color[0] * level)), min(255, int(color[1] * level)), min(255, int(color[2] * level)), a)
    return image


BODY = 'body/bodies/male'
HUMAN_HEAD = 'head/heads/human/male'
PANTS = 'legs/pants/male'
SHIRT = 'torso/clothes/longsleeve/longsleeve/male'
BOOTS = ['feet/boots/basic/male', 'feet/boots/revised/male', 'feet/shoes/basic/male']
BEARD = ['beards/beard/winter/male', 'beards/beard/medium']
HAIR_SHORT = 'hair/plain/adult'
HAIR_LONG = 'hair/long/adult'
EARS = 'head/ears/elven/adult'
WIZARD_HAT = ['hat/magic/wizard/adult', 'hat/magic/wizard/male', 'hat/magic/wizard/base/adult', 'hat/magic/wizard']
HELMET = ['hat/helmet/barbarian_viking/adult', 'hat/helmet/barbarian_viking/male', 'hat/helmet/barbarian_viking',
          'hat/helmet/horned/adult', 'hat/helmet/horned/male', 'hat/helmet/horned']

# Cada raça: lista de camadas de baixo para cima. Camada = (pastas, tratamento).
# Tratamentos: None | ('swap', de, para) | ('tint', cor) | 'shirt' (cor da facção) | ('tint', cor, piso)
def layers(race):
    skin = {
        'human': None, 'gnome': None, 'dwarf': None,
        'orc': ('swap', LIGHT, GREEN), 'troll': ('swap', LIGHT, BLUE),
        'elf': ('swap', LIGHT, LAVENDER), 'minotaur': ('swap', LIGHT, BROWN),
    }
    clothes = [(BOOTS, ('tint', (70, 48, 34))), (PANTS, ('tint', (92, 74, 58))), (SHIRT, 'shirt')]
    if race == 'undead':
        return [('body/bodies/skeleton', None), *clothes, ('head/heads/skeleton/adult', None)]
    body = [(BODY, skin[race])]
    if race == 'human':
        return [*body, *clothes, (HUMAN_HEAD, None), (HAIR_SHORT, ('tint', (110, 72, 40)))]
    if race == 'gnome':
        return [*body, *clothes, (HUMAN_HEAD, None), (BEARD, ('tint', (236, 236, 228), 0.55)), (WIZARD_HAT, 'shirt')]
    if race == 'dwarf':
        return [*body, *clothes, (HUMAN_HEAD, None), (BEARD, ('tint', (196, 104, 40), 0.3)), (HELMET, None)]
    if race == 'elf':
        return [*body, *clothes, (HUMAN_HEAD, skin[race]), (EARS, skin[race]), (HAIR_LONG, ('tint', (226, 236, 246), 0.45))]
    if race == 'orc':
        return [*body, *clothes, ('head/heads/orc/male', None)]
    if race == 'troll':
        return [*body, *clothes, ('head/heads/troll/adult', ('swap', GREEN, BLUE)), (HAIR_SHORT, ('tint', (214, 92, 50)))]
    if race == 'minotaur':
        return [*body, (PANTS, ('tint', (92, 74, 58))), (SHIRT, 'shirt'), ('head/heads/minotaur/male', None)]
    raise ValueError(race)


RACES = ['human', 'undead', 'gnome', 'minotaur', 'dwarf', 'elf', 'orc', 'troll']


def compose(race, faction, lpc_anim):
    sheet = None
    for folders, treatment in layers(race):
        layer = load(folders, lpc_anim)
        if layer is None:
            print(f'  aviso: camada ausente em {race}/{lpc_anim}: {folders}')
            continue
        if treatment == 'shirt':
            layer = tint(layer, FACTIONS[faction])
        elif treatment and treatment[0] == 'swap':
            layer = swap(layer, treatment[1], treatment[2])
        elif treatment and treatment[0] == 'tint':
            layer = tint(layer, treatment[1], *treatment[2:])
        if sheet is None:
            sheet = Image.new('RGBA', layer.size)
        if layer.size != sheet.size:
            canvas = Image.new('RGBA', sheet.size)
            canvas.paste(layer, (0, 0))
            layer = canvas
        sheet = Image.alpha_composite(sheet, layer)
    return sheet


def frame(sheet, row, index):
    row = min(row, sheet.height // FRAME - 1)
    index = min(index, sheet.width // FRAME - 1)
    return sheet.crop((index * FRAME, row * FRAME, (index + 1) * FRAME, (row + 1) * FRAME))


def main():
    os.makedirs(DEST, exist_ok=True)
    manifest = []
    for race in RACES:
        for faction in FACTIONS:
            for name, (lpc_anim, row, order) in ANIMS.items():
                sheet = compose(race, faction, lpc_anim)
                strip = Image.new('RGBA', (OUT * len(order), OUT))
                for slot, index in enumerate(order):
                    cell = frame(sheet, row, index).resize((FRAME * SCALE, FRAME * SCALE), Image.NEAREST)
                    strip.paste(cell, (slot * OUT + (OUT - FRAME * SCALE) // 2, FEET_Y - LPC_FEET * SCALE))
                key = f'race_{race}_{faction}_{name}'
                strip.save(os.path.join(DEST, key + '.png'), optimize=True)
                manifest.append({'key': key, 'url': f'assets/races/{key}.png', 'type': 'sheet', 'width': strip.width,
                                 'height': OUT, 'frameWidth': OUT, 'frameHeight': OUT, 'frames': len(order)})
                if name == 'idle':
                    face = frame(sheet, row, 0).crop((14, 0, 50, 36)).resize((72, 72), Image.NEAREST)
                    face.save(os.path.join(DEST, f'face_{race}_{faction}.png'), optimize=True)
        print('ok:', race)
    with open(os.path.join(DEST, 'manifest.json'), 'w', encoding='utf-8') as file:
        json.dump(manifest, file, indent=2)
        file.write('\n')
    write_credits()
    print(f'OK: {len(manifest)} tiras em public/assets/races/')


def write_credits():
    lines = ['# Créditos da arte dos personagens', '',
             'Os personagens das raças foram montados com camadas do projeto',
             '[Universal LPC Spritesheet Character Generator](https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator)',
             '(Liberated Pixel Cup). As imagens desta pasta são obras derivadas e ficam sob as mesmas licenças',
             'das camadas originais (CC-BY-SA 3.0 / GPL 3.0 / OGA-BY 3.0, conforme cada camada).', '',
             'Camadas usadas, autores e licenças (do arquivo CREDITS.csv do projeto original):', '']
    local = fetch('CREDITS.csv')
    rows = []
    if local:
        with open(local, encoding='utf-8', newline='') as file:
            rows = list(csv.DictReader(io.StringIO(file.read())))
    for folder in USED:
        match = next((row for row in rows if (row.get('filename') or '').startswith(folder)), None)
        if match:
            lines.append(f"- `{folder}` — {match.get('authors', '').strip()} — {match.get('licenses', '').strip()}")
            for url in (match.get('urls') or '').split(','):
                if url.strip():
                    lines.append(f'  - {url.strip()}')
        else:
            lines.append(f'- `{folder}` — ver CREDITS.csv do projeto original')
    with open(os.path.join(DEST, 'CREDITS.md'), 'w', encoding='utf-8') as file:
        file.write('\n'.join(lines) + '\n')


if __name__ == '__main__':
    sys.exit(main())
