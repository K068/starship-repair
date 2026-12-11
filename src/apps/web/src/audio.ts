/**
 * 音频引擎：背景音乐 + 操作音效。操作手感音用 WebAudio 实时合成，对局警报音用现成音效文件（public/sfx）。
 *
 * 分两条总线：
 *   bgmBus —— 背景音乐，默认压得很低（0.12），不抢人声喊话
 *   sfxBus —— 操作音效，带压缩器，瞬态硬、低频有分量（力量感的来源）
 *
 * 浏览器禁止无手势自动播放，所以音乐在第一次点击 / 按键时才启动。
 */

import type { SfxType } from '@starship/shared';

/* ───────── 上下文与总线 ───────── */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let bgmBus: GainNode | null = null;
let sfxBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

export const BGM_VOLUME = 0.09;
export const SFX_VOLUME = 0.3;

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

/**
 * v4 的键是硬塑料，不是电影里的爆炸。
 * 默认声音只有一层干燥的「嗒」：高频噪声给出接触，短促三角波给出塑料感。
 */
function tick(power = 1, pitch = 1, at = 0): void {
  noise({ d: 0.012, gain: 0.18 * power, filter: 'highpass', freq: 3000 * pitch, at });
  tone({
    f: 1900 * pitch,
    f2: 1150 * pitch,
    d: 0.026,
    type: 'triangle',
    gain: 0.05 * power,
    at,
  });
}

/** 键面下面的短促琴身，只给一点重量，不抢人声。 */
function body(power = 1, pitch = 1, at = 0): void {
  tone({
    f: 185 * pitch,
    f2: 108 * pitch,
    d: 0.06,
    type: 'sine',
    gain: 0.12 * power,
    at,
    lp: 850,
  });
}

/** 开关：一声干脆的塑料「咔哒」，带一点壳体回响。 */
function clack(power = 1, pitch = 1): void {
  tick(power, pitch);
  noise({ d: 0.032, gain: 0.11 * power, filter: 'bandpass', freq: 1450 * pitch, q: 1.2 });
  body(0.85 * power, pitch);
  tick(0.32 * power, 1.22 * pitch, 0.038);
}

/** 只有应急泄压这种动作才允许出现的重击。 */
function impact(power = 1, pitch = 1): void {
  tick(power, pitch);
  body(1.5 * power, pitch);
  noise({ d: 0.09, gain: 0.12 * power, filter: 'lowpass', freq: 380 });
}

/* ───────── 操作音效 ───────── */

export type LocalSfx =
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

export function playLocal(type: LocalSfx): void {
  try {
    switch (type) {
      case 'ui':
        tick(0.65, 1.5);
        body(0.35, 1.5);
        break;
      case 'uiBack':
        tick(0.45, 0.95);
        body(0.3, 0.95);
        break;
      case 'ready':
        tick(0.4, 1.1);
        tone({ f: 523.25, d: 0.16, type: 'triangle', gain: 0.09, attack: 0.012 });
        tone({ f: 783.99, d: 0.22, type: 'triangle', gain: 0.09, attack: 0.012, at: 0.1 });
        break;
      case 'ignite':
        tick(1, 0.8);
        noise({ d: 0.55, gain: 0.1, filter: 'lowpass', freq: 360, at: 0.04 });
        tone({ f: 55, f2: 130, d: 0.6, type: 'triangle', gain: 0.12, lp: 600, at: 0.04 });
        tone({ f: 110, f2: 260, d: 0.5, type: 'sine', gain: 0.05, at: 0.06 });
        break;
      case 'lever':
        clack(1.05, 0.85);
        body(1.1, 0.8);
        break;
      case 'slider':
        // 拖动过程完全静音：手指每秒移动几十次，刻度音会连成一片噪音。
        // 反馈交给松手时的 sliderCommit。
        break;
      case 'sliderCommit':
        clack(0.7, 1.15);
        break;
      case 'cable':
        tick(1, 1.35);
        noise({ d: 0.08, gain: 0.1, filter: 'bandpass', freq: 2200, q: 1.8, at: 0.01 });
        tone({ f: 900, f2: 260, d: 0.07, type: 'triangle', gain: 0.06 });
        break;
      case 'power':
        clack(0.8, 0.7);
        tone({ f: 65, d: 0.2, type: 'sine', gain: 0.08, attack: 0.01 });
        break;
      case 'emgDown':
        impact(1.1, 0.62);
        break;
      case 'emgUp':
        tick(0.4, 1.15);
        body(0.5, 1.1);
        break;
      case 'flip':
        // 纸页：两段柔和的带通噪声，没有低频闷响。
        noise({ d: 0.13, gain: 0.16, filter: 'bandpass', freq: 2600, q: 0.5 });
        noise({ d: 0.06, gain: 0.11, filter: 'highpass', freq: 3600, at: 0.08 });
        tone({ f: 240, f2: 165, d: 0.06, type: 'sine', gain: 0.05 });
        break;
    }
  } catch {
    // 静默失败，不影响对局
  }
}

