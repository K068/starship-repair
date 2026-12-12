import type { SfxType } from '@starship/shared';
import { withShare } from './scan.ts';

/* ───────── 上下文与总线 ───────── */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let bgmBus: GainNode | null = null;
let sfxBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

export const BGM_VOLUME = 0.115;
export const SFX_VOLUME = 0.29;

const mixKey = 'starship_audio_mix';
export const defaultMix = { music: 100, effects: 100 } as const;
type Mix = Record<keyof typeof defaultMix, number>;

function level(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 100;
}

function readMix(): Mix {
  try {
    const saved = JSON.parse(localStorage.getItem(mixKey) ?? '{}');
    return { music: level(saved.music), effects: level(saved.effects) };
  } catch {
    return { ...defaultMix };
  }
}

let mix = readMix();

function musicLevel() {
  const scale = emergency ? 0.56 : scene.startsWith('act') || scene === 'warp' ? 0.78 : 1;
  return BGM_VOLUME * scale * (mix.music / 100);
}

export function applyMix(value: Mix) {
  mix = { music: level(value.music), effects: level(value.effects) };
  if (ctx && sfxBus && bgmBus) {
    sfxBus.gain.setTargetAtTime(SFX_VOLUME * (mix.effects / 100), ctx.currentTime, 0.025);
    if (!mix.music) stopBgm();
    else if (timer === undefined) startBgm();
    else bgmBus.gain.setTargetAtTime(musicLevel(), ctx.currentTime, 0.025);
  }
  try {
    localStorage.setItem(mixKey, JSON.stringify(mix));
  } catch {
    // Storage may be disabled. Keep the mix for this tab.
  }
}

export const getMix = () => ({ ...mix });

function ensure(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();
    if (mix.effects) void loadDeck(ctx);

    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);

    // 背景音乐：不压缩。它本来就平稳，压了只会被音效的瞬态挤掉。
    bgmBus = ctx.createGain();
    bgmBus.gain.value = musicLevel();
    bgmBus.connect(master);

    // 音效：自己挂压缩器当限幅器用。阈值放高、ratio 拉满，
    // 平时不介入，只在多个重音叠在一起快要削波时把峰值按下去。
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6;
    comp.knee.value = 3;
    comp.ratio.value = 12;
    comp.attack.value = 0.001;
    comp.release.value = 0.08;
    sfxBus = ctx.createGain();
    sfxBus.gain.value = SFX_VOLUME * (mix.effects / 100);
    sfxBus.connect(comp);
    comp.connect(master);

    // 一秒白噪声，所有「咔」类瞬态共用
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

/* ───────── 基础发声单元 ───────── */

interface ToneOpts {
  /** 起始频率 */
  f: number;
  /** 结束频率（不给则恒定） */
  f2?: number;
  /** 时长（秒） */
  d: number;
  type?: OscillatorType;
  gain?: number;
  /** 起音时间（秒），0 表示瞬发 */
  attack?: number;
  /** 相对当前时刻的延迟（秒） */
  at?: number;
  /** 走哪条总线 */
  bus?: 'sfx' | 'bgm';
  /** 低通截止频率，越低越闷 */
  lp?: number;
  /** 颤音深度（Hz） */
  vib?: number;
}

function tone(o: ToneOpts): void {
  const c = ensure();
  if (!c || !master) return;
  const t0 = c.currentTime + (o.at ?? 0);
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.f, t0);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2), t0 + o.d);

  const peak = o.gain ?? 0.2;
  const atk = o.attack ?? 0;
  g.gain.setValueAtTime(atk > 0 ? 0.0001 : peak, t0);
  if (atk > 0) g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);

  let node: AudioNode = osc;
  if (o.lp) {
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = o.lp;
    node.connect(f);
    node = f;
  }
  node.connect(g);
  g.connect(o.bus === 'bgm' ? bgmBus! : sfxBus!);

  if (o.vib) {
    const lfo = c.createOscillator();
    const lg = c.createGain();
    lfo.frequency.value = 5.2;
    lg.gain.value = o.vib;
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.start(t0);
    lfo.stop(t0 + o.d + 0.05);
  }

  osc.start(t0);
  osc.stop(t0 + o.d + 0.05);
}

interface NoiseOpts {
  d: number;
  gain?: number;
  /** 滤波类型与截止频率 */
  filter?: BiquadFilterType;
  freq?: number;
  q?: number;
  at?: number;
  bus?: 'sfx' | 'bgm';
}

