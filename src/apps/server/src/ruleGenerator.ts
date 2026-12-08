import {
  CONTROL_COLORS,
  CONTROL_ICONS,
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

/** Spoken commands describe what to send, not a hidden physical gesture. */
export const ACTION_LABELS: Record<ActionType, string> = {
  tap: '点按',
  double_tap: '连按 2 次',
  toggle_on: '拨杆开',
  rotate_cw: '顺时针旋转',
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

function shuffleArray<T>(items: readonly T[]): T[] {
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

function toCrisisStep(control: ControlItem, actionType: ActionType): CrisisStep {
  return {
    controlId: control.id,
    color: control.color,
    icon: control.icon,
    controlType: control.controlType,
    actionType,
  };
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
  const icons = shuffleArray(CONTROL_ICONS);
  const colors = shuffleArray([...CONTROL_COLORS, ...CONTROL_COLORS]);
  const controlTypes = shuffleArray<ControlType>([
    'button',
    'button',
    'button',
    'button',
    'toggle',
    'toggle',
    'valve',
    'valve',
  ]);
  const positions = shuffleArray([0, 1, 2, 3, 4, 5, 6, 7]);

  const panelControls: ControlItem[] = icons
    .map((icon, index) => ({
      id: `ctrl_${index}`,
      color: colors[index],
      icon,
      controlType: controlTypes[index],
      position: positions[index],
      state: 'idle' as const,
    }))
    .sort((a, b) => a.position - b.position);

  const stepCounts = shuffleArray(RULE_STEP_COUNTS);
  const shuffledIcons = shuffleArray(CONTROL_ICONS);
  const cueIcons: ControlIcon[] = [...shuffledIcons, shuffledIcons[0]];
  const cueColors: ControlColor[] = [
    ...shuffleArray(CONTROL_COLORS),
    ...shuffleArray(CONTROL_COLORS),
    CONTROL_COLORS[0],
  ];
  // Guarantee rule 8's (icon, waveColor) differs from rule 0's (icon, waveColor)
  if (cueColors[8] === cueColors[0]) {
    const otherColor = CONTROL_COLORS.find((c) => c !== cueColors[0])!;
    cueColors[8] = otherColor;
  }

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
    return {
      ruleId: `rule_${ruleNumber}`,
      ruleNumber,
      category: categories[idx],
      title: template.title,
      visualCue: {
        icon: cueIcons[idx],
        waveColor: cueColors[idx],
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

  const alertMessage = `⚠️ 系统绝密警报：【${CATEGORY_LABELS[rule.category]} · ${rule.title}】（${COLOR_LABELS[rule.visualCue.waveColor]}${ICON_LABELS[rule.visualCue.icon]}）手册第 1 步已被劫持！真实第 1 步请操作【${COLOR_LABELS[trueStep.color]}${ICON_LABELS[trueStep.icon]}】执行【${ACTION_LABELS[trueStep.actionType]}】，切勿听信手册！`;

  return { corruptedSteps, alertMessage };
}