/* ───────── 服务端下发的音效 ───────── */

/**
 * Sounds the server broadcasts during a match. Only real consequences of the
 * ship being damaged are audible: a wrong operation, a blackout, an explosion
 * or a victory. Informational cues (`click`, `alarm`, `sync_ok`) stay silent on
 * purpose — reporting a fault, finishing a step or stabilizing the radar is
 * communicated by the crew over voice, not by a notification chime.
 */
export function playServer(type: string): void {
  try {
    switch (type) {
      case 'error':
      case 'blackout':
      case 'explosion':
        navigator.vibrate?.([160, 60, 160]);
        playFile(type as SfxType);
        break;
      case 'click':
      case 'alarm':
      case 'sync_ok':
        break;
      default:
        if (type in SFX_FILES) playFile(type as SfxType);
        break;
    }
  } catch {
    // 静默失败
  }
}

/* ───────── 现成音效文件 ───────── */

const SFX_FILES: Record<SfxType, string> = {
  click: '/sfx/click.ogg',
  alarm: '/sfx/alarm.ogg',
  error: '/sfx/error.ogg',
  blackout: '/sfx/blackout.ogg',
  sync_ok: '/sfx/sync_ok.ogg',
  victory: '/sfx/victory.ogg',
  explosion: '/sfx/explosion.ogg',
};

/** Loudness per sound: the source files are normalised to different levels. */
const SFX_GAIN: Record<SfxType, number> = {
  click: 0.5,
  alarm: 0.55,
  error: 0.6,
  blackout: 0.7,
  sync_ok: 0.6,
  victory: 0.7,
  explosion: 0.85,
};

const audioBuffers = new Map<SfxType, AudioBuffer>();

export function preloadSfx(): Promise<void> {
  const c = ensure();
  if (!c) return Promise.resolve();
  const load = async (type: SfxType) => {
    if (audioBuffers.has(type)) return;
    try {
      const response = await fetch(SFX_FILES[type]);
      if (!response.ok) return;
      // decodeAudioData detaches the buffer, so read it after checking the status.
      const decoded = await c.decodeAudioData(await response.arrayBuffer());
      audioBuffers.set(type, decoded);
    } catch {
      // A missing sound falls back to silence; the game is still playable.
    }
  };
  return Promise.all((Object.keys(SFX_FILES) as SfxType[]).map(load)).then(() => undefined);
}

function playFile(type: SfxType): void {
  const buffer = audioBuffers.get(type);
  const c = buffer ? ensure() : null;
  const bus = sfxBus ?? master;
  if (!c || !bus || !buffer) return;
  const source = c.createBufferSource();
  const gain = c.createGain();
  source.buffer = buffer;
  gain.gain.value = SFX_GAIN[type];
  source.connect(gain);
  gain.connect(bus);
  source.start();
}

/* ───────── 背景音乐 ─────────
   两条完全不同的曲子，不只是加减层：
   - 大厅：D 大调 D–Bm–G–A，慢速正弦/三角波铺底 + 稀疏高音钟，温暖、无脉冲；
   - 对局：D 小调 Dm–Bb–F–C，锯齿波铺底 + 心跳低音 + 铜管号角，紧张、有推力；
   - 结算：回到 D 大调，只留铺底和钟声。
   整体音量压在 BGM_VOLUME，不抢人声。 */

type BgmMode = 'lobby' | 'play' | 'result';

const BGM_BPM: Record<BgmMode, number> = {
  lobby: 72,
  play: 92,
  result: 76,
};

function beatOf(mode: BgmMode): number {
  return 60 / BGM_BPM[mode];
}

function barOf(mode: BgmMode): number {
  return beatOf(mode) * 4;
}

