#!/usr/bin/env python3
"""CodeCraft - 9 stems SFX chiptune originais (48 kHz, mono, pico -1,5 dBFS) para o video 9:16.

Tudo e sintetizado aqui (numpy), sem amostras externas. O transiente principal de cada stem cai em
t = 0,005 s (5 ms de silencio digital antes do ataque), para alinhar o SFX ao frame de cue.

Tributos fieis a src/web/sound.ts (le-se somente; nada la e alterado):
  moeda  - triangle 988 Hz (0,08 s) + triangle 1319 Hz (0,16 s a partir de +0,08 s)
  alerta - square 660 Hz (0,12 s) + square 880 Hz (0,18 s a partir de +0,18 s)
  falha  - sawtooth 220 -> 110 Hz (rampa linear, 0,35 s)
  envelope de sound.ts: 0 -> 0,06 em 10 ms (linear), sustenta e cai linearmente nos ultimos 40 ms.

Arquivos: sfx_glitch_shatter, sfx_coin, sfx_alert, sfx_fail, sfx_vs_slam, sfx_whoosh_1/2/3,
sfx_victory_fanfare em docs/video/assets/audio/.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile

SR = 48000
ONSET = 0.005                      # transiente principal
PEAK_DB = -1.5
OUT = Path(__file__).resolve().parents[1] / "assets" / "audio"


# ----------------------------------------------------------------------------------------------
# Osciladores band-limited (soma aditiva ate ~20 kHz com janela sigma de Lanczos)
# ----------------------------------------------------------------------------------------------
def _harmonics(f_hi: float, odd_only: bool = False) -> np.ndarray:
    n = max(1, int(min(20000.0, 0.45 * SR) / max(f_hi, 1.0)))
    k = np.arange(1, n + 1)
    return k[k % 2 == 1] if odd_only else k


def osc(kind: str, phase: np.ndarray, f_hi: float, duty: float = 0.25) -> np.ndarray:
    """phase em ciclos (acumulada); f_hi = maior frequencia instantanea (limita os harmonicos)."""
    th = 2.0 * np.pi * phase
    if kind == "sine":
        return np.sin(th)
    k = _harmonics(f_hi, odd_only=kind in ("triangle", "square"))
    sigma = np.sinc(k / (k.max() + 1.0))
    out = np.zeros_like(th)
    for kk, sg in zip(k, sigma):
        if kind == "triangle":
            out += sg * ((-1.0) ** ((kk - 1) // 2)) / (kk * kk) * np.sin(kk * th)
        elif kind == "square":
            out += sg * np.sin(kk * th) / kk
        elif kind == "sawtooth":
            out += sg * ((-1.0) ** (kk + 1)) / kk * np.sin(kk * th)
        elif kind == "pulse":
            out += sg * (2.0 / (kk * np.pi)) * np.sin(kk * np.pi * duty) * np.cos(kk * (th - np.pi * duty))
        else:
            raise ValueError(kind)
    scale = {"triangle": 8.0 / np.pi ** 2, "square": 4.0 / np.pi, "sawtooth": 2.0 / np.pi, "pulse": 1.0}[kind]
    return out * scale


def freq_ramp(f0: float, f1: float, n: int, linear: bool = True) -> np.ndarray:
    u = np.linspace(0.0, 1.0, n, endpoint=False)
    return f0 + (f1 - f0) * u if linear else f0 * (f1 / f0) ** u


def phase_of(freq: np.ndarray) -> np.ndarray:
    ph = np.cumsum(freq) / SR
    return ph - ph[0]


def web_env(n: int, level: float = 1.0, attack: float = 0.010, release: float = 0.040) -> np.ndarray:
    """Envelope de src/web/sound.ts: 0 -> level em `attack`, sustenta e rampa a 0 nos ultimos `release` s."""
    t = np.arange(n) / SR
    dur = n / SR
    env = np.minimum(t / attack, 1.0)
    rel_start = dur - release
    if rel_start > attack:
        env = np.where(t >= rel_start, np.clip((dur - t) / release, 0.0, 1.0), env)
    else:
        env = np.minimum(env, np.clip((dur - t) / release, 0.0, 1.0))
    return env * level


def bitcrush(x: np.ndarray, bits: int) -> np.ndarray:
    q = 2 ** (bits - 1)
    return np.round(x * q) / q


class Track:
    def __init__(self, total: float) -> None:
        self.n = int(round(total * SR))
        self.x = np.zeros(self.n)

    def add(self, t0: float, y: np.ndarray, gain: float = 1.0) -> None:
        i = int(round(t0 * SR))
        j = min(i + y.size, self.n)
        if i < self.n and j > i:
            self.x[i:j] += gain * y[: j - i]

    def fade_tail(self, secs: float) -> None:
        m = int(secs * SR)
        self.x[-m:] *= np.linspace(1.0, 0.0, m)


def save(name: str, tr: Track) -> None:
    x = tr.x.copy()
    pk = np.max(np.abs(x))
    x *= 10.0 ** (PEAK_DB / 20.0) / pk
    OUT.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(np.round(x * 32767.0), -32767, 32767).astype(np.int16)
    wavfile.write(str(OUT / f"{name}.wav"), SR, pcm)
    first = int(np.argmax(np.abs(x) > 0.05 * np.max(np.abs(x))))
    peak_i = int(np.argmax(np.abs(x)))
    print(f"{name}.wav  dur={x.size / SR:.3f}s  pico={20 * np.log10(np.max(np.abs(pcm)) / 32768):.2f} dBFS"
          f"  inicio(5%)={first / SR * 1000:.1f} ms  pico em {peak_i / SR * 1000:.1f} ms")


def note(kind: str, f0: float, dur: float, f1: float | None = None, level: float = 0.06,
         duty: float = 0.25) -> np.ndarray:
    """Nota no estilo de sound.ts (oscilador + envelope 10 ms / release 40 ms)."""
    n = int(round(dur * SR))
    fr = freq_ramp(f0, f1 if f1 is not None else f0, n)
    return osc(kind, phase_of(fr), max(f0, f1 or f0), duty) * web_env(n, level)


def expenv(n: int, tau: float, attack: float = 0.001) -> np.ndarray:
    t = np.arange(n) / SR
    return np.minimum(t / attack, 1.0) * np.exp(-t / tau)


# ----------------------------------------------------------------------------------------------
# Filtro SVF (TPT) passa-banda com varredura de frequencia (para os whooshes)
# ----------------------------------------------------------------------------------------------
def svf_bandpass(x: np.ndarray, fc: np.ndarray, q: float) -> np.ndarray:
    g = np.tan(np.pi * np.minimum(fc, 0.45 * SR) / SR)
    k = 1.0 / q
    a1 = 1.0 / (1.0 + g * (g + k))
    a2 = g * a1
    a3 = g * a2
    out = np.zeros_like(x)
    s1 = s2 = 0.0
    for i in range(x.size):
        v3 = x[i] - s2
        v1 = a1[i] * s1 + a2[i] * v3
        v2 = s2 + a2[i] * s1 + a3[i] * v3
        s1 = 2.0 * v1 - s1
        s2 = 2.0 * v2 - s2
        out[i] = v1
    return out


# ----------------------------------------------------------------------------------------------
# Os 9 stems
# ----------------------------------------------------------------------------------------------
def sfx_coin() -> None:
    tr = Track(0.32)
    tr.add(ONSET, note("triangle", 988.0, 0.08))
    tr.add(ONSET + 0.08, note("triangle", 1319.0, 0.16))
    # brilho (harmonico de 2637 Hz) decaindo sobre a segunda nota
    n = int(0.215 * SR)
    spark = osc("triangle", phase_of(np.full(n, 2637.0)), 2637.0) * expenv(n, 0.07, 0.004) * 0.03
    tr.add(ONSET + 0.08, spark)
    tr.fade_tail(0.015)
    save("sfx_coin", tr)


def sfx_alert() -> None:
    tr = Track(0.38)
    dry = Track(0.38)
    dry.add(ONSET, note("square", 660.0, 0.12))
    dry.add(ONSET + 0.18, note("square", 880.0, 0.18))
    tr.add(0.0, dry.x)
    # eco chiptune: copia de 4 bits atrasada 60 ms a 30%
    delay = int(0.060 * SR)
    echo = bitcrush(dry.x / (np.max(np.abs(dry.x)) + 1e-9), 4) * np.max(np.abs(dry.x))
    tr.add(delay / SR, echo, 0.30)
    tr.fade_tail(0.03)
    save("sfx_alert", tr)


def sfx_fail() -> None:
    tr = Track(0.45)
    tr.add(ONSET, note("sawtooth", 220.0, 0.35, 110.0))
    # impacto grave: seno 70 -> 36 Hz com ataque seco
    n = int(0.40 * SR)
    sub = np.sin(phase_of(freq_ramp(70.0, 36.0, n, linear=False)) * 2.0 * np.pi) * expenv(n, 0.13, 0.002)
    tr.add(ONSET, np.tanh(1.8 * sub) * 0.075)
    tr.fade_tail(0.04)
    save("sfx_fail", tr)


def sfx_glitch_shatter() -> None:
    rng = np.random.default_rng(2730)
    total = 0.55
    tr = Track(total)
    n = int((total - ONSET) * SR)
    t = np.arange(n) / SR
    # ruido bitcrushed com taxa de amostragem despencando (pitch drop) e portao de stutter acelerando para tras
    table = rng.uniform(-1.0, 1.0, 8192)
    rate = 18000.0 * (1500.0 / 18000.0) ** np.minimum(t / 0.5, 1.0)
    idx = np.floor(np.cumsum(rate) / SR).astype(np.int64) % table.size
    noise = bitcrush(table[idx], 4)
    gate_f = 55.0 * (14.0 / 55.0) ** np.minimum(t / 0.5, 1.0)
    gate = (phase_of(gate_f) % 1.0) < 0.55
    depth = np.clip((t - 0.04) / 0.12, 0.0, 1.0)
    noise = noise * np.where(gate, 1.0, 1.0 - depth) * expenv(n, 0.11, 0.0008)
    tr.add(ONSET, noise, 0.55)
    # queda tonal quadrada 2400 -> 90 Hz, 3 bits
    fr = 2400.0 * (90.0 / 2400.0) ** np.minimum(t / 0.5, 1.0)
    sq = bitcrush(np.where((phase_of(fr) % 1.0) < 0.5, 1.0, -1.0), 3) * expenv(n, 0.14, 0.001)
    tr.add(ONSET, sq, 0.28)
    # impacto subgrave 110 -> 30 Hz
    m = int(0.30 * SR)
    sub = np.sin(2.0 * np.pi * phase_of(freq_ramp(110.0, 30.0, m, linear=False))) * expenv(m, 0.10, 0.001)
    tr.add(ONSET, np.tanh(2.0 * sub), 0.85)
    # 16 blocos de pixel: blips de 12 ms em alturas sorteadas (semente fixa), espalhados e cada vez mais fracos
    for b in range(16):
        t0 = ONSET + 0.03 + b * 0.028 + rng.uniform(0.0, 0.012)
        f = float(rng.choice([392.0, 523.25, 659.25, 783.99, 1046.5, 1318.5, 1760.0, 2349.3]))
        mm = int(0.012 * SR)
        blip = np.where((phase_of(np.full(mm, f)) % 1.0) < 0.5, 1.0, -1.0) * np.linspace(1.0, 0.0, mm)
        tr.add(t0, blip, 0.20 * (1.0 - b / 20.0))
    tr.fade_tail(0.06)
    save("sfx_glitch_shatter", tr)


def sfx_vs_slam() -> None:
    rng = np.random.default_rng(1993)
    total = 0.60
    tr = Track(total)
    n = int((total - ONSET) * SR)
    # estalo de ruido (25 ms) + boom grave 120 -> 38 Hz
    crack = rng.uniform(-1.0, 1.0, n) * expenv(n, 0.007, 0.0005)
    tr.add(ONSET, bitcrush(crack, 5), 0.60)
    boom = np.sin(2.0 * np.pi * phase_of(freq_ramp(120.0, 38.0, n, linear=False))) * expenv(n, 0.15, 0.001)
    tr.add(ONSET, np.tanh(2.2 * boom), 0.95)
    # acorde de quinta (D3 + A3 + D4 + A4) em pulso 12,5% de 5 bits, decaindo
    for f, g in ((146.83, 0.50), (220.0, 0.42), (293.66, 0.34), (440.0, 0.20)):
        w = osc("pulse", phase_of(np.full(n, f)), f, duty=0.125)
        tr.add(ONSET, bitcrush(w, 5) * expenv(n, 0.22, 0.002), g * 0.55)
    # anel metalico: parciais inarmonicos de um sino
    for ratio, g in ((2.76, 0.30), (5.40, 0.18), (8.93, 0.10)):
        f = 220.0 * ratio
        tr.add(ONSET, np.sin(2.0 * np.pi * phase_of(np.full(n, f))) * expenv(n, 0.12, 0.001), g * 0.55)
    tr.fade_tail(0.08)
    save("sfx_vs_slam", tr)


def _whoosh(name: str, seed: int, f0: float, f1: float, q: float, hold: float, bits: int, tone: tuple | None) -> None:
    rng = np.random.default_rng(seed)
    total = 0.28
    tr = Track(total)
    n = int((total - ONSET) * SR)
    t = np.arange(n) / SR
    u = t / (n / SR)
    # ruido amostrado-e-segurado (taxa `hold`) -> passa-banda varrendo f0 -> f1
    steps = np.floor(np.arange(n) * hold / SR).astype(np.int64)
    base = rng.uniform(-1.0, 1.0, steps.max() + 1)
    noise = base[steps]
    fc = f0 * (f1 / f0) ** u
    sweep = bitcrush(svf_bandpass(noise, fc, q) / q ** 0.5, bits)
    env = np.minimum(t / 0.002, 1.0) * (1.0 - u) ** 1.4          # ataque seco em 5 ms, cauda suave
    tr.add(ONSET, sweep * env, 1.0)
    if tone is not None:
        ta, tb, tg = tone
        fr = ta * (tb / ta) ** u
        sq = np.where((phase_of(fr) % 1.0) < 0.25, 1.0, -1.0)
        tr.add(ONSET, bitcrush(sq, 4) * env * (1.0 - u), tg)
    tr.fade_tail(0.02)
    save(name, tr)


def sfx_whoosh_1() -> None:
    _whoosh("sfx_whoosh_1", 11, 450.0, 6500.0, 2.2, 16000.0, 5, None)                 # varredura para cima


def sfx_whoosh_2() -> None:
    _whoosh("sfx_whoosh_2", 22, 7500.0, 380.0, 3.0, 22050.0, 6, (1800.0, 280.0, 0.18))  # varredura para baixo


def sfx_whoosh_3() -> None:
    _whoosh("sfx_whoosh_3", 33, 1100.0, 9000.0, 6.0, 12000.0, 4, (500.0, 2200.0, 0.14))  # estreita, assobiada


def sfx_victory_fanfare() -> None:
    tr = Track(1.60)
    # arpejo E5 G#5 B5 E6 (80 ms cada, pulso 25%) e acorde final em Mi maior com vibrato
    E5, G5, B5, E6 = 659.26, 830.61, 987.77, 1318.51
    step = 0.090
    for i, f in enumerate((E5, G5, B5)):
        n = int(0.110 * SR)
        w = osc("pulse", phase_of(np.full(n, f)), f, duty=0.25)
        tr.add(ONSET + i * step, w * expenv(n, 0.10, 0.003) * np.clip((0.110 - np.arange(n) / SR) / 0.015, 0, 1), 0.55)
    t_chord = ONSET + 3 * step
    n = int((1.60 - t_chord) * SR)
    t = np.arange(n) / SR
    vib = 1.0 + 0.0035 * np.clip((t - 0.15) / 0.2, 0.0, 1.0) * np.sin(2.0 * np.pi * 5.5 * t)
    env = np.minimum(t / 0.004, 1.0) * (0.55 + 0.45 * np.exp(-t / 0.30))
    env *= np.clip((n / SR - t) / 0.35, 0.0, 1.0) ** 1.3          # cauda de 350 ms
    lead = osc("pulse", phase_of(E6 * vib), E6 * 1.01, duty=0.25)
    tr.add(t_chord, lead * env, 0.55)
    for f, g in ((B5, 0.30), (G5, 0.22)):                        # B5 -> E6: o salto do "moeda"
        h = osc("pulse", phase_of(np.full(n, f)), f, duty=0.125)
        tr.add(t_chord, h * env, g)
    tri = np.floor((osc("triangle", phase_of(np.full(n, 164.81)), 164.81) + 1.0) * 8.0).clip(0, 15) / 7.5 - 1.0
    tr.add(t_chord, tri * env, 0.42)                              # E3 triangulo 4 bits
    save("sfx_victory_fanfare", tr)


def main() -> int:
    sfx_glitch_shatter()
    sfx_coin()
    sfx_alert()
    sfx_fail()
    sfx_vs_slam()
    sfx_whoosh_1()
    sfx_whoosh_2()
    sfx_whoosh_3()
    sfx_victory_fanfare()
    return 0


if __name__ == "__main__":
    sys.exit(main())
