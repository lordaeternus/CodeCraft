"""Generate the game's hero prop sprite sheets from the checked-in pixel art."""

import json
import re
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "scripts/hero-props"
OUTPUT = ROOT / "public/assets/hero-props"
PROPS = ("bench", "compass", "lens", "order")


def load_frames(prop):
    source = SOURCE / f"{prop}.json"
    try:
        data = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{source}: could not load pixel art: {error}") from error
    if not isinstance(data, dict):
        raise ValueError(f"{source}: expected an object with palette and frames")
    palette = data.get("palette")
    if not isinstance(palette, dict) or len(palette) > 10 or any(
        len(symbol) != 1 or symbol == "." or not isinstance(color, str)
        or not re.fullmatch(r"#[0-9A-Fa-f]{6}", color)
        for symbol, color in palette.items()
    ):
        raise ValueError(f"{source}: expected up to 10 single-character #RRGGBB colors")
    colors = {symbol: bytes.fromhex(color[1:]) + b"\xff" for symbol, color in palette.items()}
    colors["."] = b"\x00" * 4

    frames = data.get("frames")
    if not isinstance(frames, list) or len(frames) != 3:
        raise ValueError(f"{source}: expected exactly 3 frames")
    poses = []
    for index, frame in enumerate(frames):
        if not isinstance(frame, list) or len(frame) != 32 or any(
            not isinstance(row, str) or len(row) != 32 for row in frame
        ):
            raise ValueError(f"{source}: frame {index} must be 32 rows of 32 characters")
        pixels = "".join(frame)
        if not set(pixels) <= colors.keys() or set(pixels) == {"."}:
            raise ValueError(f"{source}: frame {index} is empty or uses an unknown color")
        poses.append(b"".join(colors[symbol] for symbol in pixels))
    if len(set(poses)) != len(poses):
        raise ValueError(f"{source}: expected 3 distinct frames")
    return poses


def main():
    props = {prop: load_frames(prop) for prop in PROPS}
    OUTPUT.mkdir(parents=True, exist_ok=True)
    manifest = []
    for prop, poses in props.items():
        sheet = Image.new("RGBA", (192, 64))
        for index, pixels in enumerate(poses):
            pose = Image.frombytes("RGBA", (32, 32), pixels)
            sheet.paste(pose.resize((64, 64), Image.Resampling.NEAREST), (index * 64, 0))
        sheet.save(OUTPUT / f"{prop}.png", optimize=True)
        manifest.append({
            "key": f"hero_prop_{prop}",
            "url": f"assets/hero-props/{prop}.png",
            "type": "sheet",
            "width": 192,
            "height": 64,
            "frameWidth": 64,
            "frameHeight": 64,
            "frames": 3,
        })
    (OUTPUT / "manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    (OUTPUT / "CREDITS.md").write_text(
        "# Heróis em Ofício — acessórios\n\n"
        "Pixel art autoral do CodeCraft. As quatro fontes são os arquivos `order.json`, "
        "`bench.json`, `lens.json` e `compass.json` em `scripts/hero-props/`.\n\n"
        "Para reproduzir as folhas e o catálogo: `python scripts/build-hero-props.py`.\n",
        encoding="utf-8", newline="\n",
    )


if __name__ == "__main__":
    main()
