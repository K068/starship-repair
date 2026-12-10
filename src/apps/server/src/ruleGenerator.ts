import {
  CONTROL_COLORS,
  CONTROL_ICONS,
  CONTROL_TYPE_COUNTS,
  CONTROL_TYPES,
  CUE_COLORS,
  CUE_ICONS,
  MANUAL_CATEGORIES,
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type ActionType,
  type CalibrationData,
  type ControlColor,
  type ControlIcon,
  type ControlItem,
  type ControlType,
  type CrisisStep,
  type CrisisVisualCue,
  type CueColor,
  type CueIcon,
  type DisruptType,
  type EmergencyKind,
  type ManualCategory,
  type ManualRule,
  type RuleCondition,
  type RuleConditionType,
} from '@starship/shared';

export const COLOR_LABELS: Record<ControlColor, string> = {
  red: '红色',
  yellow: '黄色',
  blue: '蓝色',
  green: '绿色',
};

export const ICON_LABELS: Record<ControlIcon, string> = {
  bolt: '闪电',
  flame: '火焰',
  skull: '骷髅',
  wave: '波浪',
  gear: '齿轮',
  biohazard: '生化',
  star: '星标',
  triangle: '三角',
};

/** Cipher words for the radar. They never name a console colour or icon. */
export const CUE_COLOR_LABELS: Record<CueColor, string> = {
  orange: '橙色',
  purple: '紫色',
  teal: '青色',
  pink: '粉色',
};

export const CUE_ICON_LABELS: Record<CueIcon, string> = {
  circle: '圆形',
  square: '方形',
  diamond: '菱形',
  plus: '十字',
  crescent: '月牙',
  hexagon: '六边形',
  ring: '圆环',
  chevron: '箭头',
};

export function describeCue(cue: CrisisVisualCue): string {
  return `${CUE_COLOR_LABELS[cue.waveColor]}${CUE_ICON_LABELS[cue.icon]}`;
}

/** Spoken commands describe what to send, not a hidden physical gesture. */
export const ACTION_LABELS: Record<ActionType, string> = {
  tap: '点按',
  double_tap: '连按两下',
  toggle_on: '开关拨到开',
  toggle_off: '开关拨到关',
  rotate_cw: '旋钮顺时针转',
  rotate_ccw: '旋钮逆时针转',
};

export const CATEGORY_LABELS: Record<ManualCategory, string> = {
  engine: '引擎舱',
  life_support: '维生舱',
  circuit: '电路舱',
};

export interface GeneratedMatchData {
  panelControls: ControlItem[];
  manualRules: ManualRule[];
}

interface GaugeTemplate {
  title: string;
  gaugeLabel: string;
  gaugeLevel: CrisisVisualCue['gaugeLevel'];
}

const RULE_TEMPLATES: readonly GaugeTemplate[] = [
  { title: 'CORE-01', gaugeLabel: 'TEMP > 90°C', gaugeLevel: 'critical' },
  { title: 'THERM-02', gaugeLabel: 'PRESSURE LOW', gaugeLevel: 'low' },
  { title: 'FLUX-03', gaugeLabel: 'VOLT SPIKE', gaugeLevel: 'high' },
  { title: 'VENT-04', gaugeLabel: 'RAD LEAK', gaugeLevel: 'critical' },
  { title: 'SHLD-05', gaugeLabel: 'O2 DROP', gaugeLevel: 'low' },
  { title: 'WARP-06', gaugeLabel: 'GYRO DRIFT', gaugeLevel: 'mid' },
  { title: 'COIL-07', gaugeLabel: 'AMP SURGE', gaugeLevel: 'high' },
  { title: 'PIPE-08', gaugeLabel: 'COOLANT DRY', gaugeLevel: 'mid' },
  { title: 'LINK-09', gaugeLabel: 'SYNC DESYNC', gaugeLevel: 'critical' },
] as const;

const CONDITION_DESCRIPTIONS: Record<RuleConditionType, string> = {
  SHIP_HEALTH_GT_60: '船体血量 > 60%',
  SHARED_POWER_GTE_60: '共享电力 ≥ 60%',
  RED_IN_TOP_ROW: '控制台第一排(前4个)有红色控件',
};

const ALL_CONDITION_TYPES: readonly RuleConditionType[] = [
  'SHIP_HEALTH_GT_60',
  'SHARED_POWER_GTE_60',
  'RED_IN_TOP_ROW',
];

