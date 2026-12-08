import type {
  ActionType,
  ControlColor,
  ControlIcon,
  ControlType,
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
    desc: '看得见故障警报，摸不着任何开关。把图标、颜色和代号喊给队友。',
  },
  operator: {
    code: 'B',
    title: 'B · 疯狂操作手',
    short: '操作手 B',
    desc: '面前有 8 个无字控件，看不懂任何故障。全靠队友口头指挥。',
  },
  manual: {
    code: 'C',
    title: 'C · 残缺手册员',
    short: '手册员 C',
    desc: '手册在你手上，但你不知道现场出了什么故障。',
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
  rotate_cw: '顺时针转',
};

/** One glyph per control type, so the panel reads as picture rather than text. */
export const TYPE_GLYPH: Record<ControlType, string> = {
  button: '●',
  toggle: '▰',
  valve: '✦',
};

/** Icon outlines drawn in the control colour. Shared by the radar board and the handbook. */
export const ICON_SVG: Record<ControlIcon, string> = {
  bolt: '<path d="M32 6 L18 36 H30 L26 58 L44 26 H31 Z"/>',
  flame:
    '<path d="M32 6 C36 18 46 22 46 38 A14 14 0 0 1 18 38 C18 28 24 24 24 16 C27 21 30 22 32 6 Z"/>',
  skull:
    '<circle cx="32" cy="34" r="16"/><rect x="24" y="44" width="16" height="8" rx="2"/><circle cx="26" cy="31" r="4" fill="#0c0c0e"/><circle cx="38" cy="31" r="4" fill="#0c0c0e"/>',
  biohazard:
    '<circle cx="32" cy="32" r="6"/><path fill="none" stroke-width="6" d="M32 26 A22 22 0 0 1 51 13 M38 36 A22 22 0 0 1 13 51 M26 36 A22 22 0 0 1 13 13 M32 26 A22 22 0 0 0 13 13 M38 36 A22 22 0 0 0 51 51"/>',
  wave: '<path d="M8 32 C16 20 24 20 32 32 C40 44 48 44 56 32"/>',
  gear: '<circle cx="32" cy="32" r="9"/><path d="M32 8 V18 M32 46 V56 M8 32 H18 M46 32 H56 M15 15 L22 22 M42 42 L49 49 M49 15 L42 22 M22 42 L15 49"/>',
  star: '<path d="M32 8 L39 25 L57 26 L43 38 L48 55 L32 45 L16 55 L21 38 L7 26 L25 25 Z"/>',
  triangle: '<path d="M32 9 L56 53 H8 Z"/>',
};

export function iconSvg(
  icon: ControlIcon,
  color: ControlColor,
  size = 36,
  filled = true,
): string {
  const hex = COLOR_HEX[color];
  const body = ICON_SVG[icon];
  const fill = filled ? `fill="${hex}" stroke="#0c0c0e"` : `fill="none" stroke="${hex}"`;
  const extra =
    icon === 'wave' || icon === 'gear'
      ? ` fill="none" stroke="${hex}" stroke-width="5" stroke-linecap="round"`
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
