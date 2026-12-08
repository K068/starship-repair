"""公网真机链路验证：模拟「房主建房出码 -> 另一台手机扫码进房」。
验证点：二维码里的地址是否带 sharecode、扫码后能否连上 WS 并进同一房间。
"""
import asyncio, json, re, sys
from playwright.async_api import async_playwright

BASE = "https://cuowei-party-game-61213.app.workbuddy.host"
SHARE = "FR5KERRQSO"
HOST_URL = f"{BASE}/?sharecode={SHARE}"


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx = await browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2)
        page = await ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)

        await page.goto(HOST_URL, wait_until="networkidle", timeout=60000)
        await page.wait_for_timeout(2500)
        print("[房主] 标题:", await page.title())

        # 建房
        made = False
        for sel in ["text=创建房间", "text=建房", "text=开始", "button:has-text('房间')", ".bigbtn"]:
            try:
                el = page.locator(sel).first
                if await el.count() and await el.is_visible():
                    await el.click(timeout=3000)
                    made = True
                    print("[房主] 点击:", sel)
                    break
            except Exception:
                pass
        await page.wait_for_timeout(2500)

        body = await page.inner_text("body")
        print("[房主] 页面文本:", body[:500].replace("\n", " | "))
        # 房间号紧跟在「房间号」标签后面
        m = re.search(r"房间号\s*\n?\s*([A-Z0-9]{4})", body)
        room = m.group(1) if m else None
        print("[房主] 房间号:", room)

        # 抓二维码图片
        qr_src = await page.evaluate("""() => {
            const c = document.querySelector('canvas');
            if (c) return 'canvas:' + c.width + 'x' + c.height;
            const img = document.querySelector('img[src*=data:image], img[src*=qr]');
            if (img) return 'img:' + img.src.slice(0, 60);
            return null;
        }""")
        print("[房主] 二维码元素:", qr_src)

        # 读二维码里的真实 URL（从页面里的 join 链接 / 文案）
        qr_url = await page.evaluate("""() => {
            const html = document.body.innerHTML;
            const m = html.match(/https?:\\/\\/[^"'\\s<>]*room=[A-Za-z0-9]+[^"'\\s<>]*/);
            return m ? m[0] : null;
        }""")
        print("[房主] 页面中出现的进房链接:", qr_url)

        # 扫码端：直接按「二维码应有的样子」构造地址（带 room + sharecode）
        if not room:
            print("!! 没拿到房间号，停止")
            await browser.close()
            sys.exit(1)

        scan_url = f"{BASE}/?room={room}&sharecode={SHARE}"
        print("[扫码端] 打开:", scan_url)
        # 必须是全新 context：模拟另一台手机，localStorage / cookie 都不共享
        ctx2 = await browser.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2)
        page2 = await ctx2.new_page()
        errs2 = []
        page2.on("pageerror", lambda e: errs2.append(str(e)))
        page2.on("console", lambda m: errs2.append(m.text) if m.type == "error" else None)
        await page2.goto(scan_url, wait_until="networkidle", timeout=60000)
        await page2.wait_for_timeout(3000)
        b2 = await page2.inner_text("body")
        print("[扫码端] 页面文本片段:", b2[:400].replace("\n", " | "))
        print("[扫码端] 是否看到房间号:", room in b2)

        await page.screenshot(path="C:/2026-12-07-15-45-24/shots/pub-host.png", full_page=True)
        await page2.screenshot(path="C:/2026-12-07-15-45-24/shots/pub-scan.png", full_page=True)
        print("房主 JS 报错:", errs[:5])
        print("扫码端 JS 报错:", errs2[:5])
        await browser.close()


asyncio.run(main())
