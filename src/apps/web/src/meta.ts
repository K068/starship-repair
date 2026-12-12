import { solo } from './solo.ts';
import type {
  ActionType,
  ControlColor,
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
    desc: solo ? '按住通报，把线索传给电脑船员。遇到篡改及时纠正，优先处理即将超时的故障。' : '按住「通报」，把屏幕上的颜色和形状念给 C，例如“橙色圆形”。有两条故障时，先报快超时的。',
  },
  operator: {
    code: 'B',
    title: 'B · 疯狂操作手',
    short: '操作手 B',
    desc: solo ? '查看屏幕上的船员口令，按颜色和动作操作。连按两下要快，校准进入目标区后停手。' : '等 C 报出颜色和动作，再按顺序操作。听到“红色按键，连按两下”，就快速点两次红键。',
  },
  manual: {
    code: 'C',
    title: 'C · 残缺手册员',
    short: '手册员 C',
    desc: solo ? '根据雷达通报选择舱室，找到颜色和形状相符的条目，点击发送指令。停电时手摇发电。' : '听 A 报颜色和形状，翻到对应条目，把步骤按顺序念给 B。遇到条件，先问队友再选。',
  },
};

/** Colour names as the crew says them out loud. */
export const COLOR_LABEL: Record<ControlColor, string> = {
  red: '红色',
  yellow: '黄色',
  blue: '蓝色',
  green: '绿色',
};

/** Control-type names C reads from the handbook to B. */
export const CONTROL_TYPE_LABEL: Record<ControlType, string> = {
  button: '按键',
  toggle: '开关',
  valve: '旋钮',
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
  // 外缘是左半圆，内缘是一条向右鼓的弧；两条弧在上下两端收成尖角，才是月牙。
  // 两个圆做差集会得到圆头粗 C，不像月亮。
  crescent:
    '<path d="M32 4C18 4 6 16 6 32s12 28 26 28C22 53 18 44 18 32S22 11 32 4Z"/>',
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
    : `fill="${hex}"`;
  return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true"><g ${paint}>${body}</g></svg>`;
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