/** 大厅/结算：D 大调，每两小节一个和弦，频率组（Hz） */
const MAJOR_CHORDS: number[][] = [
  [146.83, 220.0, 293.66, 369.99], // D   : D3 A3 D4 F#4
  [123.47, 185.0, 246.94, 293.66], // Bm  : B2 F#3 B3 D4
  [98.0, 146.83, 196.0, 246.94], // G   : G2 D3 G3 B3
  [110.0, 164.81, 220.0, 277.18], // A   : A2 E3 A3 C#4
];

/** 对局：D 小调，每两小节一个和弦，频率组（Hz） */
const MINOR_CHORDS: number[][] = [
  [146.83, 220.0, 293.66, 349.23], // Dm  : D3 A3 D4 F4
  [116.54, 174.61, 233.08, 293.66], // Bb  : Bb2 F3 Bb3 D4
  [174.61, 261.63, 349.23, 440.0], // F   : F3 C4 F4 A4
  [130.81, 196.0, 261.63, 329.63], // C   : C3 G3 C4 E4
];

const PLAY_BEAT = beatOf('play');
const PLAY_BAR = barOf('play');

/** 号角动机（原创）：四句，每句两小节。单位是拍。 */
const FANFARE: { f: number; beats: number; at: number }[] = (() => {
  const n = (name: string): number => {
    const m = /^([A-G])(#?)(\d)$/.exec(name);
    if (!m) return 440;
    const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    const semis = base[m[1]] + (m[2] ? 1 : 0);
    return 440 * Math.pow(2, (semis - 9) / 12 + (Number(m[3]) - 4));
  };
  const seq: [string, number][][] = [
    // 句一（Dm）：上行五度开门
    [['A4', 1], ['D5', 1], ['F5', 2], ['E5', 1], ['D5', 1], ['A4', 2]],
    // 句二（Bb）：更高一层再走一遍
    [['Bb4', 1], ['D5', 1], ['F5', 2], ['G5', 1], ['F5', 1], ['D5', 2]],
    // 句三（F）：推到全曲最高点
    [['C5', 1], ['F5', 1], ['A5', 2], ['G5', 1], ['F5', 1], ['C5', 2]],
    // 句四（C）：收回到主音
    [['G4', 1], ['C5', 1], ['E5', 2], ['D5', 1], ['C5', 1], ['G4', 2]],
  ];
  const out: { f: number; beats: number; at: number }[] = [];
  seq.forEach((phrase, pIdx) => {
    let cursor = pIdx * 2 * PLAY_BAR;
    for (const [name, beats] of phrase) {
      out.push({ f: n(name), beats, at: cursor });
      cursor += beats * PLAY_BEAT;
    }
  });
  return out;
})();

let bgmMode: BgmMode = 'lobby';
let bgmOn = false;
let timer: number | null = null;
let loopStart = 0;
/** Absolute AudioContext time of the next bar downbeat. */
let nextBarAt = 0;

function scheduleBar(fromAbs: number, toAbs: number): void {
  const c = ctx;
  if (!c) return;
  const now = c.currentTime;
  const atOf = (abs: number) => Math.max(0, abs - now);
  const isPlay = bgmMode === 'play';
  const bar = barOf(bgmMode);
  const beat = beatOf(bgmMode);
  const chords = isPlay ? MINOR_CHORDS : MAJOR_CHORDS;

  for (let t = fromAbs; t < toAbs; t += bar) {
    const idx = Math.floor((t - loopStart) / (2 * bar)) % chords.length;
    const chord = chords[idx];

    if (isPlay) {
      // 对局：锯齿波长音像弦乐，低频更硬，叠一个心跳。
      for (const f of chord) {
        tone({
          f, d: bar * 1.15, type: 'sawtooth', gain: 0.052, attack: bar * 0.3, at: atOf(t), bus: 'bgm', lp: 950,
        });
      }
      tone({ f: chord[0] / 2, d: bar * 0.95, type: 'sine', gain: 0.15, attack: 0.04, at: atOf(t), bus: 'bgm' });
      for (let b = 0; b < 2; b++) {
        const hit = t + b * beat * 2;
        if (hit >= toAbs) break;
        tone({ f: 82, f2: 55, d: 0.22, type: 'sine', gain: 0.1, at: atOf(hit), bus: 'bgm' });
      }
      continue;
    }

    // 大厅 / 结算：D 大调，正弦铺底 + 三角波高八度泛音，慢起慢收，没有脉冲。
    for (const f of chord) {
      tone({
        f, d: bar * 1.35, type: 'sine', gain: 0.05, attack: bar * 0.36, at: atOf(t), bus: 'bgm', lp: 1600,
      });
      tone({
        f: f * 2, d: bar * 1.2, type: 'triangle', gain: 0.009, attack: bar * 0.4, at: atOf(t), bus: 'bgm', lp: 2400,
      });
    }
    tone({ f: chord[0] / 2, d: bar * 1.05, type: 'sine', gain: 0.065, attack: 0.08, at: atOf(t), bus: 'bgm' });

    // 每小节一声很轻的高音钟，给大厅一点呼吸感；不构成需要跟唱的旋律。
    const bellAt = t + beat * 2.5;
    if (bellAt < toAbs) {
      tone({
        f: chord[3] * 2,
        d: beat * 2.4,
        type: 'sine',
        gain: 0.014,
        attack: 0.04,
        at: atOf(bellAt),
        bus: 'bgm',
      });
    }
  }

  // 号角动机只属于对局。大厅和结算只留铺底与钟声，不然等人时旋律一直在转。
  if (!isPlay) return;
  for (const note of FANFARE) {
    const abs = loopStart + note.at;
    if (abs < fromAbs || abs >= toAbs) continue;
    const d = note.beats * PLAY_BEAT * 0.92;
    tone({
      f: note.f, d, type: 'triangle', gain: 0.05, attack: 0.08, at: atOf(abs), bus: 'bgm', lp: 1500, vib: 2.2,
    });
    tone({ f: note.f / 2, d, type: 'sine', gain: 0.03, attack: 0.1, at: atOf(abs), bus: 'bgm' });
  }
}

function pump(): void {
  const c = ctx;
  if (!c || !bgmOn) return;
  const horizon = c.currentTime + 0.6;
  const bar = barOf(bgmMode);
  if (nextBarAt < c.currentTime) {
    // 掉队了（页面被挂起过）：从现在重新起一轮
    loopStart = c.currentTime + 0.05;
    nextBarAt = loopStart;
  }
  while (nextBarAt < horizon) {
    scheduleBar(nextBarAt, nextBarAt + bar);
    nextBarAt += bar;
  }
}

export function startBgm(mode: BgmMode = 'lobby'): void {
  const c = ensure();
  if (!c) return;
  if (bgmOn) {
    setBgmMode(mode);
    return;
  }
  bgmMode = mode;
  bgmOn = true;
  loopStart = c.currentTime + 0.08;
  nextBarAt = loopStart;
  timer = window.setInterval(pump, 180);
  pump();
}

export function setBgmMode(mode: BgmMode): void {
  if (bgmMode === mode) return;
  bgmMode = mode;
  // 切曲时从新曲子的第一小节重新起拍，别把大厅的和弦尾巴带进对局。
  if (bgmOn && ctx) {
    loopStart = ctx.currentTime + 0.08;
    nextBarAt = loopStart;
  }
}

export function stopBgm(): void {
  bgmOn = false;
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

export function isBgmOn(): boolean {
  return bgmOn;
}

export function setMuted(muted: boolean): void {
  const c = ensure();
  if (!c || !master) return;
  master.gain.setTargetAtTime(muted ? 0 : 1, c.currentTime, 0.03);
}

export function isMuted(): boolean {
  return !!master && master.gain.value < 0.5;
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
  };
}

/* ───────── 全局按钮音 ─────────
   按钮点击本身**不再发声**。两个原因：
   1. 玩家碰任何按钮都「咚」一下，听起来就是没完没了的噪音；
   2. 每次点击都要在主线程同步创建 4~6 个 AudioNode，低端机上会直接卡住点击响应。
   真正需要声音的只有操作手的 6 个控件，由各控件自己调 playLocal。
   这里保留委托只为了借用户手势把背景音乐唤醒（浏览器禁止无手势自动播放）。 */

let hookInstalled = false;

export function installUiSound(): void {
  if (hookInstalled || typeof document === 'undefined') return;
  hookInstalled = true;
  document.addEventListener(
    'pointerdown',
    () => {
      if (!bgmOn && wantBgm) startBgm(bgmMode);
      void preloadSfx();
    },
    true,
  );
}

let wantBgm = true;
export function setWantBgm(v: boolean): void {
  wantBgm = v;
  if (!v) stopBgm();
}
export function getWantBgm(): boolean {
  return wantBgm;
}
