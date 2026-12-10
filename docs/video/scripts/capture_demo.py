#!/usr/bin/env python3
"""Captura dos 9 clipes reais do CodeCraft (modo demo) para o video 9:16.

Uso (Python 3.11):
  C:\\Users\\User\\AppData\\Local\\Programs\\Python\\Python311\\python.exe docs/video/scripts/capture_demo.py [--only clip_06_arena_duel ...]

Garantias de seguranca:
  * so abre http://127.0.0.1:4317/?demo=1... (nunca sem demo=1);
  * cada contexto tem um handler de rede que ABORTA tudo que nao seja GET em 127.0.0.1:4317 fora de /api
    (qualquer /api, qualquer metodo != GET, WebSocket, EventSource e hosts externos);
  * a UI e traduzida para ingles so na aba de gravacao (docs/video/scripts/ui-en-map.json).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[3]
VIDEO = ROOT / "docs" / "video"
SCRIPTS = VIDEO / "scripts"
CAPTURES = VIDEO / "assets" / "captures"
QA = VIDEO / "renders" / "qa-frames"
RAW = VIDEO / ".cache" / "raw-captures"
BASE = "http://127.0.0.1:4317"
HOST = "127.0.0.1:4317"
IS_WIN = os.name == "nt"
FPS = 30

# --------------------------------------------------------------------------------------
# Shim EN (injetado em cada pagina de gravacao; nada do app e alterado)
# --------------------------------------------------------------------------------------
SHIM_JS = r"""
(() => {
  const MAP = __MAP__;
  const pairs = [];
  const seenKeys = new Set();
  const add = (k, v) => { if (k && !seenKeys.has(k)) { seenKeys.add(k); pairs.push([k, v]); } };
  for (const [k, v] of Object.entries(MAP)) { add(k, v); add(k.toUpperCase(), v.toUpperCase()); }
  pairs.sort((a, b) => b[0].length - a[0].length);
  const dict = new Map(pairs);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
  const re = new RegExp(pairs.map(([k]) => '(?<![\\p{L}\\p{N}_])' + esc(k) + '(?![\\p{L}\\p{N}_])').join('|'), 'gu');
  const keys = pairs.map(([k]) => k);
  const cache = new Map();
  const produced = new Set();

  // Rotulos truncados com reticencias ("Definir os proxim...") so existem no mapa por prefixo.
  function stemFix(seg) {
    if (!seg.endsWith('\u2026')) return null;
    const m = /^([^\p{L}\p{N}]*)(.*)$/su.exec(seg.slice(0, -1));
    const lead = m[1], stem = m[2].trimEnd();
    if (stem.length < 5 || dict.has(stem)) return null;
    let best = null;
    for (const k of keys) {
      if (k.length > stem.length && k.startsWith(stem) && (best === null || k.length < best.length)) best = k;
    }
    if (best === null) return null;
    const en = dict.get(best);
    if (en.length <= stem.length + 3) return lead + en;
    let cut = en.slice(0, stem.length);
    const sp = cut.lastIndexOf(' ');
    if (sp >= stem.length * 0.6) cut = cut.slice(0, sp);
    return lead + cut.trimEnd() + '\u2026';
  }

  function tr(text) {
    if (!text) return text;
    const hit = cache.get(text);
    if (hit !== undefined) return hit;
    let out = text.replace(/ \u00b7 \d{4,}m\b/g, '');
    if (out.includes('\u2026')) {
      out = out.split(' \u00b7 ').map((seg) => stemFix(seg) ?? seg).join(' \u00b7 ');
    }
    out = out.replace(re, (m) => dict.get(m) ?? m);
    cache.set(text, out);
    return out;
  }
  window.__trEN = tr;

  // ---- canvas (Phaser desenha os rotulos do mapa com fillText) ----
  const proto = CanvasRenderingContext2D.prototype;
  for (const name of ['fillText', 'strokeText', 'measureText']) {
    const orig = proto[name];
    proto[name] = function (text, ...rest) { return orig.call(this, typeof text === 'string' ? tr(text) : text, ...rest); };
  }

  // ---- DOM ----
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
  function fixText(node) {
    const v = node.nodeValue;
    if (!v || !v.trim() || produced.has(v)) return;
    const t = tr(v);
    if (t !== v) { produced.add(t); node.nodeValue = t; }
  }
  function fixAttrs(el) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (!v || produced.has(v)) continue;
      const t = tr(v);
      if (t !== v) { produced.add(t); el.setAttribute(a, t); }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) { if (!SKIP.has(root.parentNode && root.parentNode.nodeName)) fixText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (SKIP.has(root.nodeName)) return; fixAttrs(root); }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n = tw.nextNode();
    while (n) {
      if (n.nodeType === 3) { if (!SKIP.has(n.parentNode.nodeName)) fixText(n); }
      else if (!SKIP.has(n.nodeName)) fixAttrs(n);
      n = tw.nextNode();
    }
  }
  const obs = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach(walk);
      else if (r.type === 'characterData') { if (!SKIP.has(r.target.parentNode && r.target.parentNode.nodeName)) fixText(r.target); }
      else if (r.type === 'attributes') fixAttrs(r.target);
    }
  });
  obs.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  const first = () => walk(document.documentElement);
  requestAnimationFrame(first);
  document.addEventListener('DOMContentLoaded', first);
})();
"""


def build_shim() -> str:
    data = json.loads((SCRIPTS / "ui-en-map.json").read_text(encoding="utf-8"))
    mapping = data.get("map", data)
    return SHIM_JS.replace("__MAP__", json.dumps(mapping, ensure_ascii=False))


# --------------------------------------------------------------------------------------
# Servidor
# --------------------------------------------------------------------------------------
def server_up() -> bool:
    try:
        with urllib.request.urlopen(BASE + "/", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def ensure_server():
    """Devolve (Popen|None, log_handle|None). Se ja estava no ar, nao devolve nada para encerrar."""
    if server_up():
        print("[server] ja estava no ar; nao sera encerrado")
        return None, None
    npm = "npm.cmd" if IS_WIN else "npm"
    if not (ROOT / "dist" / "index.html").exists():
        print("[server] dist/index.html ausente: npm run build")
        subprocess.run([npm, "run", "build"], cwd=ROOT, check=True)
    refuse_if_background_work()
    log = open(Path(tempfile.gettempdir()) / "codecraft-capture-server.log", "w", encoding="utf-8")
    proc = subprocess.Popen([npm, "start"], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    print(f"[server] npm start (pid {proc.pid}) subido temporariamente")
    try:
        deadline = time.time() + 90
        while time.time() < deadline:
            if server_up():
                return proc, log
            if proc.poll() is not None:
                raise RuntimeError("npm start encerrou antes de responder")
            time.sleep(0.5)
        raise RuntimeError("servidor nao respondeu em 90 s")
    except BaseException:
        stop_server(proc, log)  # nunca deixa para tras o servidor que esta captura subiu
        raise


def refuse_if_background_work() -> None:
    """O servidor real retoma campanhas, duelos e sentinelas pendentes ao subir (e age no T3 Code de verdade).
    Se houver qualquer um em data/, nao sobe o servidor: suba-o a mao, sem trabalho pendente, ou esvazie a fila."""
    data = ROOT / "data"
    pending = []
    for name, key in (("squads.json", "campaigns"), ("arenas.json", "arenas")):
        f = data / name
        if f.exists() and f.read_text(encoding="utf-8").strip():
            try:
                doc = json.loads(f.read_text(encoding="utf-8"))
            except ValueError:
                pending.append(f"{name} ilegivel")
                continue
            items = doc.get(key, doc) if isinstance(doc, dict) else doc
            if items:
                pending.append(name)
    f = data / "sentinels.json"
    if f.exists() and f.read_text(encoding="utf-8").strip():
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
            if doc.get("globalEnabled") or doc.get("sentinels"):
                pending.append("sentinels.json")
        except ValueError:
            pending.append("sentinels.json ilegivel")
    if pending:
        raise RuntimeError("trabalho em segundo plano em data/ (" + ", ".join(pending) + "): "
                           "subir o servidor agiria no T3 Code real; captura abortada")


def stop_server(proc, log) -> None:
    if proc is None:
        return
    try:
        if IS_WIN:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
        else:
            proc.terminate()
        proc.wait(timeout=15)
    except Exception as exc:  # noqa: BLE001
        print(f"[server] aviso ao encerrar: {exc}")
    if log:
        log.close()
    print("[server] encerrado")


# --------------------------------------------------------------------------------------
# Seguranca de rede
# --------------------------------------------------------------------------------------
class Guard:
    def __init__(self) -> None:
        self.blocked: list[str] = []

    def handler(self, route, request) -> None:
        parts = urlsplit(request.url)
        local = parts.scheme in ("http", "https") and parts.netloc == HOST
        bad = (
            parts.scheme in ("ws", "wss")
            or request.resource_type in ("websocket", "eventsource")
            or request.method != "GET"
            or (parts.scheme not in ("data", "blob", "about") and not local)
            or (local and (parts.path == "/api" or parts.path.startswith("/api/")))
        )
        if bad:
            self.blocked.append(f"{request.method} {request.resource_type} {request.url[:120]}")
            route.abort()
        else:
            route.continue_()

    def ws(self, ws) -> None:
        self.blocked.append(f"WS {ws.url[:120]}")
        ws.close()


# --------------------------------------------------------------------------------------
# Helpers de coreografia
# --------------------------------------------------------------------------------------
def ease(t: float) -> float:
    return t * t * (3 - 2 * t)


def drag(page, x0, y0, x1, y1, dur, hold_after=0.0) -> None:
    page.mouse.move(x0, y0)
    page.mouse.down()
    t0 = time.monotonic()
    while True:
        p = min(1.0, (time.monotonic() - t0) / dur)
        e = ease(p)
        page.mouse.move(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e)
        if p >= 1.0:
            break
        page.wait_for_timeout(14)
    page.mouse.up()
    if hold_after:
        page.wait_for_timeout(int(hold_after * 1000))


def smooth_scroll_to(page, selector: str, dur_ms: int, offset: int = 16) -> None:
    page.evaluate(
        """([sel, dur, off]) => new Promise((resolve) => {
          const target = document.querySelector(sel);
          if (!target) return resolve('no-target');
          let el = target.parentElement, box = null;
          while (el) {
            const oy = getComputedStyle(el).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 4) { box = el; break; }
            el = el.parentElement;
          }
          const scroller = box || document.scrollingElement;
          const rectTop = (n) => n.getBoundingClientRect().top - (box ? box.getBoundingClientRect().top : 0);
          const from = scroller.scrollTop;
          const to = Math.max(0, from + rectTop(target) - off);
          const t0 = performance.now();
          const step = (now) => {
            const p = Math.min(1, (now - t0) / dur);
            const e = p * p * (3 - 2 * p);
            scroller.scrollTop = from + (to - from) * e;
            if (p < 1) requestAnimationFrame(step); else resolve('ok');
          };
          requestAnimationFrame(step);
        })""",
        [selector, dur_ms, offset],
    )


def sleep_until(page, t_start: float, seconds: float) -> None:
    remain = seconds - (time.monotonic() - t_start)
    if remain > 0:
        page.wait_for_timeout(int(remain * 1000))


def click_zoom(page, label: str, times: int = 1, gap_ms: int = 450) -> None:
    labels = {"Aproximar": "Zoom in", "Afastar": "Zoom out"}
    sel = f'button[aria-label="{label}"], button[aria-label="{labels[label]}"]'
    for _ in range(times):
        page.locator(sel).first.click()
        page.wait_for_timeout(gap_ms)


def map_ready(page) -> None:
    page.wait_for_selector("#game canvas", state="attached", timeout=30000)
    page.evaluate("document.fonts.ready")
    page.wait_for_function("document.querySelector('#game canvas')?.width > 0", timeout=30000)


# --------------------------------------------------------------------------------------
# Coreografias (t0 = instante em que a pagina esta estavel; o recorte comeca ali)
# --------------------------------------------------------------------------------------
def choreo_01(page, t0, target):
    page.mouse.move(960, 540)
    page.wait_for_timeout(300)
    click_zoom(page, "Aproximar", 1)
    # pan suave: castelos loja-demo -> guia-local -> CodeCraft (o canvas do mapa fica centrado, ~x 260..1660)
    drag(page, 560, 400, 1500, 560, 1.3, 0.1)
    drag(page, 1500, 560, 850, 560, 2.7, 0.1)
    drag(page, 1350, 800, 1000, 380, 3.0, 0.0)


def choreo_02(page, t0, target):
    page.mouse.move(640, 480)
    page.wait_for_timeout(200)
    click_zoom(page, "Aproximar", 3)
    drag(page, 300, 300, 700, 560, 1.4, 0.0)


def choreo_03(page, t0, target):
    page.mouse.move(960, 540)
    page.wait_for_timeout(int(target * 1000))


def choreo_04(page, t0, target):
    page.wait_for_selector("text=SQLite", timeout=10000)
    sleep_until(page, t0, 1.5)
    page.locator("label", has_text="SQLite").first.click()
    page.wait_for_timeout(900)
    page.locator("label", has_text="Login").first.click()
    page.wait_for_timeout(500)
    page.locator("label", has_text=re.compile("Painel|Dashboard")).first.click()


def choreo_05(page, t0, target):
    sleep_until(page, t0, 2.5)
    page.keyboard.press("Control+k")
    page.wait_for_timeout(700)
    page.keyboard.type("arena", delay=170)


def choreo_06(page, t0, target):
    page.wait_for_selector("button.arena-item", timeout=15000)
    item = page.locator("button.arena-item", has_text=re.compile("Refatorar o resumo de cobrança|Refactor billing summary"))
    item.first.wait_for(timeout=10000)
    page.wait_for_timeout(500)
    item.first.click()
    # valida via DOM que a tabela tem numeros reais (6 arquivos, +10 / -3), nao apenas "—"
    try:
        page.wait_for_function(
            """() => {
              const cells = [...document.querySelectorAll('table.arena-metrics tbody td')].map(td => td.textContent.trim());
              const txt = cells.join(' | ');
              return /\\b6\\b/.test(txt) && /\\+10/.test(txt) && /[-\\u2212\\u2013]\\s?3\\b/.test(txt);
            }""",
            timeout=12000,
        )
    except PlaywrightError as exc:
        dump = page.evaluate("[...document.querySelectorAll('table.arena-metrics tr')].map(r => r.innerText.replace(/\\s+/g, ' ')).join(' // ')")
        raise RuntimeError(f"clip_06: tabela do comparativo sem numeros reais ({exc.__class__.__name__}): {dump}") from exc
    rows = page.evaluate("[...document.querySelectorAll('table.arena-metrics tbody tr')].map(r => r.innerText.replace(/\\s+/g, ' '))")
    print("    [clip_06] tabela validada:", " // ".join(rows))
    sleep_until(page, t0, 3.5)
    smooth_scroll_to(page, ".arena-metrics-wrap", 3200)


def choreo_07(page, t0, target):
    page.wait_for_selector("button.runner-tab", timeout=10000)
    sleep_until(page, t0, 1.2)
    page.locator("button.runner-tab", has_text="test").first.click()
    page.wait_for_timeout(1200)
    page.locator("button.runner-send").first.hover()


def choreo_08(page, t0, target):
    page.wait_for_selector("button:has-text('GitHub')", timeout=10000)
    sleep_until(page, t0, 1.0)
    page.locator("button", has_text="GitHub").first.click()
    page.wait_for_selector(".github-scroll >> text=#41", timeout=10000)
    sleep_until(page, t0, 2.2)
    smooth_scroll_to(page, ".github-scroll h3:nth-of-type(2)", 3000, offset=40)


def choreo_09(page, t0, target):
    page.mouse.move(960, 540)
    page.wait_for_timeout(300)
    click_zoom(page, "Aproximar", 1)
    drag(page, 900, 520, 1500, 440, 1.2, 0.1)
    drag(page, 1500, 440, 800, 600, 4.0, 0.0)


CLIPS = [
    dict(id="clip_01_map_living", q="?demo=1&theme=dark&canvas=1", vp=(1920, 1080), dpr=1, secs=8, fn=choreo_01, canvas=True),
    dict(id="clip_02_hero_crafts", q="?demo=1&heroMotion=1&theme=dark&canvas=1", vp=(1280, 960), dpr=2, secs=8, fn=choreo_02, canvas=True),
    dict(id="clip_03_stress_army", q="?demo=1&stress=1&theme=dark&canvas=1", vp=(1920, 1080), dpr=1, secs=4, fn=choreo_03, canvas=True),
    dict(id="clip_04_decisions", q="?demo=1&decisions=1&theme=dark&canvas=1", vp=(900, 1200), dpr=2, secs=7, fn=choreo_04, canvas=True),
    dict(id="clip_05_board_palette", q="?demo=1&view=board&theme=dark&canvas=1", vp=(900, 1200), dpr=2, secs=8, fn=choreo_05, canvas=False),
    dict(id="clip_06_arena_duel", q="?demo=1&arena=1&theme=dark&canvas=1", vp=(960, 1280), dpr=2, secs=10, fn=choreo_06, canvas=False),
    dict(id="clip_07_forge_console", q="?demo=1&runner=1&theme=dark&canvas=1", vp=(900, 1200), dpr=2, secs=6, fn=choreo_07, canvas=True),
    dict(id="clip_08_github_xray", q="?demo=1&project=demo-p0&theme=dark&canvas=1", vp=(900, 1200), dpr=2, secs=6, fn=choreo_08, canvas=True),
    dict(id="clip_09_theme_parchment", q="?demo=1&theme=parchment&canvas=1", vp=(1920, 1080), dpr=1, secs=6, fn=choreo_09, canvas=True),
]


# --------------------------------------------------------------------------------------
# Execucao
# --------------------------------------------------------------------------------------
def even(n: int) -> int:
    return n if n % 2 == 0 else n - 1


def record_clip(browser, clip, shim: str) -> dict:
    w, h = clip["vp"]
    dpr = clip["dpr"]
    url = BASE + "/" + clip["q"]
    assert "demo=1" in url and url.startswith(BASE + "/?"), url
    raw_dir = RAW / clip["id"]
    if raw_dir.exists():
        shutil.rmtree(raw_dir)
    raw_dir.mkdir(parents=True)
    guard = Guard()
    ctx = browser.new_context(
        viewport={"width": w, "height": h},
        device_scale_factor=dpr,
        record_video_dir=str(raw_dir),
        record_video_size={"width": w, "height": h},
    )
    ctx.route("**/*", guard.handler)
    ctx.route_web_socket("**/*", guard.ws)
    ctx.add_init_script(shim)
    page = ctx.new_page()
    page_created = time.monotonic()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    page.on("console", lambda m: errors.append("console.error: " + m.text[:200]) if m.type == "error" else None)
    try:
        page.goto(url, wait_until="networkidle", timeout=60000)
        final = urlsplit(page.url)  # redirecionamentos nao passam pela guarda: confirma que seguimos no demo local
        if final.netloc != HOST or "demo=1" not in final.query.split("&"):
            raise RuntimeError(f"URL final fora do modo demo: {page.url[:120]}")
        if clip["canvas"]:
            map_ready(page)
        page.wait_for_selector("#hud button", timeout=20000)
        page.wait_for_timeout(1400)
        t0 = time.monotonic()
        ss = max(1.5, (t0 - page_created) + 0.25)
        clip["fn"](page, t0, clip["secs"])
        sleep_until(page, t0, clip["secs"] + 1.2)
        mid = clip["id"]
        info = {"ss": ss, "errors": errors}
        audit = RAW.parent / "audit"
        audit.mkdir(parents=True, exist_ok=True)
        attrs = page.evaluate("[...document.querySelectorAll('[placeholder],[title],[aria-label]')].map(e => ['placeholder','title','aria-label'].map(a => e.getAttribute(a)).filter(Boolean).join(' | '))")
        (audit / f"{mid}.txt").write_text(page.evaluate("document.body.innerText") + "\n--- attrs ---\n" + "\n".join(attrs), encoding="utf-8")
        if page.locator("text=/Algo deu errado|Something went wrong/i").count():
            raise RuntimeError(f"{mid}: ErrorBoundary visivel")
    finally:
        video = page.video
        ctx.close()
    raw = Path(video.path())
    info.update(raw=raw, blocked=guard.blocked)
    return info


def ffprobe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=width,height,r_frame_rate,codec_name,nb_frames:format=duration",
         "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def convert(raw: Path, dest: Path, ss: float, secs: float) -> tuple[int, int]:
    probe = ffprobe(raw)
    rw, rh = probe["streams"][0]["width"], probe["streams"][0]["height"]
    vf = f"scale={even(rw)}:{even(rh)}:flags=lanczos" if (rw % 2 or rh % 2) else "null"
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", f"{ss:.3f}", "-i", str(raw), "-t", f"{secs}",
         "-vf", vf, "-r", str(FPS), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "14", "-an", str(dest)],
        check=True)
    return rw, rh


def extract_frame(mp4: Path, fraction: float, dest: Path) -> None:
    dur = float(ffprobe(mp4)["format"]["duration"])
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", f"{dur * fraction:.3f}", "-i", str(mp4),
                    "-frames:v", "1", str(dest)], check=True)


def contact_sheet(ids: list[str]) -> None:
    from PIL import Image, ImageDraw, ImageFont

    cell_w, cell_h, label_h = 560, 640, 34
    cols = 3
    rows = math.ceil(len(ids) / cols)
    sheet = Image.new("RGB", (cols * cell_w, rows * (cell_h + label_h)), (11, 13, 19))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 20)
    except OSError:
        font = ImageFont.load_default()
    for i, cid in enumerate(ids):
        png = QA / f"{cid}_mid.png"
        if not png.exists():
            continue
        im = Image.open(png).convert("RGB")
        im.thumbnail((cell_w - 12, cell_h - 12), Image.LANCZOS)
        cx, cy = (i % cols) * cell_w, (i // cols) * (cell_h + label_h)
        sheet.paste(im, (cx + (cell_w - im.width) // 2, cy + label_h + (cell_h - im.height) // 2))
        draw.text((cx + 10, cy + 6), cid, fill=(250, 204, 21), font=font)
    QA.mkdir(parents=True, exist_ok=True)
    sheet.save(QA / "captures-contact.png")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", help="ids de clipes (prefixo basta)")
    ap.add_argument("--browser", default="msedge", help="msedge | chrome | chromium")
    args = ap.parse_args()
    selected = [c for c in CLIPS if not args.only or any(c["id"].startswith(o) for o in args.only)]
    if not selected:
        print("nenhum clipe selecionado")
        return 2

    shim = build_shim()
    CAPTURES.mkdir(parents=True, exist_ok=True)
    QA.mkdir(parents=True, exist_ok=True)
    proc = log = None
    report = []
    try:
        proc, log = ensure_server()
        with sync_playwright() as p:
            kw = {} if args.browser == "chromium" else {"channel": args.browser}
            browser = p.chromium.launch(**kw)
            try:
                for clip in selected:
                    print(f"[{clip['id']}] gravando {clip['vp'][0]}x{clip['vp'][1]} @{clip['dpr']}x alvo {clip['secs']}s")
                    info = record_clip(browser, clip, shim)
                    dest = CAPTURES / f"{clip['id']}.mp4"
                    rw, rh = convert(info["raw"], dest, info["ss"], clip["secs"])
                    meta = ffprobe(dest)
                    st = meta["streams"][0]
                    dur = float(meta["format"]["duration"])
                    extract_frame(dest, 0.5, QA / f"{clip['id']}_mid.png")
                    if clip["id"] == "clip_06_arena_duel":
                        extract_frame(dest, 0.8, QA / "clip_06_end.png")
                    row = dict(id=clip["id"], raw=f"{rw}x{rh}", out=f"{st['width']}x{st['height']}", fps=st["r_frame_rate"],
                               dur=round(dur, 2), ss=round(info["ss"], 2), blocked=len(info["blocked"]), errors=len(info["errors"]))
                    report.append(row)
                    print(f"    raw {row['raw']} -> {row['out']} {row['fps']} {row['dur']}s (ss={row['ss']}) "
                          f"bloqueios_de_rede={row['blocked']} erros_de_pagina={row['errors']}")
                    for b in info["blocked"][:6]:
                        print("      bloqueado:", b)
                    for e in info["errors"][:4]:
                        print("      pagina:", e)
            finally:
                browser.close()
        contact_sheet([c["id"] for c in CLIPS])
        print("[ok] captures-contact.png gerado")
    finally:
        stop_server(proc, log)
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
