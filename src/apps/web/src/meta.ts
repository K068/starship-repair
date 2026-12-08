import type { DoodleKey, PlayerRole, SymKey } from '@starship/shared';

export const ROLE_META: Record<
  PlayerRole,
  { code: string; title: string; short: string; desc: string }
> = {
  radar: {
    code: 'A',
    title: 'A · 监控雷达员',
    short: '雷达员 A',
    desc: '看得见故障符号，摸不着任何开关。只负责把符号喊出来。',
  },
  operator: {
    code: 'B',
    title: 'B · 疯狂操作手',
    short: '操作手 B',
    desc: '摸得着 6 个控件，看不懂任何符号。全靠队友口头指挥。',
  },
  manual: {
    code: 'C',
    title: 'C · 残缺手册员',
    short: '手册员 C',
    desc: '手册在你手上，但你不知道现场出了什么故障。',
  },
};

export const SYM_NAME: Record<SymKey, string> = {
  tri: '三角',
  dia: '菱形',
  dot: '圆点',
  sq: '方块',
  vent: '泄压',
};

/** 五个荧光黄符号（demo 原版 SVG，A 端警报牌和 C 端手册共用） */
export const SYM_SVG: Record<SymKey, string> = {
  tri: '<svg viewBox="0 0 100 90"><path d="M50 10 L92 80 L8 80Z" fill="none" stroke="#f2ff3a" stroke-width="9" stroke-linejoin="round"/></svg>',
  dia: '<svg viewBox="0 0 100 90"><path d="M50 8 L90 45 L50 82 L10 45Z" fill="none" stroke="#f2ff3a" stroke-width="9" stroke-linejoin="round"/></svg>',
  dot: '<svg viewBox="0 0 100 90"><circle cx="50" cy="45" r="32" fill="#f2ff3a"/></svg>',
  sq: '<svg viewBox="0 0 100 90"><rect x="16" y="13" width="68" height="64" rx="5" fill="none" stroke="#f2ff3a" stroke-width="9" stroke-linejoin="round"/></svg>',
  vent: '<svg viewBox="0 0 100 90"><path d="M50 6 L58 34 L86 26 L66 48 L90 66 L58 62 L52 86 L42 60 L12 66 L36 46 L16 26 L44 34Z" fill="#ff5a4f" stroke="#f2ff3a" stroke-width="5" stroke-linejoin="round"/></svg>',
};

/** 手册上的手绘线稿（demo 原版） */
export const DOODLE_SVG: Record<DoodleKey, string> = {
  valve:
    '<svg viewBox="0 0 110 86"><g fill="none" stroke="#2a2018" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="55" cy="20" rx="27" ry="10"/><path d="M55 11v18M33 20h44"/><path d="M47 29v8h16v-8"/><path d="M30 37h50v16H30z"/><path d="M8 41h22M80 41h22"/><path d="M36 53v12h14V53M60 53v12h14V53"/></g></svg>',
  slider:
    '<svg viewBox="0 0 110 86"><g fill="none" stroke="#2a2018" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="30" width="94" height="26" rx="8"/><path d="M18 43h74"/><rect x="62" y="22" width="22" height="42" rx="5" fill="#e0352b"/><path d="M46 16l10 10M38 20l8 8"/></g></svg>',
  lever:
    '<svg viewBox="0 0 110 86"><g fill="none" stroke="#2a2018" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M26 54h58v18H26z"/><path d="M18 72h74"/><path d="M55 54L68 20"/><circle cx="70" cy="14" r="10" fill="#2a2018"/><circle cx="38" cy="63" r="3.4" fill="#3ec24a"/><circle cx="52" cy="63" r="3.4" fill="#f2c81e"/><circle cx="66" cy="63" r="3.4" fill="#e0352b"/><path d="M76 34l10-8M80 46l12-2"/></g></svg>',
  cable:
    '<svg viewBox="0 0 110 86"><g fill="none" stroke="#2a2018" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="30" width="20" height="24" rx="4"/><rect x="86" y="30" width="20" height="24" rx="4"/><path d="M24 42C44 62 66 62 86 42" stroke="#e0352b" stroke-width="7"/><path d="M62 16l12 10M74 12l8 12"/></g></svg>',
  gauge:
    '<svg viewBox="0 0 110 86"><g fill="none" stroke="#2a2018" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 66A41 41 0 0 1 96 66"/><path d="M18 64A37 37 0 0 1 40 32" stroke="#3ec24a" stroke-width="7"/><path d="M40 32A37 37 0 0 1 70 32" stroke="#f2c81e" stroke-width="7"/><path d="M70 32A37 37 0 0 1 92 64" stroke="#e0352b" stroke-width="7"/><circle cx="55" cy="66" r="6" fill="#2a2018"/><path d="M55 66L76 38"/></g></svg>',
};

/** 步骤剩余秒数（按服务端时钟算，不信本机时钟） */
export function remainSec(deadlineAt: number, serverNow: number): number {
  if (!deadlineAt) return 0;
  return Math.max(0, (deadlineAt - serverNow) / 1000);
}

/** 距离某时刻的毫秒差，负数表示已过 */
export function remainMs(until: number, serverNow: number): number {
  if (!until) return 0;
  return until - serverNow;
}