function noise(o: NoiseOpts): void {
  const c = ensure();
  if (!c || !noiseBuf) return;
  const t0 = c.currentTime + (o.at ?? 0);
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const g = c.createGain();
  g.gain.setValueAtTime(o.gain ?? 0.2, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);

  let node: AudioNode = src;
  if (o.filter) {
    const f = c.createBiquadFilter();
    f.type = o.filter;
    f.frequency.value = o.freq ?? 2000;
    f.Q.value = o.q ?? 1;
    node.connect(f);
    node = f;
  }
  node.connect(g);
  g.connect(o.bus === 'bgm' ? bgmBus! : sfxBus!);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + o.d + 0.02);
}
export type LocalSfx =
  | 'report'
  | 'correct'
  | 'pump'
  | 'code'
  | 'purge'
  | 'switchOn'
  | 'switchOff'
  | 'ratchet'
  | 'keyDown'
  | 'ui' // 普通按钮
  | 'uiBack' // 取消 / 关闭
  | 'ready' // 准备就绪
  | 'ignite' // 点火起飞
  | 'lever' // 扳阀门：最重的一下
  | 'slider' // 滑杆刻度
  | 'sliderCommit' // 滑杆松手
  | 'cable' // 拔插线缆
  | 'power' // 耗电开关
  | 'emgDown' // 按下泄压钮
  | 'emgUp' // 松开泄压钮
  | 'flip'; // 翻手册页

// Dock 07 — one score and one set of acoustic materials for all three stations.
const hz = (n: number) => 440 * 2 ** ((n - 69) / 12);

// Oculus Audio Pack 01 (CC BY 4.0) and Kenney (CC0), 24 kHz source frames.
// See public/sfx/quiet/CREDITS.txt.
const cues = {
  tap: [0, 3695],
  back: [3935, 5425],
  pad: [9600, 4143],
  down: [13983, 1927],
  up: [16150, 4690],
  on: [21080, 5409],
  off: [26729, 5024],
  start: [31993, 9345],
  stop: [41578, 12078],
  clear: [53896, 6956],
  error: [61092, 8043],
  loss: [69375, 11387],
  warn: [81002, 3344],
  slide: [84586, 2951],
  page: [87777, 3166],
  switch: [91183, 3182],
  release: [94605, 1054],
  radio: [95899, 9966],
  pump: [106105, 2987],
} as const;
type Cue = keyof typeof cues;
const localCues: Record<LocalSfx, Cue> = {
  ui: 'tap',
  uiBack: 'back',
  ready: 'on',
  ignite: 'start',
  keyDown: 'pad',
  switchOn: 'switch',
  switchOff: 'release',
  ratchet: 'down',
  lever: 'up',
  pump: 'pump',
  emgDown: 'down',
  emgUp: 'tap',
  flip: 'page',
  report: 'radio',
  correct: 'up',
  code: 'tap',
  purge: 'slide',
  power: 'off',
  slider: 'down',
  sliderCommit: 'up',
  cable: 'back',
};
const deckUrl = new URL('./deck.wav', import.meta.url).href;
let deck: Promise<AudioBuffer | null> | undefined;
function loadDeck(c: AudioContext) {
  return (deck ??= fetch(withShare(deckUrl))
    .then((r) => {
      if (!r.ok) throw new Error('Audio unavailable');
      return r.arrayBuffer();
    })
    .then((bytes) => c.decodeAudioData(bytes))
    .catch(() => {
      deck = undefined;
      return null;
    }));
}
let lastCue: Cue | undefined;
let lastTime = -1;
function sample(name: Cue) {
  if (muted || !mix.effects) return;
  const c = ensure();
  if (!c || !sfxBus) return;
  const bus = sfxBus;
  const now = c.currentTime;
  if (lastCue === name && now - lastTime < 0.065) return;
  lastCue = name;
  lastTime = now;
  void loadDeck(c).then((buffer) => {
    if (!buffer || muted || !mix.effects || c.currentTime - now > 0.15) return;
    const node = c.createBufferSource();
    node.buffer = buffer;
    node.connect(bus);
    const [start, length] = cues[name];
    node.start(0, start / 24000, length / 24000);
  });
}
export function playLocal(type: LocalSfx) {
  sample(localCues[type]);
}
export function playServer(type: SfxType) {
  if (muted) return;
  if (type === 'error' || type === 'blackout' || type === 'explosion')
    navigator.vibrate?.([160, 60, 160]);
  switch (type) {
    case 'error':
      return sample('error');
    case 'blackout':
      return sample('stop');
    case 'explosion':
      return sample('loss');
    case 'victory':
      return sample('clear');
  }
}

