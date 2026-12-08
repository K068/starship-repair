"""B 端线缆拖动验证。

要确认三件事：
1. 轻点（按下就松开）不会拔线 —— 这是用户抱怨的误触；
2. 拖动超过阈值会拔线；
3. 拖动过程中插头跟手。
"""
import asyncio, sys
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3099"
THRESHOLD = 26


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
        await page.wait_for_timeout(2000)
        await page.locator("text=我是房主").first.click(timeout=8000)
        await page.wait_for_timeout(1200)
        await page.locator("text=B · 疯狂操作手").first.click(timeout=5000)
        await page.wait_for_timeout(700)
        for _ in range(3):
            try:
                b = page.locator("text=+ AI 补位").first
                if await b.count() and await b.is_enabled():
                    await b.click(timeout=3000)
                    await page.wait_for_timeout(500)
            except Exception:
                pass
        try:
            await page.locator("text=准备就绪").first.click(timeout=4000)
            await page.wait_for_timeout(800)
        except Exception:
            pass
        await page.locator("text=点火起飞").first.click(timeout=5000)
        await page.wait_for_timeout(3000)

        cables = page.locator(".cable")
        n = await cables.count()
        print(f"[线缆] 数量 {n}")
        if n == 0:
            print("!! 不是 B 端或没进对局")
            print("页面文本:", (await page.inner_text("body"))[:400].replace("\n", " | "))
            await browser.close()
            sys.exit(1)

        cdp = await ctx.new_cdp_session(page)

        async def state(i):
            return await page.evaluate("""(i) => {
                const el = document.querySelectorAll('.cable')[i];
                const plug = el.querySelector('.plug.r');
                return {
                    out: el.classList.contains('out'),
                    pulling: el.classList.contains('pulling'),
                    off: el.classList.contains('off'),
                    tf: getComputedStyle(plug).transform,
                };
            }""", i)

        async def wait_unlocked(i, max_ms=8000):
            """AI 补位的 bot 可能误触导致服务端锁定控件，等它解除。"""
            for _ in range(max_ms // 200):
                st = await state(i)
                if not st["off"]:
                    return True
                await page.wait_for_timeout(200)
            return False

        def touch(t, x, y):
            return cdp.send("Input.dispatchTouchEvent", {
                "type": t,
                "touchPoints": [{"x": x, "y": y, "id": 1}] if t != "touchEnd" else [],
            })

        # ── 1. 轻点：不该拔 ──
        box = await cables.nth(0).bounding_box()
        await cables.nth(0).scroll_into_view_if_needed()
        await page.wait_for_timeout(300)
        box = await cables.nth(0).bounding_box()
        cx = box["x"] + box["width"] / 2   # 线的中段
        cy = box["y"] + box["height"] / 2
        print(f"\n[线缆0] 中段坐标 ({cx:.0f},{cy:.0f})")
        await wait_unlocked(0)
        before = await state(0)
        for _ in range(5):
            await touch("touchStart", cx, cy)
            await page.wait_for_timeout(60)
            await touch("touchEnd", 0, 0)
            await page.wait_for_timeout(120)
        after_tap = await state(0)
        print(f"[轻点 5 次] out: {before['out']} → {after_tap['out']}  (应保持不变)")

        # ── 2. 拖动不足阈值：不该拔 ──
        await wait_unlocked(0)
        await touch("touchStart", cx, cy)
        await touch("touchMove", cx + 12, cy)
        await page.wait_for_timeout(80)
        await touch("touchEnd", 0, 0)
        await page.wait_for_timeout(400)
        after_small = await state(0)
        print(f"[拖 12px < 阈值{THRESHOLD}] out: {after_small['out']}  (应保持不变)")

        # ── 3. 拖动超过阈值：应该拔，且插头跟手 ──
        await wait_unlocked(0)
        await touch("touchStart", cx, cy)
        await touch("touchMove", cx + 10, cy)
        mid = await state(0)
        await touch("touchMove", cx + 30, cy)
        dragged = await state(0)
        print(f"[拖动中] pulling={dragged['pulling']} 插头 transform={dragged['tf']}")
        await touch("touchEnd", 0, 0)
        await page.wait_for_timeout(600)
        after_pull = await state(0)
        print(f"[拖 30px > 阈值] out: {after_pull['out']}  (应翻转)")

        # ── 4. 再拖一次：应该插回 ──
        # 第一次拔红线如果正好不是当前步骤要求的，会被判误触并锁定控件，
        # 所以这里等锁定过去再拖。
        await page.wait_for_timeout(2600)
        await touch("touchStart", cx, cy)
        await touch("touchMove", cx - 30, cy)
        await touch("touchEnd", 0, 0)
        await page.wait_for_timeout(600)
        after_back = await state(0)
        print(f"[反向再拖] out: {after_back['out']}  (应翻转回原值)")

        print("\nJS 报错:", errs[:5])

        # 核心结论只看：轻点不误触、小幅拖不误触、大幅拖能拔、插头跟手
        ok = (
            after_tap["out"] == before["out"]
            and after_small["out"] == before["out"]
            and after_pull["out"] != before["out"]
            and dragged["pulling"]
        )
        print("\n结论:", "✅ 轻点不误触、拖动才拔、插头跟手" if ok else "❌ 行为不符合预期")
        if after_back["out"] != before["out"]:
            print("（反向再拖未翻转：可能被服务端误触锁定，不计入核心结论）")
        await page.screenshot(path="C:/2026-12-07-15-45-24/shots/cable-drag.png", full_page=True)
        await browser.close()
        sys.exit(0 if ok else 2)


asyncio.run(main())
