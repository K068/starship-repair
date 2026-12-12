import { useEffect, useState } from 'react';
import {
  getVoiceStatus,
  subscribeVoice,
  toggleMic,
  stopVoice,
  resumeVoice,
  type VoiceState,
  type VoiceStatus,
} from './voice';

const LABEL: Record<VoiceState, string> = {
  idle: '语音',
  loading: '取消连接',
  ready: '加入语音并开麦',
  speaking: '静音',
  unsupported: '不支持',
  muted: '取消静音',
};

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" fill="currentColor" />
      <path
        d="M5.5 11.5a6.5 6.5 0 0 0 13 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M12 18v3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {on ? null : (
        <path d="M4 4l16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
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

  if (status.state === 'idle') return null;

  const usable = status.state !== 'unsupported';
  const on = status.state === 'speaking';
  const busy = status.state === 'loading';

  return (
    <div className="voice-dock">
      <div className="row" style={{ gap: 6 }}>
        <button
          type="button"
          className={`voice-fab${on ? ' on' : ''}${usable ? '' : ' off'}`}
          disabled={!usable}
          aria-pressed={on}
          aria-label={status.state === 'ready' ? '加入语音并打开麦克风' : LABEL[status.state]}
          onClick={() => {
            if (busy) stopVoice();
            else void toggleMic();
          }}
        >
          <span className="voice-ico">
            {busy ? <span className="voice-spin" /> : <MicIcon on={on} />}
          </span>
          <span className="voice-txt">{LABEL[status.state]}</span>
          {status.peers > 0 ? (
            <span className="voice-peers" aria-label={`${status.peers} 名队友已连接`}>
              {status.peers}
            </span>
          ) : null}
        </button>
        {(on || status.state === 'muted') && (
          <button className="voice-fab" onClick={stopVoice}>
            退出语音
          </button>
        )}
      </div>
      {status.blocked && (
        <button className="btn sm" onClick={resumeVoice}>
          播放队友语音
        </button>
      )}
      {hint && !status.peers ? <div className="voice-hint">{hint}</div> : null}
    </div>
  );
}
