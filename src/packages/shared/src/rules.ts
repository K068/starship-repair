/**
 * 错位视野 · 玩法规则（移植自 demo/index.html 的模拟后端）
 *
 * 规则是固定的，不随机生成：A 端出符号 → C 端查手册 → B 端动控件。
 * 三个客户端都只渲染快照 + 上报操作，判定全在 gameEngine。
 */

import type { ControlId, DoodleKey, GameRating, ManualPage, PlayerRole, SymKey } from './types.js';

export interface RuleDef {
  sym: SymKey;
  /** 手册上的手写指令，C 端照着念 */
  text: string;
  /** 需要达成的控件状态；'vent' 表示这是泄压步 */
  need: Partial<Record<ControlId, string>> | 'vent';
  /** 手册页码 */
  page: number;
}

export const RULES: Record<SymKey, RuleDef> = {
  tri: { sym: 'tri', text: '左阀门 上推', need: { leverL: 'up' }, page: 0 },
  dia: { sym: 'dia', text: '滑杆 推到右', need: { slider: 'right' }, page: 0 },
  dot: { sym: 'dot', text: '右阀门 下拉', need: { leverR: 'down' }, page: 1 },
  sq: { sym: 'sq', text: '拔掉 红线', need: { cableRed: 'out' }, page: 1 },
  vent: { sym: 'vent', text: '三端齐按 2 秒', need: 'vent', page: 2 },
};

export interface WaveDef {
  title: string;
  /** 每步给的秒数 */
  dur: number;
  steps: SymKey[];
}

export const WAVES: readonly WaveDef[] = [
  { title: '第一波 · 符号识别', dur: 14, steps: ['tri', 'dia', 'sq'] },
  { title: '第二波 · 干扰升级', dur: 11, steps: ['dot', 'tri', 'sq', 'dia'] },
  { title: '第三波 · 长按泄压', dur: 13, steps: ['vent', 'dia', 'dot'] },
];

/**
 * 手册三页。固定内容，不随机 —— 第 3 页重复收录 dia / dot，
 * 是为了让泄压步那一页也能看到相邻规则（demo 原设计）。
 */
export const MANUAL_PAGES: readonly ManualPage[] = [
  {
    syms: ['tri', 'dia'],
    doodles: { tri: 'valve', dia: 'slider' },
    note: '✎ 阀往上推，杆往右拉，方向别反',
  },
  {
    syms: ['dot', 'sq'],
    doodles: { dot: 'lever', sq: 'cable' },
    note: '✎ 红钮黄钮是禁区，除泄压外别碰',
  },
  {
    syms: ['vent', 'dia', 'dot'],
    doodles: { vent: 'gauge', dia: 'slider', dot: 'lever' },
    note: '✎ 两指齐按，误差 2 秒内才算同步',
  },
];

/** 滑杆推到多右算「right」 */
export const SLIDER_RIGHT_THRESHOLD = 0.82;

/** AI 捣乱鬼的嘲讽。含 180 / 阀门反 / 新符号 的那几条会附带实际效果 */
export const IMP_TAUNTS: readonly string[] = [
  '把 <b>B</b> 的面板翻了 180°。B，你现在看到的上下是反的。',
  '偷偷把 <b>B</b> 的阀门反了。往左其实是往右。',
  '建议 <b>C</b> 换个说法重新指挥，你刚才那句我没听懂。',
  '给 <b>A</b> 换了个新符号，猜猜是哪个。',
  '警报是我加的，你们继续。',
];

export function ratingOf(mistakes: number, misTouch: number, elapsedSec: number): GameRating {
  if (mistakes === 0 && misTouch <= 1 && elapsedSec < 70) return 'S';
  if (mistakes <= 1 && misTouch <= 4) return 'A';
  if (mistakes <= 3) return 'B';
  return 'C';
}

/* ───────── 局后称号：条件是事实，文案是吐槽 ───────── */

export interface AwardStats {
  sec: number;
  mistakes: number;
  misTouch: number;
  vents: number;
  blackouts: number;
  imps: number;
  timeout: boolean;
  selfBlackout: boolean;
}

interface AwardTemplate {
  when: (s: AwardStats) => boolean;
  title: string;
  roast: string;
}

