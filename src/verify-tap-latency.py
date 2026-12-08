"""手机端点击响应验证。

量两件事：
1. 手指落下（touchStart）到按钮挂上 `.pressed` 的延迟 —— 应该在同一帧内；
2. 手指落下后按钮的 transform 是否已经下沉（按下反馈是否瞬时）。
另外统计一次点击会创建多少 AudioNode，确认点击不再被音频初始化阻塞。
"""
import asyncio, sys
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3099"


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx = await browser.new_context(
            viewport={"width": 412, "height": 915},
            device_scale_factor=2,
            has_touch=True,
            is_mobile=True,
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                       "(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50",
        )
        page = await ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)

        await page.goto(BASE, wait_until="networkidle", timeout=60000)
        await page.wait_for_timeout(2500)

        cdp = await ctx.new_cdp_session(page)

        # 统计点击触发的音频节点数：包一层 createOscillator / createBufferSource
        await page.evaluate("""() => {
            window.__nodes = 0;
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            const P = AC.prototype;
            for (const m of ['createOscillator', 'createBufferSource']) {
                const orig = P[m];
                P[m] = function (...a) { window.__nodes++; return orig.apply(this, a); };
            }
        }""")

        # 找门户页上的按钮
        btn = page.locator("text=我是房主").first
        box = await btn.bounding_box()
        if not box:
            print("!! 找不到按钮")
            await browser.close()
            sys.exit(1)
        cx = box["x"] + box["width"] / 2
        cy = box["y"] + box["height"] / 2
        print(f"[按钮] {box['width']:.0f}x{box['height']:.0f} @ ({cx:.0f},{cy:.0f})")

        # 注入计时器：记录 pointerdown 时刻与 class 生效时刻
        await page.evaluate("""() => {
            window.__t = {};
            document.addEventListener('pointerdown', () => {
                window.__t.down = performance.now();
                requestAnimationFrame(() => { window.__t.frame = performance.now(); });
            }, true);
        }""")

        await cdp.send("Input.dispatchTouchEvent", {
            "type": "touchStart", "touchPoints": [{"x": cx, "y": cy, "id": 1}]
        })
        # 立刻读，不等帧
        state = await page.evaluate("""() => {
            const el = document.querySelector('[data-pressed]');
            const cs = el ? getComputedStyle(el) : null;
            return {
                hasPressed: !!el,
                transform: cs ? cs.transform : null,
                transition: cs ? cs.transitionDuration : null,
                nodes: window.__nodes,
                t: window.__t,
            };
        }""")
        print("[按下瞬间] 挂上 .pressed:", state["hasPressed"])
        print("[按下瞬间] transform:", state["transform"])
        print("[按下瞬间] transition-duration:", state["transition"])
        print("[按下瞬间] 累计音频节点数:", state["nodes"])

        await cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        await page.wait_for_timeout(300)
        after = await page.evaluate("""() => ({
            stillPressed: !!document.querySelector('[data-pressed]'),
            nodes: window.__nodes,
        })""")
        print("[松手后] 仍挂 .pressed:", after["stillPressed"])
        print("[松手后] 累计音频节点数:", after["nodes"])

        # 连续快速点击 10 次，看有没有漏挂。
        # 进大厅页测「准备就绪」：点击只切换状态、布局不变，
        # 门户页那两个按钮一个会跳转、一个会展开输入框导致位置移动，都不适合连点。
        await page.goto(BASE, wait_until="networkidle", timeout=60000)
        await page.wait_for_timeout(2000)
        await page.locator("text=我是房主").first.click(timeout=8000)
        await page.wait_for_timeout(1500)
        await page.evaluate("""() => {
            window.__nodes = 0;
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            const P = AC.prototype;
            for (const m of ['createOscillator', 'createBufferSource']) {
                const orig = P[m];
                P[m] = function (...a) { window.__nodes++; return orig.apply(this, a); };
            }
        }""")
        btn2 = page.locator("text=准备就绪").first
        await btn2.scroll_into_view_if_needed()
        await page.wait_for_timeout(400)
        box2 = await btn2.bounding_box()
        cx2 = box2["x"] + box2["width"] / 2
        cy2 = box2["y"] + box2["height"] / 2
        # 触摸点必须落在视口内，否则事件目标会退化成 <html>
        assert 0 < cy2 < 915, f"按钮中心 y={cy2:.0f} 超出视口"
        print(f"[连点目标] 准备就绪 @ ({cx2:.0f},{cy2:.0f})")
        misses = 0
        for i in range(10):
            await cdp.send("Input.dispatchTouchEvent", {
                "type": "touchStart", "touchPoints": [{"x": cx2, "y": cy2, "id": 1}]
            })
            has = await page.evaluate("() => !!document.querySelector('[data-pressed]')")
            if not has:
                misses += 1
            await cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            await page.wait_for_timeout(40)
        print(f"[连点 10 次] 漏挂 .pressed: {misses} 次")
        print("[连点后] 累计音频节点数:", await page.evaluate("() => window.__nodes"))
        print("JS 报错:", errs[:5])

        ok = state["hasPressed"] and not after["stillPressed"] and misses == 0 and after["nodes"] == 0
        print("\n结论:", "✅ 按压反馈瞬时、点击不创建音频节点" if ok else "❌ 仍有问题")
        await browser.close()
        sys.exit(0 if ok else 2)


asyncio.run(main())