// 9 rules: 3x 1-step, 4x 2-step, 2x 3-step
const RULE_STEP_COUNTS: readonly number[] = [1, 1, 1, 2, 2, 2, 2, 3, 3];

export function shuffleArray<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/** A whole number from min to max, both included. */
export function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function describeStep(step: CrisisStep): string {
  const label = `${COLOR_LABELS[step.color]}${ICON_LABELS[step.icon]}`;
  return `${label}：${ACTION_LABELS[step.actionType]}`;
}

function toCrisisStep(control: ControlItem, actionType: ActionType): CrisisStep {
  return {
    controlId: control.id,
    color: control.color,
    icon: control.icon,
    controlType: control.controlType,
    actionType,
  };
}

/** The action a step asks for. The manual already names it directly. */
export function expectedAction(step: CrisisStep, _control: ControlItem): ActionType {
  return step.actionType;
}

function buildSteps(
  panelControls: ControlItem[],
  stepCount: number,
  avoidFirstControlId?: string,
): CrisisStep[] {
  const shuffled = shuffleArray(panelControls);
  const firstPool = avoidFirstControlId
    ? shuffled.filter((ctrl) => ctrl.id !== avoidFirstControlId)
    : shuffled;
  const first = firstPool[0] ?? shuffled[0];
  const rest = shuffled.filter((ctrl) => ctrl.id !== first.id).slice(0, stepCount - 1);
  const chosen = [first, ...rest];

  return chosen.map((control) => {
    const validActions = VALID_ACTIONS_BY_CONTROL_TYPE[control.controlType];
    return toCrisisStep(control, pickRandom(validActions));
  });
}

export function getRuleBranchLabel(condition: RuleCondition, matches: boolean): string {
  return matches
    ? `条件成立 · ${condition.description}`
    : `条件不成立 · 使用备用步骤`;
}

export function evaluateRuleCondition(
  conditionType: RuleConditionType,
  context: {
    shipHealth: number;
    sharedPower: number;
    panelControls: ControlItem[];
  },
): boolean {
  switch (conditionType) {
    case 'SHIP_HEALTH_GT_60':
      return context.shipHealth > 60;
    case 'SHARED_POWER_GTE_60':
      return context.sharedPower >= 60;
    case 'RED_IN_TOP_ROW':
      return context.panelControls.some((ctrl) => ctrl.position < 4 && ctrl.color === 'red');
  }
}

export function generateMatchData(): GeneratedMatchData {
  // Four keys, two switches and two knobs, every match; colour, icon and slot are dealt anew.
  const types: ControlType[] = CONTROL_TYPES.flatMap((type) =>
    Array.from({ length: CONTROL_TYPE_COUNTS[type] }, () => type),
  );
  const shuffledTypes = shuffleArray(types);
  const icons = shuffleArray(CONTROL_ICONS);
  const colors = shuffleArray([...CONTROL_COLORS, ...CONTROL_COLORS]);
  const positions = shuffleArray([0, 1, 2, 3, 4, 5, 6, 7]);

  const panelControls: ControlItem[] = icons
    .map((icon, index) => {
      const controlType = shuffledTypes[index];
      return {
        id: `ctrl_${index}`,
        color: colors[index],
        icon,
        controlType,
        position: positions[index],
        state: 'idle' as const,
      };
    })
    .sort((a, b) => a.position - b.position);

  const stepCounts = shuffleArray(RULE_STEP_COUNTS);

  // The cipher: one unique cue per rule, drawn from a vocabulary that shares
  // neither a colour nor a shape with B's console. A can only name the cue;
  // C's handbook is the sole place that maps it to a control, action and order.
  const cuePairs: Array<{ icon: CueIcon; color: CueColor }> = CUE_ICONS.flatMap((icon) =>
    CUE_COLORS.map((color) => ({ icon, color })),
  );
  const cues = shuffleArray(cuePairs).slice(0, RULE_TEMPLATES.length);

  const templates = shuffleArray(RULE_TEMPLATES);
  const categories = shuffleArray<ManualCategory>([
    MANUAL_CATEGORIES[0],
    MANUAL_CATEGORIES[0],
    MANUAL_CATEGORIES[0],
    MANUAL_CATEGORIES[1],
    MANUAL_CATEGORIES[1],
    MANUAL_CATEGORIES[1],
    MANUAL_CATEGORIES[2],
    MANUAL_CATEGORIES[2],
    MANUAL_CATEGORIES[2],
  ]);

  // Pick 2 two-step rules and 1 three-step rule to carry dynamic conditions
  const twoStepIndices = stepCounts
    .map((count, idx) => (count === 2 ? idx : -1))
    .filter((idx) => idx >= 0);
  const threeStepIndices = stepCounts
    .map((count, idx) => (count === 3 ? idx : -1))
    .filter((idx) => idx >= 0);

  const conditionalIndices = new Set<number>([
    ...twoStepIndices.slice(0, 2),
    ...threeStepIndices.slice(0, 1),
  ]);
  const shuffledConditions = shuffleArray(ALL_CONDITION_TYPES);
  let conditionCursor = 0;

  const manualRules: ManualRule[] = stepCounts.map((stepCount, idx) => {
    const ruleNumber = idx + 1;
    const steps = buildSteps(panelControls, stepCount);
    let condition: RuleCondition | undefined;

    if (conditionalIndices.has(idx)) {
      const condType = shuffledConditions[conditionCursor % shuffledConditions.length];
      conditionCursor += 1;
      condition = {
        type: condType,
        description: CONDITION_DESCRIPTIONS[condType],
        altSteps: buildSteps(panelControls, stepCount, steps[0].controlId),
      };
    }

    const template = templates[idx];
    const cue = cues[idx];
    return {
      ruleId: `rule_${ruleNumber}`,
      ruleNumber,
      category: categories[idx],
      title: template.title,
      visualCue: {
        icon: cue.icon,
        waveColor: cue.color,
        gaugeLabel: template.gaugeLabel,
        gaugeLevel: template.gaugeLevel,
      },
      steps,
      condition,
      isCorrupted: false,
    };
  });

  return { panelControls, manualRules };
}

