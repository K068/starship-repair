import { useEffect, useState } from 'react';
import {
  getVoiceStatus,
  subscribeVoice,
  toggleMic,
  type VoiceState,
  type VoiceStatus,
} from './voice';

/**
 * 语音开关（悬浮在右上角，不遮挡任何操作区）。
 *
 * 默认静音 —— 三台手机同时外放开麦会互相串音，
 * 所以进频道后要点一下才说话，说完再点一下关掉。
 *
 * 状态对应的界面：
 *   loading      转圈，不可用
 *   ready        「开麦」按钮（当前静音）
 *   speaking     「关麦」按钮（当前在说话，红色高亮）
 *   unsupported  灰掉 + 短提示
 *   error        灰掉 + 短提示
 */

const LABEL: Record<VoiceState, string> = {
  idle: '语音',
  loading: '连接中',
  ready: '开麦',
  speaking: '关麦',
  unsupported: '不支持',
  error: '语音不可用',
};

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"
        fill="currentColor"
      />
      <path
        d="M5.5 11.5a6.5 6.5 0 0 0 13 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M12 18v3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      {on ? null : (
        <path
          d="M4 4l16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

export function VoiceButton() {
  const [status, setStatus] = useState<VoiceStatus>(() => getVoiceStatus());
  const [hint, setHint] = useState<string>('');

  useEffect(() => subscribeVoice(setStatus), []);

  // 错误提示 3 秒后自动消失，避免一直挂在屏幕上
  useEffect(() => {
    if (!status.reason) {
      setHint('');
      return;
    }
    setHint(status.reason);
    const t = setTimeout(() => setHint(''), 3200);
    return () => clearTimeout(t);
  }, [status.reason]);

  // idle = 服务端没配 TRTC 或还没进房间：整个入口不出现
  if (status.state === 'idle') return null;

  const usable = status.state === 'ready' || status.state === 'speaking';
  const on = status.state === 'speaking';
  const busy = status.state === 'loading';

  return (
    <div className="voice-dock">
      <button
        type="button"
        className={`voice-fab${on ? ' on' : ''}${usable ? '' : ' off'}`}
        disabled={!usable}
        aria-pressed={on}
        aria-label={on ? '关闭麦克风' : '打开麦克风'}
        onClick={() => {
          void toggleMic();
        }}
      >
        <span className="voice-ico">
          {busy ? <span className="voice-spin" /> : <MicIcon on={on} />}
        </span>
        <span className="voice-txt">{LABEL[status.state]}</span>
        {status.speakingCount > 0 ? (
          <span className="voice-peers" aria-label={`${status.speakingCount} 人正在说话`}>
            {status.speakingCount}
          </span>
        ) : null}
      </button>
      {hint ? <div className="voice-hint">{hint}</div> : null}
    </div>
  );
}
