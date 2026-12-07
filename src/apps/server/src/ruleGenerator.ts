import {
  CONTROL_COLORS,
  CONTROL_ICONS,
  VALID_ACTIONS_BY_CONTROL_TYPE,
  type ActionType,
  type ControlColor,
  type ControlIcon,
  type ControlItem,
  type ControlType,
  type CrisisStep,
  type CrisisVisualCue,
  type ManualRule,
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

export const ACTION_LABELS: Record<ActionType, string> = {
  tap: '点按',
  double_tap: '连按2次',
  toggle_on: '向上拨开',
  rotate_cw: '顺时针拧',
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
] as const;

const RULE_STEP_COUNTS: readonly number[] = [1, 1, 2, 2, 3, 3];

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

export function generateMatchData(): GeneratedMatchData {
  const icons = shuffleArray(CONTROL_ICONS);
  const colors = shuffleArray([
    ...CONTROL_COLORS,
    ...CONTROL_COLORS,
  ]);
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
  const cueIcons = shuffleArray(CONTROL_ICONS).slice(0, 6);
  const cueColors = shuffleArray([
    ...CONTROL_COLORS,
    pickRandom(CONTROL_COLORS),
    pickRandom(CONTROL_COLORS),
  ]);
  const templates = shuffleArray(RULE_TEMPLATES);

  const manualRules: ManualRule[] = stepCounts.map((stepCount, idx) => {
    const ruleNumber = idx + 1;
    const chosenControls = shuffleArray(panelControls).slice(0, stepCount);
    const steps: CrisisStep[] = chosenControls.map((control) => {
      const validActions = VALID_ACTIONS_BY_CONTROL_TYPE[control.controlType];
      return toCrisisStep(control, pickRandom(validActions));
    });

    const template = templates[idx];
    return {
      ruleId: `rule_${ruleNumber}`,
      ruleNumber,
      title: template.title,
      visualCue: {
        icon: cueIcons[idx],
        waveColor: cueColors[idx],
        gaugeLabel: template.gaugeLabel,
        gaugeLevel: template.gaugeLevel,
      },
      steps,
      isCorrupted: false,
    };
  });

  return { panelControls, manualRules };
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

  const alertMessage = `⚠️ 系统被篡改：手册第 ${rule.ruleNumber} 条第 1 步已被劫持！真实第 1 步请操作【${COLOR_LABELS[trueStep.color]}${ICON_LABELS[trueStep.icon]}】执行【${ACTION_LABELS[trueStep.actionType]}】，切勿按手册执行！`;

  return { corruptedSteps, alertMessage };
}
