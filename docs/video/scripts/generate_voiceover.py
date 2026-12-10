#!/usr/bin/env python3
"""Gera a narração em inglês do vídeo CodeCraft (etapa V1), ato a ato.

Uso (Python 3.11 do projeto):
    C:\\Users\\User\\AppData\\Local\\Programs\\Python\\Python311\\python.exe docs\\video\\scripts\\generate_voiceover.py
    ... generate_voiceover.py --offline     # fallback sem rede (hyperframes tts, Kokoro am_michael)

Saídas:
    docs/video/assets/audio/voiceover.wav   (48 kHz, mono, 16-bit, exatamente 60.000 s)
    docs/video/assets/transcript.json       (timestamps de palavra, em segundos do filme)

Estratégia: cada ato é sintetizado separadamente, tem o silêncio inicial aparado e é
posicionado em slotStart + atraso sobre um buffer silencioso de 60 s, de modo que nenhum
drift se acumula. Se um ato não couber na janela, a ordem é: rate em passos de +4% até +22%; rate até +30%;
compressão das pausas internas (> 0.12 s -> 0.12 s, corte em silêncio real com crossfade de 5 ms);
por fim atempo (<= 1.12) reescalando os timestamps. O atraso inicial cai de 0.25 s para 0.10 s
quando necessário. Cada ato registra rate, pauseRemoved e tempo no transcript.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np

SR = 48000
TOTAL = 60.0
VOICE = "en-US-AndrewMultilingualNeural"
OFFLINE_VOICE = "am_michael"
HF = "hyperframes@0.10.31"

BASE_RATE = 8          # % — ritmo "trailer indie" do plano
RATE_STEP = 4          # passos de +4%
RATE_MAX = 22          # teto de +22% (rates do plano)
RATE_EXT = (26, 30)    # rates extras (até +30%), só para atos que não cabem
PAUSE_KEEP = 0.12      # silêncio interno máximo mantido ao comprimir pausas
XFADE = 0.005          # crossfade nos cortes de pausa
QUIET_THR = 0.008      # amplitude abaixo da qual um quadro de 5 ms é silêncio real
DELAY_DEFAULT = 0.25   # atraso do ato dentro do slot
DELAY_TIGHT = 0.10     # atraso reduzido (recurso quando nada mais cabe)
CUT_MARGIN_GOAL = 0.35  # folga desejada antes do corte do próximo ato
CUT_MARGIN_HARD = 0.15  # folga mínima cobrada pelo portão
PREROLL = 0.04         # segundos mantidos antes da primeira palavra ao aparar o silêncio
ATEMPO_MAX = 1.12
ATEMPO_STEP = 0.02

HERE = Path(__file__).resolve().parent
VIDEO = HERE.parent
SCRIPT_JSON = HERE / "narration-script.json"
OUT_WAV = VIDEO / "assets" / "audio" / "voiceover.wav"
OUT_TRANSCRIPT = VIDEO / "assets" / "transcript.json"
CACHE = VIDEO / ".cache" / "voice"


# --------------------------------------------------------------------------- utilidades
class FitError(RuntimeError):
    """Ato impossivel de encaixar na janela com os recursos permitidos (nao e falha de rede)."""


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    kw.setdefault("capture_output", True)
    r = subprocess.run(cmd, **kw)
    if r.returncode != 0:
        err = r.stderr.decode("utf-8", "replace") if isinstance(r.stderr, bytes) else r.stderr
        raise RuntimeError(f"comando falhou ({r.returncode}): {' '.join(cmd)}\n{err[-1500:]}")
    return r


def decode_pcm(path: Path) -> np.ndarray:
    """Decodifica qualquer áudio para float32 mono 48 kHz."""
    r = run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", str(SR), "-"])
    return np.frombuffer(r.stdout, dtype="<i2").astype(np.float32) / 32768.0


def apply_atempo(samples: np.ndarray, factor: float) -> np.ndarray:
    if abs(factor - 1.0) < 1e-6:
        return samples
    raw = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
    r = run(
        ["ffmpeg", "-v", "error", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-",
         "-af", f"atempo={factor:.4f}", "-f", "s16le", "-ac", "1", "-ar", str(SR), "-"],
        input=raw,
    )
    return np.frombuffer(r.stdout, dtype="<i2").astype(np.float32) / 32768.0


def syllables(word: str) -> int:
    return max(1, len(re.findall(r"[aeiouyAEIOUY]+", word)))


# --------------------------------------------------------------------------- síntese
async def synth_edge(text: str, rate_pct: int, out_mp3: Path, tries: int = 4) -> list[dict]:
    """edge-tts com novas tentativas (o serviço às vezes fecha a conexão antes do áudio)."""
    last: Exception | None = None
    for i in range(tries):
        try:
            return await _synth_edge_once(text, rate_pct, out_mp3)
        except Exception as exc:  # noqa: BLE001 — erros de rede/serviço variam
            last = exc
            await asyncio.sleep(1.5 * (i + 1))
    raise last  # type: ignore[misc]


async def _synth_edge_once(text: str, rate_pct: int, out_mp3: Path) -> list[dict]:
    import edge_tts

    comm = edge_tts.Communicate(text, voice=VOICE, rate=f"+{rate_pct}%", boundary="WordBoundary")
    words: list[dict] = []
    with open(out_mp3, "wb") as f:
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                off = chunk["offset"] / 1e7
                words.append({"text": chunk["text"], "start": off, "end": off + chunk["duration"] / 1e7})
    if not words:
        raise RuntimeError("edge-tts não devolveu eventos WordBoundary")
    return words


def synth_offline(text: str, speed: float, out_wav: Path) -> list[dict]:
    """hyperframes tts (Kokoro) + distribuição proporcional por sílabas/caracteres."""
    npx = shutil.which("npx") or shutil.which("npx.cmd") or "npx"
    run([npx, "-y", HF, "tts", text, "--voice", OFFLINE_VOICE, "--speed", f"{speed:.2f}", "--output", str(out_wav)],
        timeout=600)
    samples = decode_pcm(out_wav)
    # voz detectável: aparar silêncio das pontas para medir a fala real
    idx = np.where(np.abs(samples) > 0.01)[0]
    s0, s1 = (idx[0] / SR, (idx[-1] + 1) / SR) if len(idx) else (0.0, len(samples) / SR)
    tokens = text.replace("—", " ").split()
    weights = [syllables(t) * 3 + len(re.sub(r"\W", "", t)) for t in tokens]
    # pausa extra após fim de frase, como na fala natural
    pause = [0.35 if re.search(r"[.?!]$", t) else (0.12 if t.endswith(",") else 0.0) for t in tokens]
    total_w = sum(weights) + sum(p * 10 for p in pause)
    span = s1 - s0
    words, cur = [], s0
    for t, w, p in zip(tokens, weights, pause):
        d = span * w / total_w
        words.append({"text": t, "start": cur, "end": cur + d})
        cur += d + span * (p * 10) / total_w
    return words


# --------------------------------------------------------------------------- ajuste por ato
def build_act(act: dict, offline: bool) -> dict:
    slot_s, slot_e = act["targetStart"], act["targetEnd"]
    CACHE.mkdir(parents=True, exist_ok=True)
    hard_end = slot_e - CUT_MARGIN_HARD
    goal_end = slot_e - CUT_MARGIN_GOAL

    def attempt(rate_pct: int):
        if offline:
            speed = 1.08 * (1 + (rate_pct - BASE_RATE) / 100.0)
            f = CACHE / f"{act['actId']}_off_{rate_pct}.wav"
            words = synth_offline(act["text"], speed, f)
        else:
            f = CACHE / f"{act['actId']}_{rate_pct}.mp3"
            words = asyncio.run(synth_edge(act["text"], rate_pct, f))
        samples = decode_pcm(f)
        # apara o silêncio antes da 1ª palavra (mantendo um pré-roll curto)
        lead = max(0.0, words[0]["start"] - PREROLL)
        samples = samples[int(round(lead * SR)):]
        for w in words:
            w["start"] -= lead
            w["end"] -= lead
        # a fala termina na última palavra (corta cauda longa de silêncio do TTS)
        speech_dur = words[-1]["end"]
        keep = int(round((speech_dur + 0.12) * SR))
        samples = samples[:keep]
        return samples, words, speech_dur

    rates = list(range(BASE_RATE, RATE_MAX + 1, RATE_STEP))
    if rates[-1] != RATE_MAX:
        rates.append(RATE_MAX)
    ext_rates = rates + [r for r in RATE_EXT if r > rates[-1]]
    cache: dict[int, tuple] = {}
    ccache: dict[int, tuple] = {}

    def get(rate_pct: int):
        if rate_pct not in cache:
            cache[rate_pct] = attempt(rate_pct)
        return cache[rate_pct]

    def getc(rate_pct: int):
        """Versão com pausas internas comprimidas: (samples, words, dur, removido_s)."""
        if rate_pct not in ccache:
            s, w, _ = get(rate_pct)
            cs, cw, removed = compress_pauses(s, w)
            ccache[rate_pct] = (cs, cw, cw[-1]["end"], removed)
        return ccache[rate_pct]

    prefs = [(d, m) for d in (DELAY_DEFAULT, DELAY_TIGHT) for m in (goal_end, hard_end)]
    chosen = None  # (rate, delay, tempo, comprimido)
    # Estágio 1: rates do plano (+8% .. +22%); atraso 0.25 e folga 0.35 quando couber
    for delay, margin_end in prefs:
        for r in rates:
            if slot_s + delay + get(r)[2] <= margin_end:
                chosen = (r, delay, 1.0, False)
                break
        if chosen:
            break
    # Estágio 2: rate até +30% (só se o ato não coube)
    if not chosen:
        for delay, margin_end in prefs:
            for r in ext_rates:
                if slot_s + delay + get(r)[2] <= margin_end:
                    chosen = (r, delay, 1.0, False)
                    break
            if chosen:
                break
    # Estágio 3: compressão de pausas internas (> 0.12 s -> 0.12 s) no melhor rate
    star = min(ext_rates, key=lambda x: getc(x)[2])
    if not chosen:
        for delay, margin_end in prefs:
            if slot_s + delay + getc(star)[2] <= margin_end:
                chosen = (star, delay, 1.0, True)
                break
    # Estágio 4: atempo (<= 1.12) sobre a versão comprimida, atraso reduzido
    if not chosen:
        dur = getc(star)[2]
        tempos = [round(1.0 + ATEMPO_STEP * k, 4) for k in range(1, int(round((ATEMPO_MAX - 1.0) / ATEMPO_STEP)) + 1)]
        for margin_end in (goal_end, hard_end):
            for tempo in tempos:
                if slot_s + DELAY_TIGHT + dur / tempo <= margin_end:
                    chosen = (star, DELAY_TIGHT, tempo, True)
                    break
            if chosen:
                break
    if not chosen:
        dur = getc(star)[2]
        lim = slot_e - CUT_MARGIN_HARD - DELAY_TIGHT - slot_s
        raise FitError(
            f"{act['actId']}: nao cabe na janela [{slot_s}, {slot_e}]: melhor rate +{star}% com pausas comprimidas "
            f"da {dur:.2f} s de fala; limite duro {lim:.2f} s; exigiria atempo {dur / lim:.2f} > {ATEMPO_MAX}")

    r, delay, tempo, compressed = chosen
    if compressed:
        samples, words, dur, removed = getc(r)
    else:
        samples, words, dur = get(r)
        removed = 0.0
    if tempo != 1.0:
        samples = apply_atempo(samples, tempo)
    start_at = slot_s + delay
    out_words = []
    for w in words:
        out_words.append({
            "text": w["text"],
            "start": start_at + w["start"] / tempo,
            "end": start_at + w["end"] / tempo,
        })
    return {
        "id": act["actId"], "slot": (slot_s, slot_e), "samples": samples, "words": out_words,
        "rate": f"+{r}%", "tempo": tempo, "delay": delay, "startAt": start_at,
        "pauseRemoved": round(removed, 3),
    }


def compress_pauses(samples: np.ndarray, words: list[dict]) -> tuple[np.ndarray, list[dict], float]:
    """Encurta para PAUSE_KEEP todo silêncio entre palavras maior que PAUSE_KEEP.

    O corte cai dentro do trecho realmente silencioso do áudio (varredura em quadros de 5 ms),
    com crossfade de XFADE s, e os timestamps das palavras seguintes recuam o mesmo tanto.
    """
    n_x = int(round(XFADE * SR))
    frame = int(round(0.005 * SR))
    words = [dict(w) for w in words]
    cuts: list[tuple[int, int, int]] = []  # (a, b, índice da palavra seguinte)
    for i in range(len(words) - 1):
        g0, g1 = words[i]["end"], words[i + 1]["start"]
        if g1 - g0 <= PAUSE_KEEP + 0.005:
            continue
        # trecho quieto contíguo que contém o centro da pausa
        i0 = max(0, int(g0 * SR) - frame * 4)
        i1 = min(len(samples), int(g1 * SR) + frame * 4)
        seg = np.abs(samples[i0:i1])
        nfr = len(seg) // frame
        if nfr < 3:
            continue
        quiet = seg[: nfr * frame].reshape(nfr, frame).max(axis=1) < QUIET_THR
        center = min(nfr - 1, max(0, ((int((g0 + g1) / 2 * SR)) - i0) // frame))
        if not quiet[center]:
            continue
        lo = center
        while lo > 0 and quiet[lo - 1]:
            lo -= 1
        hi = center
        while hi + 1 < nfr and quiet[hi + 1]:
            hi += 1
        q0, q1 = i0 + lo * frame, i0 + (hi + 1) * frame
        # margem de n_x de cada lado para o crossfade ficar em silêncio
        avail = (q1 - q0) - 2 * n_x
        want = int(round((g1 - g0 - PAUSE_KEEP) * SR))
        cut = min(avail, want)
        if cut < frame:
            continue
        mid = (q0 + q1) // 2
        a = mid - cut // 2
        b = a + cut
        cuts.append((a, b, i + 1))
    out = samples
    for a, b, _ in sorted(cuts, reverse=True):
        left, right = out[:a], out[b:]
        t = np.linspace(0.0, 1.0, n_x, dtype=np.float32)
        x = left[a - n_x:a] * (1 - t) + right[:n_x] * t
        out = np.concatenate([left[: a - n_x], x, right[n_x:]])
    removed_total = 0.0
    for a, b, nxt in cuts:
        c = (b - a) / SR
        removed_total += c
        for j in range(nxt, len(words)):
            words[j]["start"] -= c
            words[j]["end"] -= c
    return out.astype(np.float32), words, removed_total


# --------------------------------------------------------------------------- montagem
def loudness_pass(master_wav: Path, out_wav: Path) -> dict:
    """highpass + loudnorm em 2 passadas (linear) e ajuste exato para 60.000 s."""
    I, TP, LRA = -16, -1.5, 7
    base = "highpass=f=80,"
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(master_wav), "-af",
         f"{base}loudnorm=I={I}:TP={TP}:LRA={LRA}:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    if not m:
        raise RuntimeError("loudnorm (passada 1) não devolveu medições:\n" + r.stderr[-1200:])
    meas = json.loads(m.group(0))
    lin = (f"loudnorm=I={I}:TP={TP}:LRA={LRA}:measured_I={meas['input_i']}:measured_TP={meas['input_tp']}"
           f":measured_LRA={meas['input_lra']}:measured_thresh={meas['input_thresh']}"
           f":offset={meas['target_offset']}:linear=true:print_format=json")
    fin = f"apad=whole_dur={TOTAL},atrim=end={TOTAL}"
    r2 = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-y", "-i", str(master_wav), "-af", f"{base}{lin},{fin}",
         "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(out_wav)],
        capture_output=True, text=True)
    if r2.returncode != 0:
        raise RuntimeError("loudnorm (passada 2) falhou:\n" + r2.stderr[-1200:])
    m2 = re.search(r"\{[^{}]*\"normalization_type\"[^{}]*\}", r2.stderr, re.S)
    info = json.loads(m2.group(0)) if m2 else {}
    if info.get("normalization_type") != "linear":
        # fallback determinístico: ganho calculado (sem lookahead, sem deslocar o áudio)
        gain = min(I - float(meas["input_i"]), TP - float(meas["input_tp"]))
        r3 = subprocess.run(
            ["ffmpeg", "-hide_banner", "-nostats", "-y", "-i", str(master_wav), "-af",
             f"{base}volume={gain:.3f}dB,{fin}", "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", str(out_wav)],
            capture_output=True, text=True)
        if r3.returncode != 0:
            raise RuntimeError("ganho calculado falhou:\n" + r3.stderr[-1200:])
        info = {"normalization_type": f"gain {gain:.2f} dB", "measured": meas}
    return info


def volumedetect(path: Path) -> tuple[float, float]:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af", "volumedetect",
                        "-f", "null", "-"], capture_output=True, text=True)
    mean = float(re.search(r"mean_volume:\s*(-?[\d.]+)", r.stderr).group(1))
    mx = float(re.search(r"max_volume:\s*(-?[\d.]+)", r.stderr).group(1))
    return mean, mx


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true", help="usa hyperframes tts (Kokoro) em vez do edge-tts")
    args = ap.parse_args()

    acts_in = json.loads(SCRIPT_JSON.read_text(encoding="utf-8"))
    offline = args.offline
    built: list[dict] = []
    for a in acts_in:
        try:
            built.append(build_act(a, offline))
        except FitError:
            raise
        except Exception as exc:  # falha de rede no edge-tts -> fallback offline, uma única vez
            if offline:
                raise
            print(f"[aviso] {a['actId']}: edge-tts falhou ({exc!r}); tentando fallback offline", file=sys.stderr)
            offline = True
            built = []
            for b in acts_in:
                built.append(build_act(b, True))
            break

    master = np.zeros(int(round(TOTAL * SR)), dtype=np.float32)
    for b in built:
        i0 = int(round(b["startAt"] * SR))
        seg = b["samples"]
        i1 = min(i0 + len(seg), len(master))
        master[i0:i1] += seg[: i1 - i0]

    OUT_WAV.parent.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    master_wav = CACHE / "master_raw.wav"
    pcm = (np.clip(master, -1, 1) * 32767).astype("<i2")
    import wave
    with wave.open(str(master_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())

    info = loudness_pass(master_wav, OUT_WAV)

    # transcript
    acts_out, words_out, n = [], [], 0
    for b in built:
        ws = b["words"]
        for w in ws:
            words_out.append({"id": f"w{n}", "act": b["id"], "text": w["text"],
                              "start": round(w["start"], 3), "end": round(w["end"], 3)})
            n += 1
        # estritamente crescente: end > start e end <= start do próximo (+0.05)
        acts_out.append({
            "id": b["id"],
            "start": round(b["startAt"], 3),
            "end": round(ws[-1]["end"], 3),
            "speechStart": round(ws[0]["start"], 3),
            "speechEnd": round(ws[-1]["end"], 3),
            "rate": b["rate"], "pauseRemoved": b["pauseRemoved"], "tempo": b["tempo"], "delay": b["delay"],
        })
    for i, w in enumerate(words_out):
        if w["end"] <= w["start"]:
            w["end"] = round(w["start"] + 0.02, 3)
        if i + 1 < len(words_out) and w["end"] > words_out[i + 1]["start"]:
            w["end"] = round(max(w["start"] + 0.02, words_out[i + 1]["start"]), 3)

    transcript = {
        "engine": "kokoro-hyperframes-offline" if offline else "edge-tts",
        "voice": OFFLINE_VOICE if offline else VOICE,
        "duration": TOTAL,
        "normalization": info.get("normalization_type"),
        "acts": acts_out,
        "words": words_out,
    }
    OUT_TRANSCRIPT.write_text(json.dumps(transcript, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    mean, mx = volumedetect(OUT_WAV)
    print(f"engine={transcript['engine']} voice={transcript['voice']} words={len(words_out)}")
    for a in acts_out:
        print(f"  {a['id']}: rate={a['rate']} tempo={a['tempo']} delay={a['delay']} "
              f"speech={a['speechStart']}..{a['speechEnd']}")
    print(f"normalização={transcript['normalization']} mean={mean} dB max={mx} dB wav={OUT_WAV}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