/* ───────── Match plan: what happens when, drawn before the match ───────── */

/** One scheduled disruption; its time is in seconds of match time. */
export interface PlannedDisrupt {
  atSec: number;
  type: DisruptType;
}

export interface MatchPlan {
  /** First second of acts 2, 3 and 4. */
  actStarts: [number, number, number];
  /** Seconds at which a blind calibration may start, if the board has room. */
  calibrationAt: number[];
  disrupts: PlannedDisrupt[];
  /** Mid-match emergency directives: time, form, and who is involved. */
  emergencies: Array<{
    atSec: number;
    kind: Exclude<EmergencyKind, 'IGNITION'>;
    targetRole: 'radar' | 'operator' | 'manual';
    holderRole: 'radar' | 'operator' | 'manual';
  }>;
  /** When the final ignition opens. */
  ignitionAtSec: number;
  /** Deadline of the first fault of each act, in ms. */
  crisisTimeoutMs: [number, number, number, number];
  /** Steps in a fault of each act. */
  crisisSteps: [number, number, number, number];
}

export function createMatchPlan(): MatchPlan {
  const actStarts: [number, number, number] = [randomInt(20, 26), 0, 0];
  actStarts[1] = actStarts[0] + randomInt(26, 32);
  actStarts[2] = actStarts[1] + randomInt(26, 32);

  // Disruptions: none in the first act, then three or four spread over the rest,
  // never close together. A radar glitch and a tampered handbook are always in
  // the mix, so A's two jobs (去噪 and 广播校正) still matter every match; only
  // their order and timing move.
  const disruptCount = randomInt(3, 4);
  const slots = Array.from({ length: disruptCount }, (_, index) => {
    const from = actStarts[0] + 2 + (index * (actStarts[2] - actStarts[0] - 12)) / disruptCount;
    const span = (actStarts[2] - actStarts[0] - 12) / disruptCount - 3;
    return from + Math.random() * Math.max(1, span);
  });
  const tamperSlot = randomInt(0, slots.length - 1);
  let glitchSlot = randomInt(0, slots.length - 2);
  if (glitchSlot >= tamperSlot) glitchSlot += 1;
  const fillers: DisruptType[] = ['SHUFFLE_PANEL', 'DOUBLE_POWER_COST'];
  const disrupts: PlannedDisrupt[] = [];
  for (let index = 0; index < slots.length; index += 1) {
    const previous = disrupts.length > 0 ? disrupts[disrupts.length - 1].type : undefined;
    let type: DisruptType;
    if (index === tamperSlot) {
      type = 'FAKE_MANUAL_RULE';
    } else if (index === glitchSlot) {
      type = 'RADAR_GLITCH';
    } else {
      const pool = fillers.filter((item) => item !== previous);
      type = pickRandom(pool.length > 0 ? pool : fillers);
    }
    disrupts.push({ atSec: slots[index], type });
  }

  // One or two calibrations, somewhere in acts 2 to 4.
  const calibrationCount = randomInt(1, 2);
  const calibrationAt = Array.from({ length: calibrationCount }, (_, index) =>
    index === 0
      ? actStarts[0] + 4 + Math.random() * 22
      : actStarts[1] + 4 + Math.random() * 22,
  );

  // Three emergency directives with at least twelve seconds between them, and
  // none in the last stretch, which belongs to the ignition.
  const emergencyTimes: number[] = [];
  let attempts = 0;
  while (emergencyTimes.length < 3 && attempts < 200) {
    attempts += 1;
    const earliest = actStarts[0] - 4;
    const latest = actStarts[2] - 2;
    const atSec = earliest + Math.random() * (latest - earliest);
    if (emergencyTimes.every((taken) => Math.abs(taken - atSec) >= 12)) {
      emergencyTimes.push(atSec);
    }
  }
  emergencyTimes.sort((a, b) => a - b);
  const roles = ['radar', 'operator', 'manual'] as const;
  const usedKinds = new Set<Exclude<EmergencyKind, 'IGNITION'>>();
  const emergencies: MatchPlan['emergencies'] = emergencyTimes.map((atSec) => {
    const kindPool = (['HOLD', 'TAPS', 'CODE'] as const).filter((kind) => !usedKinds.has(kind));
    const kind = kindPool.length > 0 ? pickRandom(kindPool) : pickRandom(['HOLD', 'TAPS'] as const);
    usedKinds.add(kind);
    const targetRole = pickRandom(roles);
    const holderRole = pickRandom(roles.filter((role) => role !== targetRole));
    return { atSec, kind, targetRole, holderRole };
  });

  return {
    actStarts,
    calibrationAt,
    disrupts,
    emergencies,
    ignitionAtSec: randomInt(actStarts[2] + 3, actStarts[2] + 8),
    crisisTimeoutMs: [randomInt(12000, 16000), randomInt(14000, 18000), 15000, 18000],
    crisisSteps: [1, 2, randomInt(2, 3), 3],
  };
}

