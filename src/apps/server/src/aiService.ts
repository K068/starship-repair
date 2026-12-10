import OpenAI from 'openai';
import {
  ALL_ROLES,
  MAX_AWARD_ROAST_LENGTH,
  MAX_AWARD_TITLE_LENGTH,
  MAX_HEADLINE_LENGTH,
  MAX_SHIP_FATE_LENGTH,
  type AiAward,
  type AiBattleReport,
  type Player,
  type PlayerRole,
  type RoomState,
} from '@starship/shared';

export const LLM_TIMEOUT_MS = 4000;

export interface GenerateBattleReportOptions {
  timeoutMs?: number;
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

const ROLE_LABELS: Record<PlayerRole, string> = {
  radar: '监控雷达员',
  operator: '疯狂操作手',
  manual: '残缺手册员',
};

function buildFallbackAward(player: Player, maxWrongOps: number): AiAward {
  const stats = player.stats;
  const { correctOps, wrongOps, blackoutsCaused } = stats;

  if (wrongOps >= 2 || (maxWrongOps > 0 && wrongOps === maxWrongOps)) {
    return {
      role: player.role,
      playerName: player.name,
      title: '首席背锅侠',
      roast: `狂按错 ${wrongOps} 次开关，船长怀疑你是敌方派来的卧底。`,
    };
  }

  if (blackoutsCaused >= 1) {
    return {
      role: player.role,
      playerName: player.name,
      title: '电力黑洞',
      roast: `手滑搞出 ${blackoutsCaused} 次全船停电，建议发配去踩发电机。`,
    };
  }

  if (player.role === 'radar' && stats.radarStabilize >= 1) {
    return {
      role: player.role,
      playerName: player.name,
      title: '时间管理大师',
      roast: `紧急稳压 ${stats.radarStabilize} 次，硬给队友续出一条生路。`,
    };
  }

  if (player.role === 'radar' && stats.radarDenoise >= 4) {
    return {
      role: player.role,
      playerName: player.name,
      title: '雪花橡皮擦',
      roast: `去噪 ${stats.radarDenoise} 次，把雷达擦得比二手船挡风玻璃还亮。`,
    };
  }

  if (player.role === 'manual' && stats.manualCranks >= 2) {
    return {
      role: player.role,
      playerName: player.name,
      title: '人肉发电机',
      roast: `手摇发电 ${stats.manualCranks} 次，建议给手臂单独买保险。`,
    };
  }

  if (player.role === 'manual' && stats.manualLookups >= 5) {
    return {
      role: player.role,
      playerName: player.name,
      title: '翻页狂魔',
      roast: `查表 ${stats.manualLookups} 次，手册边角已经被翻出包浆。`,
    };
  }

  if (wrongOps === 0 && correctOps >= 5) {
    return {
      role: player.role,
      playerName: player.name,
      title: '星际救世主',
      roast: `精准操作 ${correctOps} 次零失误，硬生生把破船焊进了曲速通道！`,
    };
  }

  if (stats.emergenciesFailed >= 1) {
    return {
      role: player.role,
      playerName: player.name,
      title: '慢半拍选手',
      roast: `应急指令失手 ${stats.emergenciesFailed} 次，差点把应急泵按成定点爆破。`,
    };
  }

  if (player.role === 'radar') {
    return {
      role: player.role,
      playerName: player.name,
      title: '人肉警报器',
      roast: `通报 ${stats.radarReports} 次故障、校正 ${stats.radarCorrections} 次假手册，喊哑了半条银河系。`,
    };
  }

  if (player.role === 'manual') {
    return {
      role: player.role,
      playerName: player.name,
      title: '涂鸦翻译官',
      roast: `顶着黑屏和假手册查表 ${stats.manualLookups} 次，建议加薪一颗螺丝钉。`,
    };
  }

  return {
    role: player.role,
    playerName: player.name,
    title: '狂躁电工',
    roast: `完成 ${correctOps} 次抢修，稳得不像在开拼夕夕二手船。`,
  };
}

export function buildFallbackReport(room: RoomState): AiBattleReport {
  const victory = room.result?.victory ?? false;
  const health = room.result?.finalHealth ?? room.shipHealth;
  const rating = room.result?.rating ?? (victory ? 'B' : 'F');
  const elapsedSec = room.result?.elapsedSec ?? room.elapsedSec;
  const maxWrongOps = Math.max(...room.players.map((p) => p.stats.wrongOps), 0);

  let headline = '破船险胜，友情小船微晃';
  let shipFate = `耗时 ${elapsedSec} 秒勉强跃迁成功，船体剩余 ${health}%（评级 ${rating}），下次别贪便宜买二手船了。`;

  if (!victory) {
    headline = '拼夕夕号原地升天，友情清零';
    shipFate = `坚持了 ${elapsedSec} 秒后彻底散架，太空垃圾场喜提三位塑料战友。`;
  } else if (rating === 'S') {
    headline = '丝血不掉？你们是专业修船工吧';
    shipFate = `历时 ${elapsedSec} 秒以 ${health}% 血量完美跃迁，二手破船开出了旗舰气势！`;
  }

  return {
    headline,
    shipFate,
    awards: room.players.map((player) => buildFallbackAward(player, maxWrongOps)),
    generatedBy: 'fallback',
  };
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function isValidRole(value: unknown): value is PlayerRole {
  return typeof value === 'string' && (ALL_ROLES as readonly string[]).includes(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAndValidateReport(rawContent: string, room: RoomState): AiBattleReport {
  let cleaned: string;
  let parsed: unknown;
  try {
    cleaned = stripCodeFences(rawContent);
    parsed = JSON.parse(cleaned);
  } catch {
    return buildFallbackReport(room);
  }

  if (!isPlainRecord(parsed)) return buildFallbackReport(room);
  const { headline, shipFate, awards } = parsed;
  if (
    typeof headline !== 'string' ||
    !headline.trim() ||
    headline.trim().length > MAX_HEADLINE_LENGTH ||
    typeof shipFate !== 'string' ||
    !shipFate.trim() ||
    shipFate.trim().length > MAX_SHIP_FATE_LENGTH ||
    !Array.isArray(awards) ||
    awards.length !== room.players.length
  ) {
    return buildFallbackReport(room);
  }

  const fallback = buildFallbackReport(room);
  const seenRoles = new Set<PlayerRole>();
  const validatedAwards: AiAward[] = [];
  for (const [index, player] of room.players.entries()) {
    const candidate = awards[index];
    if (!isPlainRecord(candidate)) return fallback;
    const { role, title, roast } = candidate;
    if (
      !isValidRole(role) ||
      role !== player.role ||
      seenRoles.has(role) ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.trim().length > MAX_AWARD_TITLE_LENGTH ||
      typeof roast !== 'string' ||
      !roast.trim() ||
      roast.trim().length > MAX_AWARD_ROAST_LENGTH
    ) {
      return fallback;
    }
    seenRoles.add(role);
    validatedAwards.push({
      role,
      playerName: player.name,
      title: title.trim(),
      roast: roast.trim(),
    });
  }

  return {
    headline: headline.trim(),
    shipFate: shipFate.trim(),
    awards: validatedAwards,
    generatedBy: 'llm',
  };
}

export function buildUserPrompt(room: RoomState): string {
  const playerLines = room.players.map((p) => {
    const s = p.stats;
    return [
      `- 岗位：${p.role} / ${ROLE_LABELS[p.role]}${p.isBot ? ' / AI机器人' : ''}`,
      `正确=${s.correctOps}，失误=${s.wrongOps}，黑屏=${s.blackoutsCaused}，应急完成=${s.emergenciesDone}，应急失手=${s.emergenciesFailed}`,
      `岗位贡献：通报=${s.radarReports}，校正=${s.radarCorrections}，去噪=${s.radarDenoise}，稳压=${s.radarStabilize}，查表=${s.manualLookups}，手摇=${s.manualCranks}`,
    ].join('；');
  });

  const eventCounts = room.actionLogs.reduce<Record<string, number>>((counts, log) => {
    counts[log.type] = (counts[log.type] ?? 0) + 1;
    return counts;
  }, {});
  const keyEvents = Object.entries(eventCounts)
    .map(([type, count]) => `${type}×${count}`)
    .join('、');
  // Directives handled and missed. The ignition counters are mirrored into every
  // player, so take one representative value instead of summing them.
  const total = (pick: (stats: Player['stats']) => number): number =>
    room.players.reduce((sum, p) => sum + pick(p.stats), 0);
  const crewOf = (pick: (stats: Player['stats']) => number): number =>
    room.players.length > 0 ? Math.max(...room.players.map((p) => pick(p.stats)), 0) : 0;
  const emergenciesDone = total((s) => s.emergenciesDone) + crewOf((s) => s.crewEmergenciesDone);
  const emergenciesFailed = total((s) => s.emergenciesFailed) + crewOf((s) => s.crewEmergenciesFailed);
  const radarReports = total((s) => s.radarReports);
  const radarCorrections = total((s) => s.radarCorrections);

  return [
    `对局结果：${room.result?.victory ? '跃迁胜利' : '炸船失败'}，评级：${room.result?.rating ?? 'F'}，剩余血量：${room.result?.finalHealth ?? room.shipHealth}%，耗时：${room.result?.elapsedSec ?? room.elapsedSec}秒`,
    '以下是脱敏后的聚合统计，不含玩家昵称、规则答案或原始日志：',
    ...playerLines,
    `应急指令：完成 ${emergenciesDone} 次，失手 ${emergenciesFailed} 次；雷达通报故障 ${radarReports} 次，广播手册校正 ${radarCorrections} 次`,
    `关键事件类型计数：${keyEvents || '无'}`,
    '',
    '请严格输出如下 JSON（不要包含 Markdown 代码块或任何额外解释；奖项顺序和 role 必须与上面岗位一致）：',
    `{"headline":"${MAX_HEADLINE_LENGTH}字以内毒舌船长总评","shipFate":"${MAX_SHIP_FATE_LENGTH}字以内飞船结局幽默描述","awards":[{"role":"radar|operator|manual","title":"${MAX_AWARD_TITLE_LENGTH}字以内趣味称号","roast":"${MAX_AWARD_ROAST_LENGTH}字以内结合聚合数据的毒舌吐槽"}]}`,
  ].join('\n');
}

export async function generateBattleReport(
  room: RoomState,
  options: GenerateBattleReportOptions = {},
): Promise<AiBattleReport> {
  const apiKey = (options.apiKey ?? process.env.LLM_API_KEY ?? '').trim();
  const baseURL = (
    options.baseURL ??
    process.env.LLM_BASE_URL ??
    'https://api.deepseek.com/v1'
  ).trim();
  const model = (options.model ?? process.env.LLM_MODEL ?? 'deepseek-chat').trim();
  const timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS;

  if (!apiKey) {
    return buildFallbackReport(room);
  }

  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;

  try {
    const client = new OpenAI({
      apiKey,
      baseURL,
      timeout: timeoutMs,
      maxRetries: 0,
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`LLM battle report timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const completionPromise = client.chat.completions.create(
      {
        model,
        messages: [
          {
            role: 'system',
            content:
              '你是二手星际破船“拼夕夕号”的毒舌AI船长。请根据3名船员的脱敏聚合战绩生成幽默搞笑的“塑料友谊战报”，必须严格返回合法 JSON 对象，为每位船员颁发1个趣味称号和1句结合真实数据的吐槽。不要虚构输入里没有的玩家昵称或事件。',
          },
          {
            role: 'user',
            content: buildUserPrompt(room),
          },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.8,
        max_tokens: 500,
      },
      { signal: controller.signal },
    );

    const completion = await Promise.race([completionPromise, timeoutPromise]);
    const content = completion.choices[0]?.message?.content;
    if (!content) {
      return buildFallbackReport(room);
    }

    return parseAndValidateReport(content, room);
  } catch {
    return buildFallbackReport(room);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
