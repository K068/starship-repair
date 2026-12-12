import { type CrewAward, type BattleReport, type Player, type GameResult } from '@starship/shared';
function buildAward(player: Player, maxWrongOps: number): CrewAward {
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

export function buildReport(players: Player[], result: Omit<GameResult, 'report'>): BattleReport {
  const { victory, finalHealth: health, rating, elapsedSec } = result;
  const maxWrongOps = Math.max(...players.map((p) => p.stats.wrongOps), 0);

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
    awards: players.map((player) => buildAward(player, maxWrongOps)),
  };
}
