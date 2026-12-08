import {
  ALL_ROLES,
  pickAward,
  type AiAward,
  type AiBattleReport,
  type AwardStats,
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

function awardStatsOf(room: RoomState): AwardStats {
  const result = room.result;
  return {
    sec: result?.elapsedSec ?? 0,
    mistakes: room.mistakes,
    misTouch: room.misTouch,
    vents: room.vents,
    blackouts: room.blackouts,
    imps: room.impCount,
    timeout: result ? result.reason === 'timeout' : false,
    selfBlackout: room.blackoutBy === 'manual',
  };
}

/** 兜底称号：直接用 demo 那套模板池，条件是事实、文案是吐槽 */
function buildFallbackAward(player: Player, stats: AwardStats): AiAward {
  const { title, roast } = pickAward(player.role, stats);
  return { role: player.role, playerName: player.name, title, roast };
}

export function buildFallbackReport(room: RoomState): AiBattleReport {
  const victory = room.result?.victory ?? false;
  const rating = room.result?.rating ?? 'C';
  const elapsedSec = room.result?.elapsedSec ?? 0;
  const stats = awardStatsOf(room);

  let headline = '破船险胜，友情小船微晃';
  let shipFate = `耗时 ${elapsedSec} 秒勉强保住飞船（评级 ${rating}），下次别贪便宜买二手船了。`;

  if (!victory) {
    headline = '拼夕夕号原地升天，友情清零';
    shipFate = `坚持了 ${elapsedSec} 秒后彻底散架，太空垃圾场喜提三位塑料战友。`;
  } else if (rating === 'S') {
    headline = '零失误通关？你们是专业修船工吧';
    shipFate = `历时 ${elapsedSec} 秒完美排险，二手破船开出了旗舰气势！`;
  }

  return {
    headline,
    shipFate,
    awards: room.players.map((player) => buildFallbackAward(player, stats)),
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

function parseAndValidateReport(rawContent: string, room: RoomState): AiBattleReport | null {
  const cleaned = stripCodeFences(rawContent);
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof parsed.headline !== 'string' ||
    !parsed.headline.trim() ||
    typeof parsed.shipFate !== 'string' ||
    !parsed.shipFate.trim() ||
    !Array.isArray(parsed.awards)
  ) {
    return null;
  }

  const fallback = buildFallbackReport(room);
  const rawAwards = parsed.awards as Array<Record<string, unknown>>;

  const awards: AiAward[] = room.players.map((player, index) => {
    const matched =
      rawAwards.find(
        (item) =>
          item &&
          (item.role === player.role ||
            (typeof item.playerName === 'string' && item.playerName.trim() === player.name)),
      ) ?? rawAwards[index];

    if (
      matched &&
      typeof matched.title === 'string' &&
      matched.title.trim() &&
      typeof matched.roast === 'string' &&
      matched.roast.trim()
    ) {
      return {
        role: isValidRole(matched.role) ? matched.role : player.role,
        playerName: player.name,
        title: matched.title.trim().slice(0, 12),
        roast: matched.roast.trim().slice(0, 60),
      };
    }

    return fallback.awards[index];
  });

  return {
    headline: parsed.headline.trim().slice(0, 30),
    shipFate: parsed.shipFate.trim().slice(0, 100),
    awards,
    generatedBy: 'llm',
  };
}

function buildUserPrompt(room: RoomState): string {
  const playerLines = room.players.map(
    (p) =>
      `- ${p.name}（role: ${p.role} / ${ROLE_LABELS[p.role]}${p.isBot ? ' / AI机器人' : ''}）：按对=${p.stats.correctOps}，误触=${p.stats.wrongOps}，引发断电=${p.stats.blackoutsCaused}，泄压=${p.stats.vents} 次，泄压滞后=${p.stats.ventDelayMs}ms`,
  );

  const keyLogs = room.actionLogs
    .filter((log) => log.type !== 'STEP_START' && log.type !== 'OP_CORRECT')
    .slice(-15)
    .map((log) => `[${log.elapsedSec}s] ${log.actorName ? `${log.actorName}: ` : ''}${log.detail}`);

  const result = room.result;
  return [
    `对局结果：${result?.victory ? '三波危机全部解除' : '90 秒到点飞船爆炸'}，评级：${result?.rating ?? 'C'}，耗时：${result?.elapsedSec ?? 0} 秒，失误 ${room.mistakes} 次，误触 ${room.misTouch} 次，成功泄压 ${room.vents} 次，断电 ${room.blackouts} 次，捣乱鬼出场 ${room.impCount} 次`,
    '玩家统计：',
    ...playerLines,
    '关键事件日志：',
    ...(keyLogs.length > 0 ? keyLogs : ['无特殊失误事件']),
    '',
    '请严格输出如下 JSON（不要包含 Markdown 代码块或任何额外解释）：',
    '{"headline":"20字以内毒舌船长总评","shipFate":"40字以内飞船结局幽默描述","awards":[{"role":"radar|operator|manual","playerName":"玩家昵称","title":"4-6字趣味称号","roast":"30字以内结合真实操作数据的毒舌吐槽"}]}',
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
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`LLM battle report timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    // 直接用 fetch 打 OpenAI 兼容接口，不引 SDK —— 省掉上百个传递依赖，
    // 部署环境不允许拉某些包时也能装得上。
    const requestPromise = fetch(`${baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content:
              '你是二手星际破船“拼夕夕号”的毒舌AI船长。请根据3名船员的真实战绩生成幽默搞笑的“塑料友谊战报”，必须严格返回合法 JSON 对象，为每位船员颁发1个趣味称号和1句结合真实数据的吐槽。',
          },
          {
            role: 'user',
            content: buildUserPrompt(room),
          },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.8,
        max_tokens: 500,
      }),
      signal: controller.signal,
    }).then(async (res) => {
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
      return (await res.json()) as {
        choices?: { message?: { content?: string | null } }[];
      };
    });

    const completion = await Promise.race([requestPromise, timeoutPromise]);
    const content = completion.choices?.[0]?.message?.content;
    if (!content) {
      return buildFallbackReport(room);
    }

    const validated = parseAndValidateReport(content, room);
    return validated ?? buildFallbackReport(room);
  } catch {
    return buildFallbackReport(room);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