export function createCalibrationCrisisData(): CalibrationData {
  const targetMin = 18 + Math.floor(Math.random() * 47); // 18..64
  const targetMax = targetMin + 18;
  const center = targetMin + 9;
  const currentValue =
    center >= 50
      ? 5 + Math.floor(Math.random() * Math.max(5, center - 30))
      : Math.min(95, center + 25 + Math.floor(Math.random() * Math.max(5, 70 - center)));

  return {
    currentValue,
    targetMin,
    targetMax,
    holdAccumulatedMs: 0,
    requiredHoldMs: 1500,
    progress: 0,
    inZone: false,
  };
}

export function shufflePanelControls(controls: ControlItem[]): ControlItem[] {
  const originalOrder = controls.map((ctrl) => ctrl.id).join(',');
  let positions = shuffleArray(controls.map((_, idx) => idx));

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = controls
      .map((ctrl, idx) => ({ ...ctrl, position: positions[idx] }))
      .sort((a, b) => a.position - b.position);
    if (candidate.map((ctrl) => ctrl.id).join(',') !== originalOrder) {
      return candidate;
    }
    positions = shuffleArray(positions);
  }

  return controls
    .map((ctrl, idx) => ({ ...ctrl, position: (idx + 1) % controls.length }))
    .sort((a, b) => a.position - b.position);
}

export function corruptManualRule(
  rule: ManualRule,
  panelControls: ControlItem[],
): { corruptedSteps: CrisisStep[]; alertMessage: string } {
  const trueStep = rule.steps[0];
  const differentColorCandidates = panelControls.filter(
    (ctrl) => ctrl.id !== trueStep.controlId && ctrl.color !== trueStep.color,
  );
  const fallbackCandidates = panelControls.filter((ctrl) => ctrl.id !== trueStep.controlId);
  const fakeControl =
    differentColorCandidates.length > 0
      ? pickRandom(differentColorCandidates)
      : pickRandom(fallbackCandidates);
  const fakeAction = pickRandom(VALID_ACTIONS_BY_CONTROL_TYPE[fakeControl.controlType]);

  const corruptedSteps: CrisisStep[] = [
    toCrisisStep(fakeControl, fakeAction),
    ...rule.steps.slice(1),
  ];

  const alertMessage = `⚠️ 绝密警报：【${CATEGORY_LABELS[rule.category]} · ${rule.title}】手册第 1 步已被劫持！真实第 1 步：${describeStep(trueStep)}。切勿听信手册！`;

  return { corruptedSteps, alertMessage };
}
