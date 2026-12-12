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

/** Spoken control shape. The console no longer prints icons, so this replaces them. */
export const CONTROL_TYPE_LABELS: Record<ControlType, string> = {
  button: '按键',
  toggle: '开关',
  valve: '旋钮',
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
  tap: '点一下',
  double_tap: '连按两下',
  toggle_on: '拨到开',
  toggle_off: '拨到关',
  rotate_cw: '顺时针转',
  rotate_ccw: '逆时针转',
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
  SHARED_POWER_GTE_60: '电力 ≥ 60%',
  RED_IN_TOP_ROW: '最上排两个按键中有红色',
};

const ALL_CONDITION_TYPES: readonly RuleConditionType[] = [
  'SHIP_HEALTH_GT_60',
  'SHARED_POWER_GTE_60',
  'RED_IN_TOP_ROW',
];

// 9 rules: 3x 1-step, 4x 2-step, 2x 3-step
const RULE_STEP_COUNTS: readonly number[] = [1, 1, 1, 2, 2, 2, 2, 3, 3];

/**
 * B's console has three hardware zones, not eight identical cells:
 * 0–3 are the four keys in the left-hand 2×2 bank, 4–5 are the two tall
 * switch bays, 6–7 are the two oversized valve wells. Positions 0–1 form
 * the top row the RED_IN_TOP_ROW condition asks about.
 */
const CONTROL_TYPE_POSITIONS: Readonly<Record<ControlType, readonly number[]>> = {
  button: [0, 1, 2, 3],
  toggle: [4, 5],
  valve: [6, 7],
};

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
  const label = `${COLOR_LABELS[step.color]}${CONTROL_TYPE_LABELS[step.controlType]}`;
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
    : '条件不成立 · 用备用步骤';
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
      return context.panelControls.some((ctrl) => ctrl.position < 2 && ctrl.color === 'red');
  }
}

