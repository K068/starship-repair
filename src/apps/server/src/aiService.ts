import OpenAI from 'openai';
import {
  ALL_ROLES,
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
  const { correctOps, wrongOps, blackoutsCaused, syncDelayAvgMs } = player.stats;

  if (blackoutsCaused >= 1) {
    return {
      role: player.role,
      playerName: player.name,
      title: '电力黑洞',
      roast: `手滑搞出 ${blackoutsCaused} 次全船停电，建议发配去踩发电机。`,
    };
  }

  if (wrongOps >= 2 || (maxWrongOps > 0 && wrongOps === maxWrongOps)) {
    return {
      role: player.role,
      playerName: player.name,
      title: '首席背锅侠',
      roast: `狂按错 ${wrongOps} 次开关，船长怀疑你是敌方派来的卧底。`,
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

  if (syncDelayAvgMs >= 2000) {
    return {
      role: player.role,
      playerName: player.name,
      title: '慢半拍选手',
      roast: `同步泄压平均延迟 ${syncDelayAvgMs}ms，差点送队友上天。`,
    };
  }

  if (player.role === 'radar') {
    return {
      role: player.role,
      playerName: player.name,
      title: '人肉警报器',
      roast: '全靠嗓门输出，没按一个按钮但喊哑了半条银河系。',
    };
  }

  if (player.role === 'manual') {
    return {
      role: player.role,
      playerName: player.name,
      title: '涂鸦翻译官',
      roast: '顶着黑屏和假手册疯狂查表，建议加薪一颗螺丝钉。',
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
      `- ${p.name}（role: ${p.role} / ${ROLE_LABELS[p.role]}${p.isBot ? ' / AI机器人' : ''}）：正确=${p.stats.correctOps}，失误=${p.stats.wrongOps}，引发黑屏=${p.stats.blackoutsCaused}，同步平均延迟=${p.stats.syncDelayAvgMs}ms`,
  );

  const keyLogs = room.actionLogs
    .filter((log) => log.type !== 'CRISIS_SPAWNED' && log.type !== 'OP_CORRECT')
    .slice(-15)
    .map((log) => `[${log.elapsedSec}s] ${log.actorName ? `${log.actorName}: ` : ''}${log.detail}`);

  return [
    `对局结果：${room.result?.victory ? '跃迁胜利' : '炸船失败'}，评级：${room.result?.rating ?? 'F'}，剩余血量：${room.result?.finalHealth ?? room.shipHealth}%，耗时：${room.result?.elapsedSec ?? room.elapsedSec}秒`,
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
      },
      { signal: controller.signal },
    );

    const completion = await Promise.race([completionPromise, timeoutPromise]);
    const content = completion.choices[0]?.message?.content;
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
