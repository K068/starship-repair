"""
浏览器三端截图：模拟三台手机同房各拿 A/B/C，开局后截图。
验证：页面无 JS 报错、布局与 demo 一致、90 秒按正常读秒推进。

流程照真实使用路径走：
  主机 ?role 无关 → 自动建房 → 门户页（显示房间号 + 二维码）
  另两台 ?room=XXXX → 直接进大厅
  三台各自选角 / 准备 → 主机点火
"""
import asyncio, os, re
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3001")
OUT = os.environ.get("OUT", "C:/2026-12-07-15-45-24/shots/v2")
os.makedirs(OUT, exist_ok=True)

VIEW = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2,
        "is_mobile": True, "has_touch": True}
NAMES = ("A雷达", "B操作", "C手册")
WANT = ("radar", "operator", "manual")


async def click_text(page, pat):
    return await page.evaluate(
        """(src) => {
          const re = new RegExp(src, 'i');
          const b = [...document.querySelectorAll('button')].find(x => re.test(x.textContent || ''));
          if (b && !b.disabled) { b.click(); return true; }
          return false;
        }""", pat)


async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctxs, pages = [], []
        for i in range(3):
            ctx = await browser.new_context(**VIEW)
            page = await ctx.new_page()
            page.on("pageerror", lambda e, n=NAMES[i]: errors.append(f"[{n}] pageerror: {e}"))
            page.on("console",
                    lambda m, n=NAMES[i]: errors.append(f"[{n}] console.error: {m.text}")
                    if m.type == "error" else None)
            # 每台设备一个独立 clientId（sessionStorage 隔离在新 context 里天然成立）
            await page.add_init_script(
                f"sessionStorage.setItem('starship_player_name', '{NAMES[i]}');")
            ctxs.append(ctx)
            pages.append(page)

        # 1) 主机：打开首页 → 自动建房 → 门户页
        await pages[0].goto(BASE, wait_until="networkidle")
        await asyncio.sleep(1.5)
        room = await pages[0].evaluate(
            """() => {
              const m = document.body.innerText.match(/\\b([A-Z0-9]{4})\\b/);
              return m ? m[1] : null;
            }""")
        print("房间号:", room)
        if not room:
            print("❌ 主机没拿到房间号，页面文本：")
            print((await pages[0].inner_text("body"))[:800])
            await browser.close(); return

        await pages[0].screenshot(path=f"{OUT}/00-portal-host.png", full_page=True)

        # 2) 另两台扫码进房
        for i in (1, 2):
            await pages[i].goto(f"{BASE}/?room={room}", wait_until="networkidle")
            await asyncio.sleep(1.2)

        # 3) 各自选到目标角色（先到先得，可能被占）
        for i, page in enumerate(pages):
            for _ in range(3):
                ok = await page.evaluate(
                    """(role) => {
                      const b = document.querySelector(`button[data-role="${role}"]`);
                      if (b && !b.disabled) { b.click(); return true; }
                      return false;
                    }""", WANT[i])
                await asyncio.sleep(0.7)
                cur = await page.evaluate(
                    "() => { const t=document.querySelector('.tag.role'); return t?t.textContent.trim():''; }")
                if ok and WANT[i][:3] in cur.lower():
                    break
                # 被占了就随机换一个
                await click_text(page, "随机")
                await asyncio.sleep(0.7)
        await asyncio.sleep(0.8)

        roles = [await pg.evaluate(
            "() => document.querySelector('.tag.role')?.textContent.trim() || '?'") for pg in pages]
        print("三端角色标签:", " / ".join(roles))

        for i, page in enumerate(pages):
            await page.screenshot(path=f"{OUT}/01-lobby-{WANT[i]}.png", full_page=True)

        # 4) 主机进大厅（门户页点按钮），然后三台准备
        await click_text(pages[0], "进入登船大厅")
        await asyncio.sleep(0.8)
        for page in pages:
            await click_text(page, "准备就绪")
            await asyncio.sleep(0.4)
        await asyncio.sleep(0.6)
        print("点火按钮可点:", await pages[0].evaluate(
            "() => { const b=[...document.querySelectorAll('button')].find(x=>/点火/.test(x.textContent||'')); return b ? !b.disabled : null; }"))

        await click_text(pages[0], "点火")
        await asyncio.sleep(4.2)

        for i, page in enumerate(pages):
            await page.screenshot(path=f"{OUT}/02-play-{WANT[i]}.png", full_page=True)

        # 5) 读秒采样
        def grab(t):
            return [l.strip() for l in t.splitlines()
                    if any(k in l for k in ("秒", "波", "步", "剩余", "压力"))][:8]
        t1 = await pages[0].inner_text("body")
        await asyncio.sleep(5)
        t2 = await pages[0].inner_text("body")
        print("--- 读秒采样 1 ---\n" + "\n".join(grab(t1)))
        print("--- 读秒采样 2（5 秒后）---\n" + "\n".join(grab(t2)))

        # 6) 等泄压步
        print("--- 等第三波泄压步 ---")
        for _ in range(80):
            armed = await pages[1].evaluate(
                "() => !!document.querySelector('.vhud')")
            if armed:
                break
            await asyncio.sleep(1)
        await asyncio.sleep(0.4)
        for i, page in enumerate(pages):
            await page.screenshot(path=f"{OUT}/03-vent-{WANT[i]}.png", full_page=True)

        await browser.close()

    print("=== JS 报错 ===")
    print("\n".join(errors) if errors else "无")
    print("截图目录:", OUT)


asyncio.run(main())