export function generateMatchData(): GeneratedMatchData {
  // Four keys, two switches and two knobs, every match. Each kind keeps its
  // own hardware zone. Colours must be unique inside a zone: the console no
  // longer prints icons, so "red button / blue switch / green valve" is the
  // whole identifier C reads to B.
  const icons = shuffleArray(CONTROL_ICONS);
  const buttonColors = shuffleArray(CONTROL_COLORS);
  const toggleColors = shuffleArray(CONTROL_COLORS).slice(0, CONTROL_TYPE_COUNTS.toggle);
  const valveColors = shuffleArray(
    CONTROL_COLORS.filter((color) => !toggleColors.includes(color)),
  ).slice(0, CONTROL_TYPE_COUNTS.valve);
  const colorsByType: Readonly<Record<ControlType, readonly ControlColor[]>> = {
    button: buttonColors,
    toggle: toggleColors,
    valve: valveColors,
  };
  const panelControls: ControlItem[] = [];
  let cursor = 0;

  for (const controlType of CONTROL_TYPES) {
    const positions = CONTROL_TYPE_POSITIONS[controlType];
    for (let slot = 0; slot < CONTROL_TYPE_COUNTS[controlType]; slot += 1) {
      panelControls.push({
        id: `ctrl_${cursor}`,
        color: colorsByType[controlType][slot],
        icon: icons[cursor],
        controlType,
        position: positions[slot],
        state: 'idle',
      });
      cursor += 1;
    }
  }

  panelControls.sort((a, b) => a.position - b.position);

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

export function createMatchPlan(difficulty: import('@starship/shared').Difficulty = 'standard'): MatchPlan {
  const actStarts: [number, number, number] = [randomInt(20, 26), 0, 0];
  actStarts[1] = actStarts[0] + randomInt(26, 32);
  actStarts[2] = actStarts[1] + randomInt(26, 32);

  // Disruptions: none in the first act, then four spread over the rest.
  // Two are radar glitches and one tampers with the handbook, so A has to
  // keep clearing snow and correcting lines instead of reporting once and
  // waiting. The remaining slot is a panel/power disruption aimed at B.
  const disruptCount = 4;
  const slots = Array.from({ length: disruptCount }, (_, index) => {
    const from = actStarts[0] + 2 + (index * (actStarts[2] - actStarts[0] - 12)) / disruptCount;
    const span = (actStarts[2] - actStarts[0] - 12) / disruptCount - 3;
    return from + Math.random() * Math.max(1, span);
  });
  const tamperSlot = randomInt(0, slots.length - 1);
  const glitchCandidates = slots
    .map((_, index) => index)
    .filter((index) => index !== tamperSlot);
  const glitchSlotA = pickRandom(glitchCandidates);
  const notA = glitchCandidates.filter((index) => index !== glitchSlotA);
  const farFromA = notA.filter((index) => Math.abs(index - glitchSlotA) > 1);
  const glitchSlotB = pickRandom(farFromA.length > 0 ? farFromA : notA);
  const fillers: DisruptType[] = ['SHUFFLE_PANEL', 'DOUBLE_POWER_COST'];
  const disrupts: PlannedDisrupt[] = [];
  for (let index = 0; index < slots.length; index += 1) {
    const previous = disrupts.length > 0 ? disrupts[disrupts.length - 1].type : undefined;
    let type: DisruptType;
    if (index === tamperSlot) {
      type = 'FAKE_MANUAL_RULE';
    } else if (index === glitchSlotA || index === glitchSlotB) {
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

  const hazards: DisruptType[] = ['ZERO_G', 'STATIC', 'LOW_POWER'];
  if (difficulty === 'easy') {
    return {
      actStarts: [20, 40, 62], ignitionAtSec: 68,
      calibrationAt: [36], emergencies: [{ ...emergencies[0], atSec: 48 }],
      disrupts: [{ atSec: randomInt(22, 26), type: pickRandom(hazards) }],
      crisisTimeoutMs: [21000, 22000, 23000, 24000], crisisSteps: [1, 1, 2, 2],
    };
  }
  if (difficulty === 'crazy') {
    const extra = hazards.splice(randomInt(0, 2), 1)[0];
    const events: DisruptType[] = [extra, 'FAKE_MANUAL_RULE', 'RADAR_GLITCH',
      hazards[0], pickRandom(fillers), 'FAKE_MANUAL_RULE', hazards[1], 'RADAR_GLITCH'];
    return {
      actStarts: [24, 62, 108], ignitionAtSec: 116,
      calibrationAt: [32, 58, 85], emergencies: emergencies.map((e, i) => ({ ...e, atSec: 30 + i * 29 })),
      disrupts: events.map((type, i) => ({ type, atSec: 25 + i * 11 + randomInt(0, 2) })),
      crisisTimeoutMs: [12000, 15000, 18000, 18000], crisisSteps: [1, 2, 3, 3],
    };
  }
  // Leave the opening and the four standard disruption slots intact.
  disrupts.push({ atSec: actStarts[2] - 8, type: pickRandom(hazards) });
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

  // Keep each hardware kind in its own zone: keys stay on the top row,
  // switches stay in the tall bays, valves stay in the big wells. Only the
  // colour/icon identities move, which is exactly what the "first row red"
  // condition needs and what B can re-read from the console.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next: ControlItem[] = [];
    for (const controlType of CONTROL_TYPES) {
      const group = shuffleArray(controls.filter((ctrl) => ctrl.controlType === controlType));
      const positions = CONTROL_TYPE_POSITIONS[controlType];
      group.forEach((control, index) => {
        next.push({ ...control, position: positions[index] ?? control.position });
      });
    }
    next.sort((a, b) => a.position - b.position);
    if (next.map((ctrl) => ctrl.id).join(',') !== originalOrder) {
      return next;
    }
  }

  // Extremely unlikely fallback: rotate the keys so the layout still changes.
  const fallback = controls.map((control) => ({ ...control }));
  for (const controlType of CONTROL_TYPES) {
    const group = fallback.filter((control) => control.controlType === controlType);
    if (group.length < 2) continue;
    const positions = group.map((control) => control.position);
    group.forEach((control, index) => {
      control.position = positions[(index + 1) % positions.length];
    });
    break;
  }
  return fallback.sort((a, b) => a.position - b.position);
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
