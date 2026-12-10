#!/usr/bin/env python3
"""CodeCraft - trilha 8-bit original (NES/SNES, 4 canais) para o video "QUEST: SHIP BEFORE DINNER".

Gera docs/video/assets/audio/music_8bit.wav com exatos 2.880.000 amostras estereo a 48 kHz (60,000 s).
Tudo e sintetizado aqui (numpy + scipy), sem amostras externas e sem aleatoriedade nao semeada.

Canais (estilo NES APU):
  1. pulse25   - quadrada 25% (lead), ADSR com ataque de 4 ms, vibrato de 5,5 Hz em notas longas
  2. pulse125  - quadrada 12,5% (arpejos em semicolcheia, assinatura Castlevania/Shovel Knight)
  3. tri4bit   - triangular quantizada em 16 niveis (4 bits) para o baixo
  4. drums     - kick (150->42 Hz em 70 ms), caixa LFSR (1,2-5 kHz, 95 ms), hat LFSR (7-12 kHz, 28 ms)

Relogio: 132 BPM, 33 compassos 4/4 = 528 semicolcheias = 60,000 s.
Arranjo (seis atos): ver ACT_* e PROG abaixo. A fanfarra final cita B5->E6 do "moeda" de src/web/sound.ts.

Uso:  "C:/Users/User/AppData/Local/Programs/Python/Python311/python.exe" docs/video/scripts/generate_music.py
      (sempre o Python 3.11; usa ffmpeg do PATH para o loudnorm)
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile

# ----------------------------------------------------------------------------------------------
# Constantes globais
# ----------------------------------------------------------------------------------------------
SR = 48000
BPM = 132.0
BARS = 33
TOTAL_SEC = 60.0
N_SAMPLES = 2_880_000
STEP = 60.0 / BPM / 4.0          # semicolcheia = 0,113636 s
BAR = 16 * STEP                  # compasso = 1,818182 s
OS = 4                           # sobreamostragem dos canais tonais (anti-aliasing)
OSR = SR * OS
FADE_START = 59.2                # fade final 59,2 -> 60,0 s
LUFS_TARGET = -15.0
TP_TARGET = -1.5

ROOT = Path(__file__).resolve().parents[1]
OUT_WAV = ROOT / "assets" / "audio" / "music_8bit.wav"
CACHE = ROOT / ".cache"

assert abs(BARS * BAR - TOTAL_SEC) < 1e-9
assert round(TOTAL_SEC * SR) == N_SAMPLES

# Ganhos de canal (antes da masterizacao)
G_LEAD, G_ARP, G_TRI = 0.30, 0.17, 0.42
G_KICK, G_SNARE, G_HAT = 0.60, 0.34, 0.13

# Panoramica (-1 = esquerda, +1 = direita)
PAN_LEAD, PAN_ARP, PAN_TRI, PAN_DRUMS, PAN_HAT = -0.15, 0.20, 0.0, 0.0, 0.10


def mtof(m: float) -> float:
    return 440.0 * 2.0 ** ((m - 69.0) / 12.0)


def gtime(bar: int, step: int) -> float:
    """Tempo em segundos do passo `step` (0..15) do compasso `bar` (1..33)."""
    return ((bar - 1) * 16 + step) * STEP


# ----------------------------------------------------------------------------------------------
# Sintese - canais tonais (renderizados a 4x e decimados com filtro FIR + passa-baixa 12 kHz)
# ----------------------------------------------------------------------------------------------
class TonalChannel:
    def __init__(self) -> None:
        self.buf = np.zeros(N_SAMPLES * OS, dtype=np.float32)

    def tone(self, t0: float, dur: float, freq: float, vol: float, *, wave: str, duty: float = 0.25,
             vib: bool = False, attack: float = 0.004, tau: float = 0.12, sustain: float = 0.72,
             release: float = 0.014, bits: int | None = None, vol_end: float | None = None) -> None:
        if vol <= 0.0:
            return
        n = int(round((dur + release) * OSR))
        i0 = int(round(t0 * OSR))
        if n <= 0 or i0 >= self.buf.size:
            return
        t = np.arange(n) / OSR
        f = np.full(n, freq)
        if vib:
            ramp = np.clip((t - 0.10) / 0.16, 0.0, 1.0)            # entra depois de ~100 ms
            f = f * 2.0 ** ((0.30 * ramp * np.sin(2.0 * np.pi * 5.5 * t)) / 12.0)
        ph = np.cumsum(f) / OSR
        ph -= ph[0]
        if wave == "pulse":
            w = np.where((ph % 1.0) < duty, 1.0, -1.0) - (2.0 * duty - 1.0)   # remove o DC do pulso
        else:  # triangular de 4 bits (16 niveis, como o APU do NES)
            tri = 2.0 * np.abs(2.0 * ((ph + 0.25) % 1.0) - 1.0) - 1.0
            levels = 2 ** (bits or 4)
            q = np.clip(np.floor((tri + 1.0) * 0.5 * levels), 0, levels - 1)
            w = q / (levels - 1) * 2.0 - 1.0
            w = w - 0.0
        # envelope ADSR: ataque linear, decaimento exponencial ate o sustain, release linear
        env = np.minimum(t / attack, 1.0)
        env = env * (sustain + (1.0 - sustain) * np.exp(-np.maximum(t - attack, 0.0) / tau))
        if wave != "pulse":
            env = np.minimum(t / 0.003, 1.0)                        # triangulo do NES nao tem volume
        held = t < dur
        lvl_end = env[max(int(dur * OSR) - 1, 0)]
        rel = np.clip(1.0 - (t - dur) / release, 0.0, 1.0)
        env = np.where(held, env, lvl_end * rel)
        if vol_end is not None:
            env = env * np.interp(t, [0.0, dur], [1.0, vol_end / vol])
        x = (w * env * vol).astype(np.float32)
        j = min(i0 + n, self.buf.size)
        self.buf[i0:j] += x[: j - i0]

    def render(self) -> np.ndarray:
        y = signal.resample_poly(self.buf.astype(np.float64), 1, OS, window=("kaiser", 8.6))
        y = y[:N_SAMPLES]
        sos = signal.butter(4, 12000.0, btype="low", fs=SR, output="sos")
        y = signal.sosfiltfilt(sos, y)
        hp = signal.butter(2, 18.0, btype="high", fs=SR, output="sos")
        return signal.sosfilt(hp, y)


# ----------------------------------------------------------------------------------------------
# Sintese - percussao (ruido LFSR de 15 bits, deterministico)
# ----------------------------------------------------------------------------------------------
def _lfsr(short: bool) -> np.ndarray:
    state, out = 1, np.empty(32767)
    tap = 6 if short else 1
    for k in range(32767):
        out[k] = 1.0 if (state & 1) else -1.0
        fb = (state & 1) ^ ((state >> tap) & 1)
        state = (state >> 1) | (fb << 14)
    return out


LFSR_LONG, LFSR_SHORT = _lfsr(False), _lfsr(True)
SOS_SNARE = signal.butter(2, [1200.0, 5000.0], btype="band", fs=SR, output="sos")
SOS_HAT = signal.butter(2, [7000.0, 11800.0], btype="band", fs=SR, output="sos")
SOS_CRASH = signal.butter(2, [4500.0, 11800.0], btype="band", fs=SR, output="sos")


def _noise(n: int, rate: float, seq: np.ndarray, offset: int) -> np.ndarray:
    idx = (np.floor(np.arange(n) * rate / SR).astype(np.int64) + offset) % seq.size
    return seq[idx]


class Drums:
    def __init__(self) -> None:
        self.main = np.zeros(N_SAMPLES, dtype=np.float32)
        self.hats = np.zeros(N_SAMPLES, dtype=np.float32)

    @staticmethod
    def _add(buf: np.ndarray, t0: float, x: np.ndarray) -> None:
        i = int(round(t0 * SR))
        if i >= buf.size:
            return
        j = min(i + x.size, buf.size)
        buf[i:j] += x[: j - i].astype(np.float32)

    def kick(self, t0: float, vel: float) -> None:
        n = int(0.26 * SR)
        t = np.arange(n) / SR
        tau = 0.070 / np.log(150.0 / 42.0)                        # 150 Hz -> 42 Hz em 70 ms
        f = np.where(t < 0.070, 150.0 * np.exp(-t / tau), 42.0)
        ph = 2.0 * np.pi * np.cumsum(f) / SR
        env = np.minimum(t / 0.0015, 1.0) * np.exp(-t / 0.085)
        env *= np.clip(1.0 - (t - (0.26 - 0.02)) / 0.02, 0.0, 1.0)
        x = np.tanh(1.7 * np.sin(ph) * env) / np.tanh(1.7)
        self._add(self.main, t0, x * vel * G_KICK)

    def snare(self, t0: float, vel: float, offset: int) -> None:
        n = int(0.095 * SR)
        t = np.arange(n) / SR
        noise = _noise(n, 16000.0, LFSR_LONG, offset)
        noise = signal.sosfilt(SOS_SNARE, noise) * 2.4
        body = (2.0 * np.abs(2.0 * ((190.0 * t) % 1.0) - 1.0) - 1.0) * np.exp(-t / 0.018) * 0.55
        env = np.minimum(t / 0.001, 1.0) * np.exp(-t / 0.030)
        env *= np.clip((0.095 - t) / 0.012, 0.0, 1.0)
        self._add(self.main, t0, (noise * env + body) * vel * G_SNARE)

    def hat(self, t0: float, vel: float, offset: int) -> None:
        n = int(0.028 * SR)
        t = np.arange(n) / SR
        noise = signal.sosfilt(SOS_HAT, _noise(n, float(SR), LFSR_SHORT, offset)) * 3.0
        env = np.minimum(t / 0.0006, 1.0) * np.exp(-t / 0.008) * np.clip((0.028 - t) / 0.004, 0.0, 1.0)
        self._add(self.hats, t0, noise * env * vel * G_HAT)

    def crash(self, t0: float, vel: float, offset: int) -> None:
        """Hi-hat aberto longo, usado como marcador de cabeca de ato."""
        n = int(0.55 * SR)
        t = np.arange(n) / SR
        noise = signal.sosfilt(SOS_CRASH, _noise(n, float(SR), LFSR_LONG, offset)) * 2.6
        env = np.minimum(t / 0.001, 1.0) * np.exp(-t / 0.13) * np.clip((0.55 - t) / 0.05, 0.0, 1.0)
        self._add(self.hats, t0, noise * env * vel * G_HAT * 1.6)


# ----------------------------------------------------------------------------------------------
# Teoria: acordes, progressao e mapa de atos
# ----------------------------------------------------------------------------------------------
CHORDS = {
    "Dm": (2, (0, 3, 7)), "Bb": (10, (0, 4, 7)), "C": (0, (0, 4, 7)), "F": (5, (0, 4, 7)),
    "Gm": (7, (0, 3, 7)), "A7": (9, (0, 4, 7, 10)), "Eb": (3, (0, 4, 7)), "D7": (2, (0, 4, 7, 10)),
    "Em": (4, (0, 3, 7)), "B7": (11, (0, 4, 7, 10)), "D": (2, (0, 4, 7)), "E": (4, (0, 4, 7)),
    "A": (9, (0, 4, 7)), "B": (11, (0, 4, 7)), "C#m": (1, (0, 3, 7)),
}

PROG: dict[int, tuple[str, ...]] = {}
for _b in (1, 2):
    PROG[_b] = ("Dm",)
PROG.update({
    # Ato 2 - tema Overworld: Dm Bb C Dm / F C Gm A7 (6 compassos, os dois ultimos com 2 acordes por compasso)
    3: ("Dm",), 4: ("Bb",), 5: ("C",), 6: ("Dm",), 7: ("F", "C"), 8: ("Gm", "A7"),
    # Ato 3 - verso: F C Dm Bb ...
    9: ("F",), 10: ("C",), 11: ("Dm",), 12: ("Bb",), 13: ("Dm", "C"), 14: ("Bb", "D7"),
    # Ato 4 - BOSS: Gm Eb F D7
    15: ("Gm",), 16: ("Eb",), 17: ("F",), 18: ("D7",), 19: ("Gm",), 20: ("Eb",), 21: ("F", "A7"),
    # Ato 5 - retorno em Dm e subida de tom inteiro no compasso 25 (Dm -> Em)
    22: ("Dm",), 23: ("Bb",), 24: ("C", "A7"), 25: ("Em",), 26: ("C",), 27: ("D", "B7"),
    # Ato 6 - fanfarra em Mi maior
    28: ("E",), 29: ("A", "B"), 30: ("C#m", "A"), 31: ("B", "B7"), 32: ("E",), 33: ("E",),
})


def section(bar: int) -> str:
    if bar <= 2:
        return "intro"
    if bar <= 8:
        return "theme"
    if bar <= 14:
        return "verse"
    if bar <= 21:
        return "boss"
    if bar <= 27:
        return "build"
    return "fanfare"


FILL_BARS = {2, 8, 14, 21, 27}


def energy(bar: int) -> float:
    """Intensidade por compasso (sobe 1 degrau a cada 2 compassos no ato 5)."""
    if bar <= 2:
        return 0.55 + 0.35 * ((bar - 1) / 1.0)
    if section(bar) == "build":
        return 0.90 + 0.10 * ((bar - 22) // 2)
    return 1.0


def segments(bar: int):
    """Gera (passo_inicial, comprimento, nome_do_acorde) para o compasso."""
    chords = PROG[bar]
    L = 16 // len(chords)
    for k, c in enumerate(chords):
        yield k * L, L, c


def pitch_in(pc: int, lo: int) -> int:
    return lo + ((pc - lo) % 12)


# ----------------------------------------------------------------------------------------------
# Melodias (passo, duracao em passos, nota MIDI). D4=62, A4=69, D5=74, A5=81, D6=86
# ----------------------------------------------------------------------------------------------
# Tema A (motivo: salto de 3 notas + resposta descendente; repete em Dm, Bb, C como sequencia)
T_A1 = [(0, 2, 69), (2, 2, 74), (4, 4, 77), (8, 2, 76), (10, 2, 74), (12, 4, 69)]
T_A2 = [(0, 2, 70), (2, 2, 74), (4, 4, 77), (8, 2, 79), (10, 2, 77), (12, 4, 74)]
T_A3 = [(0, 2, 72), (2, 2, 76), (4, 4, 79), (8, 2, 81), (10, 2, 79), (12, 4, 76)]
T_A4 = [(0, 4, 74), (4, 2, 69), (6, 2, 74), (8, 4, 77), (12, 4, 81)]                 # fecha em Dm, abre
T_B1 = [(0, 2, 77), (2, 2, 81), (4, 4, 84), (8, 2, 79), (10, 2, 76), (12, 4, 79)]    # F | C
T_B2 = [(0, 2, 82), (2, 2, 79), (4, 2, 74), (6, 2, 79), (8, 2, 76), (10, 2, 73), (12, 4, 76)]  # Gm | A7
# Tema do ato 5 (mesma frase, compasso 24 resolve em A7; depois repetida +2 semitons em Em)
T_C3 = [(0, 2, 72), (2, 2, 76), (4, 4, 79), (8, 2, 76), (10, 2, 73), (12, 4, 69)]

# Verso: uma oitava abaixo, frases curtas e pausas (deixa a banda da voz livre)
VERSE = {
    9: [(0, 3, 69), (3, 1, 72), (4, 4, 69), (10, 2, 67), (12, 4, 65)],
    10: [(0, 3, 67), (3, 1, 72), (4, 4, 67), (10, 2, 64), (12, 4, 67)],
    11: [(0, 3, 65), (3, 1, 69), (4, 4, 74), (10, 2, 72), (12, 4, 69)],
    12: [(0, 3, 74), (3, 1, 72), (4, 4, 70), (10, 2, 65), (12, 4, 69)],
    13: [(0, 2, 69), (2, 2, 65), (4, 4, 74), (8, 2, 64), (10, 2, 67), (12, 4, 72)],
    14: [(0, 3, 74), (3, 1, 70), (4, 4, 65), (8, 2, 69), (10, 2, 66), (12, 4, 69)],
}

# Boss: ritmo sincopado em semicolcheias staccato (10 ataques por compasso)
BOSS_RHYTHM = [(0, 1), (1, 1), (3, 1), (4, 2), (6, 2), (8, 1), (9, 1), (11, 1), (12, 2), (14, 2)]
BOSS_PITCHES = {
    15: [79, 79, 82, 86, 84, 82, 82, 79, 82, 86],
    16: [82, 82, 79, 75, 79, 82, 82, 87, 86, 82],
    17: [81, 81, 84, 89, 87, 84, 84, 81, 84, 89],
    18: [86, 86, 81, 78, 81, 84, 84, 81, 78, 74],
    19: [79, 79, 82, 86, 89, 86, 86, 82, 86, 91],
    20: [82, 82, 79, 75, 79, 82, 87, 86, 82, 79],
    21: [81, 81, 84, 89, 84, 85, 85, 88, 85, 81],
}

# Fanfarra (Mi maior): E5 G#5 B5 -> E6 (o B5->E6 e o motivo real do "moeda")
FANFARE = {
    28: [(0, 2, 76), (2, 2, 80), (4, 4, 83), (8, 8, 88)],
    29: [(0, 4, 88), (4, 2, 85), (6, 2, 81), (8, 2, 83), (10, 2, 87), (12, 4, 90)],
    30: [(0, 2, 80), (2, 2, 85), (4, 4, 88), (8, 2, 85), (10, 2, 81), (12, 4, 85)],
    31: [(0, 4, 90), (4, 2, 87), (6, 2, 83), (8, 2, 81), (10, 2, 83), (12, 4, 87)],
    32: [(0, 6, 88), (8, 2, 83), (10, 2, 80), (12, 4, 76)],
    33: [(0, 15, 76)],
}


def lead_events():
    """Lista de (compasso, passo, duracao_em_passos, midi, volume, staccato)."""
    ev = []

    def add(bar, items, vol=1.0, stac=False, shift=0):
        for s, d, m in items:
            ev.append((bar, s, d, m + shift, vol * energy(bar), stac))

    # Ato 1 - alarme: bipes curtos alternando Ab5 / D6 (tritono), crescendo
    for bar in (1, 2):
        beeps = (0, 3, 6, 8, 11, 14) if bar == 1 else (0, 3, 6)
        for k, s in enumerate(beeps):
            ev.append((bar, s, 1, 80 if (k % 2 == 0) else 86, 0.55 * energy(bar), True))
    # Ato 2 - tema
    add(3, T_A1); add(4, T_A2); add(5, T_A3); add(6, T_A4); add(7, T_B1); add(8, T_B2)
    # Ato 3 - verso
    for b, items in VERSE.items():
        add(b, items, vol=0.58)
    # Ato 4 - boss (staccato)
    for b, pitches in BOSS_PITCHES.items():
        if b == 21:
            rhythm = [(0, 1), (1, 1), (3, 1), (4, 2), (6, 2), (8, 1), (9, 1), (11, 1), (12, 2), (14, 2)]
        else:
            rhythm = BOSS_RHYTHM
        for (s, d), m in zip(rhythm, pitches):
            ev.append((b, s, d, m, 1.0, True))
    # Ato 5 - frase do tema (Dm) e a mesma frase +2 semitonos (Em)
    add(22, T_A1); add(23, T_A2); add(24, T_C3)
    add(25, T_A1, shift=2); add(26, T_A2, shift=2); add(27, T_C3, shift=2)
    # Ato 6 - fanfarra
    for b, items in FANFARE.items():
        add(b, items)
    return ev


# ----------------------------------------------------------------------------------------------
# Baixo triangular
# ----------------------------------------------------------------------------------------------
def bass_notes(bar: int):
    """(passo, duracao_em_passos, midi) do baixo de 4 bits para o compasso."""
    sec = section(bar)
    out = []
    if bar == 1:
        for k, m in enumerate([38, 38, 50, 38, 38, 38, 50, 39]):   # D2 D2 D3 D2 D2 D2 D3 Eb2
            out.append((k * 2, 2, m))
        return out
    if bar == 2:
        for k, m in enumerate([38, 38, 50, 38]):
            out.append((k * 2, 2, m))
        for k, m in enumerate([45, 45, 57, 45, 45, 57, 45, 57]):    # pedal em A2: dominante pro drop
            out.append((8 + k, 1, m))
        return out
    if bar == 33:
        return [(0, 15, 40)]                                        # E2 sustentado (fade)
    style = "theme"
    if sec == "verse":
        style = "verse"
    elif sec == "boss" or (sec == "build" and bar >= 24):
        style = "boss"
    elif sec == "fanfare":
        style = "fanfare"
    for s0, L, name in segments(bar):
        pc = CHORDS[name][0]
        R = pitch_in(pc, 34)
        if style == "theme":
            for k in range(L // 2):
                m = R if k % 2 == 0 else R + 12
                if k == L // 2 - 1:
                    m = R + 7
                out.append((s0 + 2 * k, 2, m))
        elif style == "verse":
            out += [(s0, 3, R), (s0 + 3, 3, R + 12)] + ([(s0 + 6, 2, R + 7)] if L >= 8 else [])
            if L == 16:
                out += [(s0 + 8, 3, R), (s0 + 11, 3, R + 12), (s0 + 14, 2, R + 7)]
        elif style == "boss":
            gallop = [0, 0, 12, 0, 0, 12, 0, 7]
            for k in range(L):
                out.append((s0 + k, 1, R + gallop[k % 8]))
        else:  # fanfare
            pat = [(0, 3, 0), (4, 3, 7), (8, 3, 12), (12, 3, 7)]
            for s, d, iv in pat:
                if s < L:
                    out.append((s0 + s, d, R + iv))
    return out


# ----------------------------------------------------------------------------------------------
# Arpejos (pulse 12,5%)
# ----------------------------------------------------------------------------------------------
ARP_LO = {"theme": 58, "verse": 53, "boss": 58, "build": 59, "fanfare": 60}
ARP_VOL = {"theme": 0.92, "verse": 0.42, "boss": 1.0, "build": 1.0, "fanfare": 0.85}


def arp_events():
    ev = []
    for bar in range(1, BARS + 1):
        sec = section(bar)
        for s0, L, name in segments(bar):
            pc, iv = CHORDS[name]
            if bar == 1:
                continue
            if bar == 2:
                if s0 != 0:
                    continue
                L = 8                                                # so metade da frente; resto e riser
            lo = ARP_LO.get(sec, 58)
            root = pitch_in(pc, lo)
            tones = [root + i for i in iv]
            seq = [0, 1, 2, 1] if len(iv) == 3 else [0, 1, 2, 3]
            vol = ARP_VOL.get(sec, 0.9) * energy(bar)
            if bar == 33:
                vol *= 0.8
            for k in range(L):
                m = tones[seq[k % len(seq)]]
                # em compassos de boss o arpejo sobe uma oitava no 3o tempo (mais urgencia)
                if sec == "boss" and (k // 4) % 2 == 1:
                    m += 12
                if sec == "fanfare" and bar in (28, 29) and (k // 8) % 2 == 1:
                    m += 12
                ev.append((bar, s0 + k, 1, m, vol))
    # riser: ultimas 8 semicolcheias do compasso 2 (arpejo de Dm subindo duas oitavas, crescendo)
    riser = [62, 65, 69, 74, 77, 81, 86, 89]
    for k, m in enumerate(riser):
        ev.append((2, 8 + k, 1, m, 0.38 + 0.62 * k / 7.0))
    return ev


# ----------------------------------------------------------------------------------------------
# Bateria
# ----------------------------------------------------------------------------------------------
def drum_pattern(bar: int):
    """Retorna dicts passo->velocidade para kick, snare, hat e lista de crashes."""
    sec = section(bar)
    kick, snare, hat, crash = {}, {}, {}, []
    e = energy(bar)
    if sec == "intro":
        if bar == 1:
            kick = {0: 0.7, 8: 0.7}
            hat = {0: 0.45, 4: 0.40, 8: 0.45, 12: 0.40}
        else:
            kick = {0: 0.8, 6: 0.6}
            hat = {0: 0.5, 4: 0.45}
    elif sec == "theme":
        kick = {0: 1.0, 8: 1.0, 10: 0.7}
        snare = {4: 0.95, 12: 0.95}
        hat = {s: (0.9 if s % 4 == 0 else 0.55) for s in range(0, 16, 2)}
        if bar == 3:
            crash = [0]
    elif sec == "verse":
        kick = {0: 0.85, 8: 0.85, 11: 0.55}
        snare = {4: 0.65, 12: 0.65}
        hat = {2: 0.45, 6: 0.45, 10: 0.45, 14: 0.45}
    elif sec == "boss":
        kick = {0: 1.0, 3: 0.8, 6: 0.8, 8: 1.0, 11: 0.8, 14: 0.8}
        snare = {4: 1.0, 12: 1.0, 10: 0.35}
        hat = {s: (0.95 if s % 4 == 0 else 0.7 if s % 2 == 0 else 0.45) for s in range(16)}
        if bar == 15:
            crash = [0]
    elif sec == "build":
        kick = {0: 1.0, 4: 0.85, 8: 1.0, 12: 0.85}
        snare = {4: 1.0, 12: 1.0}
        if bar >= 26:
            hat = {s: (0.9 if s % 4 == 0 else 0.6 if s % 2 == 0 else 0.4) for s in range(16)}
        else:
            hat = {s: (0.9 if s % 4 == 0 else 0.55) for s in range(0, 16, 2)}
        if bar == 25:
            crash = [0]
    else:  # fanfare
        if bar == 33:
            kick = {0: 0.8}
            hat = {8: 0.35}
        elif bar == 32:
            kick = {0: 1.0, 8: 0.9}
            snare = {4: 0.8, 12: 0.8}
            hat = {0: 0.7, 4: 0.5, 8: 0.7, 12: 0.5}
        else:
            kick = {0: 1.0, 8: 1.0, 10: 0.6}
            snare = {4: 0.9, 12: 0.9}
            hat = {s: (0.85 if s % 4 == 0 else 0.5) for s in range(0, 16, 2)}
            if bar == 28:
                crash = [0]
    if bar in FILL_BARS:
        # viradas de caixa em semicolcheia nos 2 ultimos tempos (passos 8..15), crescendo
        kick = {s: v for s, v in kick.items() if s < 8}
        snare = {s: v for s, v in snare.items() if s < 8}
        hat = {s: v for s, v in hat.items() if s < 8}
        kick[8] = 0.9
        for k in range(8):
            snare[8 + k] = 0.42 + 0.58 * k / 7.0
    scale = e * (0.82 if sec == "verse" else 1.0)
    kick = {s: v * scale for s, v in kick.items()}
    snare = {s: v * scale for s, v in snare.items()}
    hat = {s: v * scale for s, v in hat.items()}
    return kick, snare, hat, crash


# ----------------------------------------------------------------------------------------------
# Montagem da faixa
# ----------------------------------------------------------------------------------------------
def pan_gains(p: float):
    ang = (p + 1.0) * np.pi / 4.0
    return float(np.cos(ang)), float(np.sin(ang))


def build_mix() -> np.ndarray:
    p1, p2, tri = TonalChannel(), TonalChannel(), TonalChannel()
    drums = Drums()

    # canal 1 - lead pulse 25%
    for bar, s, d, m, vol, stac in lead_events():
        t0 = gtime(bar, s)
        dur = d * STEP * (0.58 if stac else 0.93)
        longnote = (d * STEP > 0.35) and not stac
        if bar == 33:
            dur = d * STEP
        p1.tone(t0, dur, mtof(m), vol * G_LEAD, wave="pulse", duty=0.25, vib=longnote,
                tau=0.07 if stac else 0.16, sustain=0.62 if stac else 0.78)

    # canal 2 - arpejos pulse 12,5%
    for bar, s, d, m, vol in arp_events():
        p2.tone(gtime(bar, s), d * STEP * 0.82, mtof(m), vol * G_ARP, wave="pulse", duty=0.125,
                tau=0.05, sustain=0.55)

    # canal 3 - baixo triangular de 4 bits
    for bar in range(1, BARS + 1):
        for s, d, m in bass_notes(bar):
            tri.tone(gtime(bar, s), d * STEP * 0.86 if bar != 33 else d * STEP, mtof(m), G_TRI,
                     wave="tri", bits=4, release=0.004)

    # canal 4 - bateria
    for bar in range(1, BARS + 1):
        kick, snare, hat, crash = drum_pattern(bar)
        for s, v in kick.items():
            drums.kick(gtime(bar, s), v)
        for s, v in snare.items():
            drums.snare(gtime(bar, s), v, offset=(bar * 131 + s * 977) % 32767)
        for s, v in hat.items():
            drums.hat(gtime(bar, s), v, offset=(bar * 389 + s * 211) % 32767)
        for s in crash:
            drums.crash(gtime(bar, s), 1.0, offset=(bar * 53) % 32767)

    chans = [(p1.render(), PAN_LEAD), (p2.render(), PAN_ARP), (tri.render(), PAN_TRI),
             (drums.main.astype(np.float64), PAN_DRUMS), (drums.hats.astype(np.float64), PAN_HAT)]
    mix = np.zeros((N_SAMPLES, 2))
    for x, p in chans:
        gl, gr = pan_gains(p)
        mix[:, 0] += x * gl
        mix[:, 1] += x * gr

    # fade de saida 59,2 -> 60,0 s (cosseno), pronto para o loop
    t = np.arange(N_SAMPLES) / SR
    fade = np.where(t < FADE_START, 1.0, 0.5 * (1.0 + np.cos(np.pi * np.clip((t - FADE_START) / (TOTAL_SEC - FADE_START), 0, 1))))
    mix *= fade[:, None]
    return mix


# ----------------------------------------------------------------------------------------------
# Masterizacao: soft-clip tanh + loudnorm de 2 passadas (linear) com corte/padding exato
# ----------------------------------------------------------------------------------------------
def _run(cmd: list[str]) -> str:
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        raise RuntimeError(f"comando falhou ({r.returncode}): {' '.join(cmd)}\n{r.stderr[-2000:]}")
    return r.stderr


def _json_block(text: str) -> dict:
    m = re.findall(r"\{[^{}]*\}", text, flags=re.S)
    return json.loads(m[-1])


def true_peak_db(x: np.ndarray) -> float:
    up = signal.resample_poly(x, 4, 1, axis=0)
    return 20.0 * np.log10(np.max(np.abs(up)) + 1e-12)


def master(mix: np.ndarray) -> np.ndarray:
    CACHE.mkdir(parents=True, exist_ok=True)
    x = mix / (np.max(np.abs(mix)) + 1e-12)
    drive = 1.5
    x = np.tanh(drive * x) / np.tanh(drive) * 0.95                 # soft-clip leve
    pre = CACHE / "music_premaster.wav"
    wavfile.write(str(pre), SR, x.astype(np.float32))

    measure = _run(["ffmpeg", "-hide_banner", "-nostats", "-y", "-i", str(pre), "-af",
                    f"loudnorm=I={LUFS_TARGET}:TP={TP_TARGET}:LRA=8:print_format=json", "-f", "null", "-"])
    m = _json_block(measure)
    print("loudnorm pass 1:", {k: m[k] for k in ("input_i", "input_tp", "input_lra", "input_thresh")})
    out32 = CACHE / "music_loudnorm.wav"
    filt = (f"loudnorm=I={LUFS_TARGET}:TP={TP_TARGET}:LRA=8:measured_I={m['input_i']}:measured_TP={m['input_tp']}"
            f":measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}"
            ":linear=true:print_format=json")
    res = _run(["ffmpeg", "-hide_banner", "-nostats", "-y", "-i", str(pre), "-af", filt,
                "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le", str(out32)])
    r = _json_block(res)
    mode = r.get("normalization_type")
    print("loudnorm pass 2:", {k: r[k] for k in ("output_i", "output_tp", "normalization_type")})
    sr_, y = wavfile.read(str(out32))
    assert sr_ == SR
    y = y.astype(np.float64)
    if mode != "linear":
        # fallback: ganho calculado (sem limiter dinamico do loudnorm)
        gain_db = LUFS_TARGET - float(m["input_i"])
        y = x * 10.0 ** (gain_db / 20.0)
        print(f"loudnorm caiu em modo {mode}: ganho calculado {gain_db:+.2f} dB")
    # corte/padding exatos (loudnorm pode mudar o comprimento em poucas amostras)
    if y.shape[0] > N_SAMPLES:
        y = y[:N_SAMPLES]
    elif y.shape[0] < N_SAMPLES:
        y = np.vstack([y, np.zeros((N_SAMPLES - y.shape[0], 2))])
    # protecao final: true-peak <= -1.5 dBTP e pico de amostra <= -1.2 dBFS
    tp = true_peak_db(y)
    if tp > TP_TARGET:
        y *= 10.0 ** ((TP_TARGET - tp) / 20.0)
        print(f"true-peak {tp:.2f} dB reduzido para {TP_TARGET} dB")
    return y


def main() -> int:
    OUT_WAV.parent.mkdir(parents=True, exist_ok=True)
    print("compondo e sintetizando 33 compassos (132 BPM)...")
    mix = build_mix()
    y = master(mix)
    pcm = np.round(np.clip(y, -1.0, 1.0) * 32767.0).astype(np.int16)
    wavfile.write(str(OUT_WAV), SR, pcm)
    peak = 20 * np.log10(np.max(np.abs(y)) + 1e-12)
    print(f"escrito {OUT_WAV}  amostras={pcm.shape[0]} canais={pcm.shape[1]}  pico={peak:.2f} dBFS")
    assert pcm.shape == (N_SAMPLES, 2)
    return 0


if __name__ == "__main__":
    sys.exit(main())