type BgmMode = 'lobby' | 'play' | 'result';
type Scene = 'lobby' | 'act1' | 'act2' | 'act3' | 'act4' | 'warp' | 'win' | 'loss';
const bpm: Record<Scene, number> = {
  lobby: 88,
  act1: 100,
  act2: 112,
  act3: 120,
  act4: 132,
  warp: 144,
  win: 96,
  loss: 74,
};
// Bass + three upper voices. Major ninths at the dock, minor pedal in flight.
const dock = [
  [38, 54, 61, 64],
  [35, 54, 57, 62],
  [40, 55, 62, 66],
  [33, 55, 59, 61],
  [38, 54, 57, 64],
  [42, 52, 57, 61],
  [43, 54, 59, 62],
  [33, 55, 58, 61],
];
const flight = [
  [38, 53, 60, 64],
  [34, 53, 57, 62],
  [41, 52, 57, 60],
  [36, 52, 58, 62],
  [38, 53, 57, 64],
  [43, 53, 58, 62],
  [34, 53, 57, 60],
  [33, 52, 55, 61],
];
const hook = [
  [69, 73, 76, 78],
  [76, 73, 69, 66],
  [67, 71, 74, 78],
  [76, 71, 69, 64],
  [66, 69, 73, 81],
  [78, 76, 73, 69],
  [71, 74, 78, 76],
  [73, 70, 69, 64],
];
let scene: Scene = 'lobby';
let danger = false;
let emergency = false;
let muted = false;
let timer: number | undefined;
let next = 0;
let step = 0;
let wantBgm = true;

function score(index: number, offset: number) {
  const bar = (index >> 4) % 8;
  const s = index % 16;
  const relaxed = scene === 'lobby' || scene === 'win';
  const loss = scene === 'loss';
  const warp = scene === 'warp';
  const beat = 60 / bpm[scene];
  const at = offset + (relaxed && s % 4 === 2 ? beat * 0.085 : 0);
  const chord = relaxed ? dock[bar] : flight[warp ? 7 : bar];
  const root = warp ? 33 : chord[0];
  const bus = 'bgm';
  // Rounded tine piano with a short, slightly inharmonic strike.
  function tine(note: number, gain: number, duration: number, delay = 0) {
    const f = hz(note);
    tone({ bus, f, at: at + delay, d: duration, gain, attack: 0.009 });
    tone({ bus, f: f * 3.01, at: at + delay, d: 0.19, gain: gain * 0.24, attack: 0.003 });
  }
  if (s === 0 || (!warp && s === 10)) {
    chord.slice(1).forEach((n, i) => tine(n, 0.23, beat * (s === 0 ? 4 : 2), i * 0.014));
  }
  if (loss) {
    if (s === 0) tine(root, 0.46, 3);
    if (s === 6) tine(chord[2] + 12, 0.18, 1.6);
    return;
  }
  const bass = relaxed
    ? [0, 6, 10, 14]
    : scene === 'act1'
      ? [0, 6, 8, 14]
      : scene === 'act2'
        ? [0, 3, 6, 10, 12, 15]
        : [0, 2, 6, 8, 10, 12, 14];
  if (bass.includes(s)) {
    const f = hz(root + (s === 6 ? 7 : s === 10 ? 12 : s === 14 ? -2 : 0));
    tone({
      bus,
      at,
      f: f * 1.025,
      f2: f,
      d: beat * 1.22,
      type: 'triangle',
      gain: 0.59,
      lp: 510,
      attack: 0.006,
    });
    tone({ bus, at, f: f * 2, d: 0.17, gain: 0.13 });
  }
  const hits = relaxed
    ? [0, 8]
    : scene === 'act2'
      ? [0, 6, 10]
      : scene === 'act1'
        ? [0, 8, 11]
        : [0, 4, 8, 12];
  if (hits.includes(s)) tone({ bus, at, f: 142, f2: 42, d: 0.24, gain: relaxed ? 0.27 : 0.51 });
  if (s === 4 || s === 12) {
    noise({
      bus,
      at,
      filter: 'bandpass',
      freq: 1500,
      q: 0.7,
      d: relaxed ? 0.11 : 0.21,
      gain: relaxed ? 0.05 : 0.095,
    });
    tone({ bus, at, f: 195, f2: 140, d: 0.135, gain: 0.15 });
  }
  if (s % 4 === 2 || (scene === 'act4' && s % 2 === 1)) {
    noise({ bus, at, filter: 'highpass', freq: 5800, d: s === 14 ? 0.13 : 0.052, gain: 0.018 });
  }
  if (relaxed) {
    const pos = (bar % 2 ? [2, 6, 8, 14] : [0, 3, 6, 12]).indexOf(s);
    if (pos >= 0 && (bar % 2 === 0 || pos < 3)) {
      const n = hook[bar][pos];
      tine(n, 0.29, 0.86);
      tine(n, 0.07, 0.56, beat * 0.75);
    }
    return;
  }
  // Distress keeps the same harmonic clock. Replace the melody with a heartbeat.
  if (danger && (s === 0 || s === 3 || s === 8 || s === 11)) {
    tone({ bus, at, f: 164, f2: 75, d: 0.31, gain: s % 8 === 0 ? 0.63 : 0.38, type: 'triangle' });
    if (s === 0 && bar % 2 === 0) tine(69, 0.18, 0.65);
  }
  const pattern = warp
    ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
    : scene === 'act4'
      ? [0, 2, 4, 6, 8, 10, 12, 14]
      : scene === 'act3'
        ? [0, 3, 6, 7, 10, 13]
        : scene === 'act2'
          ? [2, 5, 8, 10, 14]
          : [2, 6, 12];
  const i = pattern.indexOf(s);
  if (i >= 0 && (!danger || warp || i % 3 === 0)) {
    const n = chord[[1, 3, 2, 1, 2, 3][i % 6]] + (warp && i % 8 > 3 ? 24 : 12);
    const gain = emergency ? 0.085 : danger ? 0.105 : 0.21;
    if (scene === 'act3')
      tone({ bus, at, f: hz(n), type: 'triangle', gain, d: 0.32, lp: 1250, attack: 0.012 });
    else tine(n, gain, warp ? 0.19 : 0.45);
  }
}

