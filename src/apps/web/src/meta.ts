import type {
  ActionType,
  ControlColor,
  ControlIcon,
  ControlType,
  CueColor,
  CueIcon,
  PlayerRole,
} from '@starship/shared';

export const ROLE_META: Record<
  PlayerRole,
  { code: string; title: string; short: string; desc: string }
> = {
  radar: {
    code: 'A',
    title: 'A · 监控雷达员',
    short: '雷达员 A',
    desc: '看得见加密线索，摸不着任何开关。先报线索，再广播被篡改的手册条款。',
  },
  operator: {
    code: 'B',
    title: 'B · 疯狂操作手',
    short: '操作手 B',
    desc: '面前有 8 个无字控件：4 个按键、2 个开关、2 个旋钮，颜色每局重排。听不懂就不敢动手。',
  },
  manual: {
    code: 'C',
    title: 'C · 残缺手册员',
    short: '手册员 C',
    desc: '手册是唯一的密码本：把 A 的线索翻译成 B 的控件。你不知道现场出了什么故障。',
  },
};

/** Colour names as the crew says them out loud. */
export const COLOR_LABEL: Record<ControlColor, string> = {
  red: '红色',
  yellow: '黄色',
  blue: '蓝色',
  green: '绿色',
};

/** Icon names as the crew says them out loud. */
export const ICON_LABEL: Record<ControlIcon, string> = {
  bolt: '闪电',
  flame: '火焰',
  skull: '骷髅',
  biohazard: '生化',
  wave: '波纹',
  gear: '齿轮',
  star: '星标',
  triangle: '三角',
};

export const COLOR_HEX: Record<ControlColor, string> = {
  red: '#e0352b',
  yellow: '#f2c81e',
  blue: '#3b8bea',
  green: '#3ec24a',
};

/** What B physically does for each action. */
export const ACTION_HINT: Record<ActionType, string> = {
  tap: '点一下',
  double_tap: '连按两下',
  toggle_on: '拨到开',
  toggle_off: '拨到关',
  rotate_cw: '顺时针转',
  rotate_ccw: '逆时针转',
};

/** One action hint per control type — picture, never a word. */
export const TYPE_GLYPH: Record<ControlType, string> = {
  button: '● ●',
  toggle: '⇅',
  valve: '↺ ↻',
};

/** Icon outlines drawn in the control colour. Shared by the radar board and the handbook. */
export const ICON_SVG: Record<ControlIcon, string> = {
  bolt: '<path d="M32 6 L18 36 H30 L26 58 L44 26 H31 Z"/>',
  flame:
    '<path d="M32 6 C36 18 46 22 46 38 A14 14 0 0 1 18 38 C18 28 24 24 24 16 C27 21 30 22 32 6 Z"/>',
  skull:
    '<circle cx="32" cy="34" r="16"/><rect x="24" y="44" width="16" height="8" rx="2"/><circle cx="26" cy="31" r="4" fill="var(--icon-hole, #0c0c0e)"/><circle cx="38" cy="31" r="4" fill="var(--icon-hole, #0c0c0e)"/>',
  biohazard:
    '<ellipse cx="32" cy="15" rx="8.5" ry="12"/><ellipse cx="32" cy="15" rx="8.5" ry="12" transform="rotate(120 32 32)"/><ellipse cx="32" cy="15" rx="8.5" ry="12" transform="rotate(240 32 32)"/><circle cx="32" cy="32" r="5"/>',
  wave: '<path d="M8 32 C16 20 24 20 32 32 C40 44 48 44 56 32"/>',
  gear: '<circle cx="32" cy="32" r="9"/><path d="M32 8 V18 M32 46 V56 M8 32 H18 M46 32 H56 M15 15 L22 22 M42 42 L49 49 M49 15 L42 22 M22 42 L15 49"/>',
  star: '<path d="M32 8 L39 25 L57 26 L43 38 L48 55 L32 45 L16 55 L21 38 L7 26 L25 25 Z"/>',
  triangle: '<path d="M32 9 L56 53 H8 Z"/>',
};

/** Cipher words A says out loud. They are not the words B sees on the console. */
export const CUE_COLOR_LABEL: Record<CueColor, string> = {
  orange: '橙色',
  purple: '紫色',
  teal: '青色',
  pink: '粉色',
};

export const CUE_ICON_LABEL: Record<CueIcon, string> = {
  circle: '圆形',
  square: '方形',
  diamond: '菱形',
  plus: '十字',
  crescent: '月牙',
  hexagon: '六边形',
  ring: '圆环',
  chevron: '箭头',
};

export const CUE_COLOR_HEX: Record<CueColor, string> = {
  orange: '#f08a24',
  purple: '#9b5de5',
  teal: '#22c1c3',
  pink: '#f05d9e',
};

/** Abstract shapes reserved for the radar; none of them is a console icon. */
export const CUE_ICON_SVG: Record<CueIcon, string> = {
  circle: '<circle cx="32" cy="32" r="20"/>',
  square: '<rect x="12" y="12" width="40" height="40" rx="4"/>',
  diamond: '<path d="M32 7 L57 32 L32 57 L7 32 Z"/>',
  plus: '<path d="M26 7 H38 V26 H57 V38 H38 V57 H26 V38 H7 V26 H26 Z"/>',
  crescent:
    '<path fill-rule="evenodd" d="M32 5a27 27 0 1 0 0 54a27 27 0 0 0 0-54zM42 11a21 21 0 1 0 0 42a21 21 0 0 0 0-42z"/>',
  hexagon: '<path d="M32 5 L55 18.5 V45.5 L32 59 L9 45.5 V18.5 Z"/>',
  ring: '<circle cx="32" cy="32" r="19"/>',
  chevron: '<path d="M20 11 L47 32 L20 53"/>',
};

export function cueIconSvg(icon: CueIcon, color: CueColor, size = 36): string {
  const hex = CUE_COLOR_HEX[color];
  const body = CUE_ICON_SVG[icon];
  const strokeOnly = icon === 'ring' || icon === 'chevron';
  const paint = strokeOnly
    ? `fill="none" stroke="${hex}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"`
    : `fill="${hex}" stroke="${hex}" stroke-width="2.5" stroke-linejoin="round"`;
  return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><g ${paint}>${body}</g></svg>`;
}

export function iconSvg(
  icon: ControlIcon,
  color: ControlColor,
  size = 36,
  filled = true,
  paint?: string,
): string {
  const hex = paint ?? COLOR_HEX[color];
  const body = ICON_SVG[icon];
  const fill = filled ? `fill="${hex}" stroke="${hex}"` : `fill="none" stroke="${hex}"`;
  const extra =
    icon === 'wave' || icon === 'gear'
      ? ` fill="none" stroke="${hex}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"`
      : ` ${fill} stroke-width="2.5" stroke-linejoin="round"`;
  return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><g${extra}>${body}</g></svg>`;
}

/** Seconds until a server-clock deadline. */
export function remainSec(deadlineAt: number, serverNow: number): number {
  if (!deadlineAt) return 0;
  return Math.max(0, (deadlineAt - serverNow) / 1000);
}

/** Milliseconds until a server-clock moment; negative once it has passed. */
export function remainMs(until: number, serverNow: number): number {
  if (!until) return 0;
  return until - serverNow;
}
