"""手机端触摸拖动滑杆：验证手柄是否零延迟跟手、几何是否对齐。

做法：用 CDP 派发真实 touch 事件（不是鼠标），每次 touchMove 之后
立刻同步读取手柄位置，量「手指位置 − 手柄中心」的偏差。
如果手柄还在等服务端回包，偏差会是一个网络往返对应的距离。
"""
import asyncio, json, sys
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3099"
OUT = "C:/2026-12-07-15-45-24/shots"


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        # has_touch + is_mobile：让页面走真实移动端路径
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

        # 房主进大厅
        await page.locator("text=我是房主").first.click(timeout=8000)
        await page.wait_for_timeout(1200)

        # 自己换成 B 操作手
        for sel in ["text=B · 疯狂操作手", ".rolecard:has-text('疯狂操作手')"]:
            try:
                el = page.locator(sel).first
                if await el.count():
                    await el.click(timeout=4000)
                    print("[准备] 选中 B 操作手:", sel)
                    break
            except Exception as e:
                print("[准备] 选角失败", sel, e)
        await page.wait_for_timeout(800)

        # AI 补位补满
        for i in range(3):
            try:
                btn = page.locator("text=+ AI 补位").first
                if await btn.count() and await btn.is_enabled():
                    await btn.click(timeout=4000)
                    await page.wait_for_timeout(700)
            except Exception:
                pass

        # 自己准备就绪（房主不准备无法点火）
        try:
            ready = page.locator("text=准备就绪").first
            if await ready.count():
                await ready.click(timeout=4000)
                print("[准备] 已点准备就绪")
                await page.wait_for_timeout(900)
        except Exception as e:
            print("[准备] 点准备失败", e)

        # 点火
        ignited = False
        for sel in ["text=点火起飞", "button:has-text('点火')"]:
            try:
                el = page.locator(sel).first
                if await el.count() and await el.is_enabled():
                    await el.click(timeout=4000)
                    ignited = True
                    print("[准备] 点火:", sel)
                    break
            except Exception:
                pass
        if not ignited:
            print("!! 点火按钮不可用")
            await page.screenshot(path=f"{OUT}/touch-fail.png", full_page=True)
            print("页面文本:", (await page.inner_text("body"))[:600].replace("\n", " | "))
            await browser.close()
            sys.exit(1)

        await page.wait_for_timeout(3000)
        await page.screenshot(path=f"{OUT}/touch-play.png", full_page=True)

        slider = page.locator(".slider").first
        if not await slider.count():
            print("!! 没找到滑杆（可能不是 B 端）")
            print("页面文本:", (await page.inner_text("body"))[:600].replace("\n", " | "))
            await browser.close()
            sys.exit(1)

        box = await slider.bounding_box()
        print(f"[滑杆] 轨道 {box['width']:.0f}x{box['height']:.0f} @ ({box['x']:.0f},{box['y']:.0f})")

        cdp = await ctx.new_cdp_session(page)
        cy = box["y"] + box["height"] / 2
        x_start = box["x"] + box["width"] * 0.12
        x_end = box["x"] + box["width"] * 0.92

        def touch(t, x):
            return cdp.send("Input.dispatchTouchEvent", {
                "type": t,
                "touchPoints": [{"x": x, "y": cy, "id": 1}] if t != "touchEnd" else [],
            })

        await touch("touchStart", x_start)
        await page.wait_for_timeout(120)

        results = []
        steps = 12
        for i in range(1, steps + 1):
            x = x_start + (x_end - x_start) * i / steps
            await touch("touchMove", x)
            # 等浏览器把 touch 事件派发完并走完一帧，再读 DOM。
            # 不等的话读到的是上一个事件的状态 —— 那是 CDP 派发延迟，不是页面卡顿。
            pos = await page.evaluate("""() => new Promise((res) => requestAnimationFrame(() => {
                const h = document.querySelector('.slider .handle');
                const r = h.getBoundingClientRect();
                res({ cx: r.left + r.width / 2, dragging: document.querySelector('.slider').classList.contains('dragging') });
            }))""")
            results.append({"finger": x, "handle": pos["cx"], "delta": pos["cx"] - x, "dragging": pos["dragging"]})

        await touch("touchEnd", x_end)
        await page.wait_for_timeout(1200)

        final = await page.evaluate("""() => {
            const h = document.querySelector('.slider .handle');
            const r = h.getBoundingClientRect();
            return { cx: r.left + r.width / 2, tag: document.querySelector('.slider .tag')?.textContent };
        }""")

        print("\n=== 拖动过程（手指 x → 手柄中心）===")
        for r in results:
            print(f"  手指 {r['finger']:7.1f}  手柄 {r['handle']:7.1f}  偏差 {r['delta']:+6.1f}px  dragging={r['dragging']}")

        deltas = [abs(r["delta"]) for r in results]
        print(f"\n最大偏差 {max(deltas):.1f}px / 平均 {sum(deltas)/len(deltas):.1f}px")
        print("松手后手柄:", f"{final['cx']:.1f}", "| 标签:", final["tag"])
        print("期望松手位置:", f"{x_end:.1f}")
        print("JS 报错:", errs[:5])

        ok = max(deltas) < 4
        print("\n结论:", "✅ 手柄零延迟跟手、几何对齐" if ok else f"❌ 偏差过大 {max(deltas):.1f}px")
        await browser.close()
        sys.exit(0 if ok else 2)


asyncio.run(main())
