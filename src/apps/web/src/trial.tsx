import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { DRILL } from '@starship/shared';
import { TrainingPanel } from './Training.tsx';
import { Shell } from './ui.tsx';
import { installUiSound } from './audio.ts';
import './index.css';

function Trial() {
  const [step, advance] = useState(0);
  const [held, hold] = useState(false);
  const task = DRILL[step];
  const role = task?.role ?? 'operator';
  const completed = step > DRILL.length;
  useEffect(() => {
    if (!held) return;
    const cancel = () => hold(false);
    const timer = window.setTimeout(() => {
      cancel();
      advance(DRILL.length + 1);
    }, 2000);
    window.addEventListener('blur', cancel);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('blur', cancel);
    };
  }, [held]);
  function send(action: string) {
    if (action === 'exit') {
      hold(false);
      advance(0);
    } else if (action === task?.action) advance(step + 1);
    else if (!task && !completed) hold(action === 'down');
  }
  return (
    <Shell role={role} win={completed}>
      <strong>星际破船抢修队 · 单人试玩</strong>
      <div className="small">你将轮流担任三个岗位。先报告图案，再查手册，最后按口令操作。</div>
      <TrainingPanel key={step} solo send={send} view={{
        selfRole: role, players: [],
        training: { id: 'trial', step, completed, holding: held ? ['manual', 'radar', 'operator'] : ['manual', 'radar'] },
      }} />
      <a className="btn ghost" href="https://github.com/K068/starship-repair">获取完整版</a>
    </Shell>
  );
}
installUiSound();
createRoot(document.getElementById('root')!).render(<Trial />);
