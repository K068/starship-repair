/**
 * 触摸按压反馈。
 *
 * 移动端（尤其 iOS Safari / 微信 X5）有两个坑：
 *   1. `:active` 伪类在触摸下经常完全不触发，按钮看起来「点了没反应」；
 *   2. 即使触发，也是在 touchend 之后才补上，早已错过手指在屏上的那段时间。
 *
 * 这里在 pointerdown 的捕获阶段同步给最近的可点元素打上 `data-pressed`，
 * 松手 / 取消 / 移出时摘掉。配合 CSS 里 `[data-pressed] { transition: none }`
 * 实现「手指碰上去立刻下沉」。
 *
 * 用 data 属性而不是 class：React 重渲染时会把 className 整个重写，
 * 挂上去的 class 会被无声冲掉 —— 对局中每秒都有状态广播，按压反馈会随机消失。
 * React 不会碰 JSX 里没声明的 data 属性。
 *
 * 只改属性，不碰业务逻辑，也不发任何网络请求。
 */

const PRESSABLE = 'button, .btn, [role="button"], .rolecard, .hit, .bigbtn';

let installed = false;

export function installPressFeedback(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  let current: HTMLElement | null = null;

  const clear = () => {
    if (current) {
      delete current.dataset.pressed;
      current = null;
    }
  };

  document.addEventListener(
    'pointerdown',
    (ev) => {
      const el = (ev.target as HTMLElement | null)?.closest?.(PRESSABLE) as HTMLElement | null;
      if (!el || (el as HTMLButtonElement).disabled) {
        clear();
        return;
      }
      clear();
      current = el;
      el.dataset.pressed = '1';
    },
    // 捕获阶段：抢在 React 自己的事件处理之前，手指落下当帧就生效
    true,
  );

  // 手指滑出按钮范围就取消，避免「按着别处却看到按钮凹下去」
  document.addEventListener(
    'pointermove',
    (ev) => {
      if (!current) return;
      const el = (ev.target as HTMLElement | null)?.closest?.(PRESSABLE) as HTMLElement | null;
      if (el !== current) clear();
    },
    true,
  );

  document.addEventListener('pointerup', clear, true);
  document.addEventListener('pointercancel', clear, true);
  // 页面被切走 / 弹窗打断时别把按钮留在按下状态
  document.addEventListener('visibilitychange', clear, true);
  window.addEventListener('blur', clear);
}