function pump() {
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  if (next < now - 0.1) next = now; // do not replay missed notes on tab resume
  while (next < now + 0.12) {
    score(step++, Math.max(0, next - now));
    next += 15 / bpm[scene];
  }
}

export function setBgmMode(mode: BgmMode, act = 1, hull = 100, directive?: string, victory = false) {
  const target: Scene =
    mode === 'lobby'
      ? 'lobby'
      : mode === 'result'
        ? victory
          ? 'win'
          : 'loss'
        : directive === 'IGNITION'
          ? 'warp'
          : act === 4
            ? 'act4'
            : act === 3
              ? 'act3'
              : act === 2
                ? 'act2'
                : 'act1';
  const critical = mode === 'play' && hull <= (danger ? 35 : 30);
  const active = mode === 'play' && !!directive;
  if (!muted && active && !emergency) {
    sample('warn');
  }
  if (target !== scene) {
    if (target === 'lobby' || target === 'act1' || target === 'warp' || mode === 'result') step = 0;
    scene = target;
  }
  danger = critical;
  emergency = active;
  if (timer !== undefined && ctx && bgmBus)
    bgmBus.gain.setTargetAtTime(
      musicLevel(),
      ctx.currentTime,
      0.12,
    );
}
export function startBgm(mode?: BgmMode) {
  if (mode) setBgmMode(mode);
  // A muted tab should not wake up 25 times a second to schedule silent oscillators.
  if (timer !== undefined || document.hidden || !wantBgm || muted || !mix.music) return;
  if (!ensure() || !ctx || !bgmBus) return;
  next = ctx.currentTime + 0.03;
  bgmBus.gain.setTargetAtTime(
    musicLevel(),
    ctx.currentTime,
    0.04,
  );
  timer = window.setInterval(pump, 40);
  pump();
}
export function stopBgm() {
  window.clearInterval(timer);
  timer = undefined;
  if (ctx && bgmBus) bgmBus.gain.setTargetAtTime(0, ctx.currentTime, 0.025);
}
export function isBgmOn() {
  return timer !== undefined;
}
export function setMuted(value: boolean): void {
  muted = value;
  if (muted) stopBgm();
  else startBgm();
  const c = ensure();
  if (!c || !master) return;
  master.gain.setTargetAtTime(muted ? 0 : 1, c.currentTime, 0.03);
}

export function isMuted(): boolean {
  return muted;
}

/** 调试 / 自动化测量用：暴露内部总线，方便量各路电平 */
export function debugBuses(): { master: GainNode; bgm: GainNode; sfx: GainNode } | null {
  if (!master || !bgmBus || !sfxBus) return null;
  return { master, bgm: bgmBus, sfx: sfxBus };
}

/** 调试用：把模块挂到 window，自动化脚本才能在打包后拿到它 */
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__audioDebug = {
    playLocal,
    playServer,
    startBgm,
    stopBgm,
    setBgmMode,
    debugBuses,
    state: () => ({ scene, danger, emergency, muted, scheduling: isBgmOn() }),
  };
}

export function setWantBgm(value: boolean) {
  wantBgm = value;
  if (!value) stopBgm();
}
export function getWantBgm() {
  return wantBgm;
}

let installed = false;
export function installUiSound() {
  if (installed) return;
  installed = true;
  const unlock = () => {
    ensure();
    if (wantBgm) startBgm();
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopBgm();
    else if (wantBgm) startBgm();
  });
}