const AWARDS: Record<PlayerRole, AwardTemplate[]> = {
  radar: [
    { when: (s) => s.vents >= 2, title: '救场之神', roast: '泄压两次全对，诺贝尔欠你一个奖。' },
    {
      when: (s) => s.mistakes === 0 && s.sec < 60,
      title: '人形仪表盘',
      roast: '零失误，90 秒不到，你是来砸场子的吧。',
    },
    {
      when: (s) => s.mistakes >= 3,
      title: '乌鸦嘴',
      roast: '你报的每一个符号，都精准地把队友送进了坑。',
    },
    {
      when: (s) => s.imps >= 2,
      title: '抗干扰体质',
      roast: '捣乱鬼换了两次符号，你一次都没喊错。',
    },
    {
      when: (s) => s.misTouch === 0 && s.mistakes === 0,
      title: '活体投影仪',
      roast: '你的屏幕是全队唯一没被污染的信息源。',
    },
    {
      when: (s) => s.timeout,
      title: '最后的目击者',
      roast: '飞船炸的时候，你还在报符号。',
    },
  ],
  operator: [
    {
      when: (s) => s.blackouts >= 2,
      title: '断电惯犯',
      roast: 'C 的屏幕是你亲手关的，记得道歉。',
    },
    {
      when: (s) => s.imps >= 2,
      title: '被捣乱鬼盯上的男人',
      roast: '面板翻了两次，你居然还能按对。',
    },
    {
      when: (s) => s.blackouts === 0 && s.misTouch === 0,
      title: '稳如老狗',
      roast: '一次都没误触，机器人表示不服。',
    },
    {
      when: (s) => s.misTouch >= 6,
      title: '手比脑子快',
      roast: '你的手指有自己的想法，队友喊什么跟它没关系。',
    },
    {
      when: (s) => s.mistakes === 0 && s.sec < 60,
      title: '盲狙大师',
      roast: '你按的东西，你自己都说不清是什么。',
    },
    {
      when: (s) => s.timeout,
      title: '按键到最后一秒',
      roast: '飞船炸了，你的手还没离开面板。',
    },
  ],
  manual: [
    {
      when: (s) => s.selfBlackout,
      title: '自己把自己电了',
      roast: '这一局我建议你别说话。',
    },
    {
      when: (s) => s.blackouts >= 2,
      title: '背锅说明书',
      roast: '你翻页的速度，比 B 按耗电开关慢了三拍。',
    },
    {
      when: (s) => s.mistakes === 0 && s.sec < 60,
      title: '活字典',
      roast: '手册被撕成那样你还能查对，你以前是修飞船的吧。',
    },
    {
      when: (s) => s.misTouch >= 6,
      title: '谜语人',
      roast: '你喊的口令，B 一个字都没听懂。',
    },
    {
      when: (s) => s.imps >= 2,
      title: '定海神针',
      roast: '捣乱鬼在你眼皮底下改规则，你照查不误。',
    },
    {
      when: (s) => s.timeout,
      title: '最后一页',
      roast: '你翻到的那一页，正好是飞船爆炸的说明书。',
    },
  ],
};

const AWARD_DEFAULT: Record<PlayerRole, { title: string; roast: string }> = {
  radar: { title: '首席背锅侠', roast: '我什么都没按错，全是队友干的。' },
  operator: { title: '无效指挥官', roast: '你喊的那三句，我一句都没执行。' },
  manual: { title: '人形说明书', roast: '手册翻得比我奶奶找老花镜还慢。' },
};

/** 每局打乱候选顺序，连玩三局不会全是同一句 */
export function pickAward(role: PlayerRole, stats: AwardStats): { title: string; roast: string } {
  const pool = AWARDS[role].slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const hit = pool.find((p) => p.when(stats));
  return hit ? { title: hit.title, roast: hit.roast } : { ...AWARD_DEFAULT[role] };
}

/** 符号在手册页上的涂鸦图类型 */
export function doodleOf(sym: SymKey): DoodleKey {
  return MANUAL_PAGES[0].doodles[sym] ?? MANUAL_PAGES[1].doodles[sym] ?? MANUAL_PAGES[2].doodles[sym] ?? 'valve';
}
