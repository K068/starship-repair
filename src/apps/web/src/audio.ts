import type { SfxType } from '@starship/shared';

/* ───────── 上下文与总线 ───────── */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let bgmBus: GainNode | null = null;
let sfxBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

export const BGM_VOLUME = 0.16;
export const SFX_VOLUME = 0.38;

function ensure(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();

    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);

    // 背景音乐：不压缩。它本来就平稳，压了只会被音效的瞬态挤掉。
    bgmBus = ctx.createGain();
    bgmBus.gain.value = BGM_VOLUME;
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
    sfxBus.gain.value = SFX_VOLUME;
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

// Rounded pitch contours: squash, rebound, settle. Keep repeated gestures short.
function bounce(
  from: number,
  bend: number,
  end: number,
  duration: number,
  level: number,
  at = 0,
  hollow = false,
) {
  const c = ensure();
  if (!c || !sfxBus) return;
  const t = c.currentTime + at;
  const osc = c.createOscillator(),
    amp = c.createGain();
  osc.type = hollow ? 'triangle' : 'sine';
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(bend, t + duration * 0.18);
  osc.frequency.exponentialRampToValueAtTime(end, t + duration * 0.68);
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(level, t + Math.min(0.012, duration * 0.09));
  amp.gain.exponentialRampToValueAtTime(level * 0.45, t + duration * 0.34);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(amp).connect(sfxBus);
  osc.start(t);
  osc.stop(t + duration);
}

export function playLocal(type: LocalSfx) {
  if (muted) return;
  const pitch = 0.96 + Math.random() * 0.08;
  const pop = (f: number, d = 0.105, g = 0.22, at = 0) =>
    bounce(f * 0.58 * pitch, f * pitch, f * 0.87 * pitch, d, g, at);
  switch (type) {
    case 'ui':
      return pop(490);
    case 'uiBack':
      return bounce(430, 305, 225, 0.14, 0.19);
    case 'ready':
      pop(390);
      return pop(585, 0.21, 0.19, 0.083);
    case 'ignite':
      noise({ filter: 'bandpass', freq: 510, q: 0.72, d: 0.9, gain: 0.17 });
      return bounce(84, 142, 460, 0.85, 0.21, 0, true);
    case 'keyDown':
      pop(295, 0.083);
      return pop(595, 0.052, 0.065, 0.012);
    case 'switchOn':
      return bounce(210, 465, 515, 0.132, 0.22, 0, true);
    case 'switchOff':
      return bounce(455, 278, 218, 0.135, 0.21, 0, true);
    case 'slider':
    case 'ratchet':
      return pop(365, 0.056, 0.135);
    case 'lever':
      bounce(174, 292, 126, 0.24, 0.24);
      return pop(360, 0.11, 0.15, 0.123);
    case 'pump':
      bounce(244, 131, 176, 0.17, 0.25);
      return pop(415, 0.12, 0.13, 0.085);
    case 'emgDown':
      return bounce(310, 145, 110, 0.19, 0.25, 0, true);
    case 'emgUp':
      return bounce(135, 356, 299, 0.18, 0.21);
    case 'flip':
      noise({ filter: 'bandpass', freq: 1430, q: 0.88, d: 0.23, gain: 0.19 });
      return bounce(410, 705, 330, 0.142, 0.056, 0.018);
    case 'report':
      pop(445, 0.092, 0.18);
      return bounce(335, 530, 655, 0.156, 0.16, 0.08, true);
    case 'correct':
      return bounce(370, 560, 553, 0.22, 0.165, 0, true);
    case 'code':
      return pop(660, 0.113, 0.15);
    case 'purge':
      noise({ filter: 'bandpass', freq: 990, q: 0.95, d: 0.43, gain: 0.175 });
      return bounce(630, 287, 155, 0.28, 0.115);
    case 'power':
      return bounce(134, 235, 222, 0.31, 0.205, 0, true);
    case 'sliderCommit':
    case 'cable':
      return pop(269, 0.16);
  }
}

export function playServer(type: SfxType) {
  if (muted) return;
  if (type === 'error' || type === 'blackout' || type === 'explosion')
    navigator.vibrate?.([160, 60, 160]);
  switch (type) {
    case 'error':
      bounce(350, 275, 265, 0.14, 0.24, 0, true);
      return bounce(252, 186, 145, 0.23, 0.23, 0.105, true);
    case 'blackout':
      bounce(498, 415, 82, 0.73, 0.25, 0, true);
      return bounce(165, 106, 92, 0.2, 0.17, 0.47);
    case 'explosion':
      noise({ filter: 'lowpass', freq: 740, d: 0.72, gain: 0.35 });
      bounce(205, 94, 52, 0.59, 0.39, 0, true);
      // A few weightless bubbles after the puff.
      [370, 282, 195].forEach((f, i) =>
        bounce(f * 0.5, f, f * 0.89, 0.19, 0.16 - i * 0.028, 0.18 + i * 0.126),
      );
      return;
    case 'victory':
      [62, 69, 74].forEach((n, i) =>
        bounce(hz(n) * 0.84, hz(n), hz(n), 0.35 + i * 0.09, 0.18, [0, 0.104, 0.258][i], true),
      );
      return;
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
      gain: relaxed ? 0.1 : 0.24,
    });
    tone({ bus, at, f: 195, f2: 140, d: 0.135, gain: 0.15 });
  }
  if (s % 4 === 2 || (scene === 'act4' && s % 2 === 1)) {
    noise({ bus, at, filter: 'highpass', freq: 5800, d: s === 14 ? 0.13 : 0.052, gain: 0.065 });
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
    bounce(325, 440, 440, 0.16, 0.15, 0, true);
    bounce(420, 587, 587, 0.19, 0.15, 0.118, true);
  }
  if (target !== scene) {
    if (target === 'lobby' || target === 'act1' || target === 'warp' || mode === 'result') step = 0;
    scene = target;
  }
  danger = critical;
  emergency = active;
  if (timer !== undefined && ctx && bgmBus)
    bgmBus.gain.setTargetAtTime(
      BGM_VOLUME * (active ? 0.56 : mode === 'play' ? 0.78 : 1),
      ctx.currentTime,
      0.12,
    );
}
export function startBgm(mode?: BgmMode) {
  if (mode) setBgmMode(mode);
  if (document.hidden || !wantBgm || !ensure() || !ctx || !bgmBus || timer !== undefined) return;
  next = ctx.currentTime + 0.03;
  bgmBus.gain.setTargetAtTime(
    BGM_VOLUME * (emergency ? 0.56 : scene.startsWith('act') ? 0.78 : 1),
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
    state: () => ({ scene, danger, emergency, muted }),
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
