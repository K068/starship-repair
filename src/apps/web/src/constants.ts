import type {
  ActionType,
  ControlColor,
  ControlIcon,
  ControlType,
  GameAct,
  ManualCategory,
  PlayerRole,
  SfxType,
} from '@starship/shared';

export const ROLE_META: Record<
  PlayerRole,
  { title: string; short: string; desc: string; badgeClass: string }
> = {
  radar: {
    title: 'A · 监控雷达员',
    short: '雷达员 A',
    desc: '只看实时故障警报、血量与防篡改密报，无法触碰任何开关。',
    badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  },
  operator: {
    title: 'B · 疯狂操作手',
    short: '操作手 B',
    desc: '面前有 8 个无字纯图形控件，完全靠队友口头指挥操作。',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  manual: {
    title: 'C · 残缺手册员',
    short: '手册员 C',
    desc: '掌握本局 6 条动态图鉴规则，小心停电黑屏与第 3 幕假手册陷阱！',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
};

export const COLOR_META: Record<
  ControlColor,
  { label: string; cardClass: string; badgeClass: string }
> = {
  red: {
    label: '红色',
    cardClass: 'border-rose-500/60 bg-rose-950/50 hover:border-rose-400',
    badgeClass: 'bg-rose-500 text-white',
  },
  yellow: {
    label: '黄色',
    cardClass: 'border-amber-400/60 bg-amber-950/50 hover:border-amber-300',
    badgeClass: 'bg-amber-400 text-slate-950',
  },
  blue: {
    label: '蓝色',
    cardClass: 'border-sky-500/60 bg-sky-950/50 hover:border-sky-400',
    badgeClass: 'bg-sky-500 text-white',
  },
  green: {
    label: '绿色',
    cardClass: 'border-emerald-500/60 bg-emerald-950/50 hover:border-emerald-400',
    badgeClass: 'bg-emerald-500 text-slate-950',
  },
};

export const ICON_META: Record<ControlIcon, { emoji: string; label: string }> = {
  bolt: { emoji: '⚡', label: '闪电' },
  flame: { emoji: '🔥', label: '火焰' },
  skull: { emoji: '💀', label: '骷髅' },
  wave: { emoji: '🌊', label: '波浪' },
  gear: { emoji: '⚙️', label: '齿轮' },
  biohazard: { emoji: '☣️', label: '生化' },
  star: { emoji: '⭐', label: '星标' },
  triangle: { emoji: '🔺', label: '三角' },
};

export const CONTROL_TYPE_LABELS: Record<ControlType, string> = {
  button: '按钮',
  toggle: '拨动开关',
  valve: '旋转阀',
};

export const ACTION_LABELS: Record<ActionType, string> = {
  tap: '点按',
  double_tap: '连按2次',
  toggle_on: '向上拨开',
  rotate_cw: '顺时针拧',
};

export const ACT_NAMES: Record<GameAct, string> = {
  1: '第 1 幕 · 点火磨合',
  2: '第 2 幕 · 小行星带',
  3: '第 3 幕 · 信任危机',
  4: '第 4 幕 · 曲速跃迁',
};

export const CATEGORY_META: Record<ManualCategory, { label: string; emoji: string }> = {
  engine: { label: '引擎舱', emoji: '⚙️' },
  life_support: { label: '维生舱', emoji: '🫧' },
  circuit: { label: '电路舱', emoji: '⚡' },
};

let audioCtx: AudioContext | null = null;

function beep(freq: number, durationMs: number, type: OscillatorType, gainVal = 0.08): void {
  if (typeof window === 'undefined') return;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;

  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume();
  }

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(gainVal, audioCtx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationMs / 1000);
  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + durationMs / 1000);
}

export function playSfx(type: SfxType): void {
  try {
    if (type === 'error' || type === 'blackout' || type === 'explosion') {
      navigator.vibrate?.(type === 'explosion' ? [200, 80, 200] : [120, 40, 120]);
    }
    switch (type) {
      case 'click':
        beep(640, 60, 'sine', 0.06);
        break;
      case 'alarm':
        beep(880, 140, 'triangle', 0.08);
        break;
      case 'error':
        beep(180, 180, 'sawtooth', 0.09);
        break;
      case 'blackout':
        beep(110, 320, 'sawtooth', 0.1);
        break;
      case 'sync_ok':
        beep(523, 120, 'sine', 0.08);
        setTimeout(() => beep(784, 180, 'sine', 0.08), 110);
        break;
      case 'victory':
        beep(523, 120, 'triangle', 0.08);
        setTimeout(() => beep(659, 120, 'triangle', 0.08), 120);
        setTimeout(() => beep(1046, 260, 'triangle', 0.09), 240);
        break;
      case 'explosion':
        beep(90, 450, 'sawtooth', 0.12);
        break;
    }
  } catch {
    // ignore audio autoplay restrictions
  }
}
