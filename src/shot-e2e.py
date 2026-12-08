"""
真实点击端到端：三台手机同房，A 读符号 → 脚本代 C 念指令 → 真实点击 B 端控件。
跑到泄压步时三端同时按住泄压钮，拍泄压同步条；跑到结算拍战报。
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3001")
OUT = os.environ.get("OUT", "C:/2026-12-07-15-45-24/shots/v2")
os.makedirs(OUT, exist_ok=True)
VIEW = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2,
        "is_mobile": True, "has_touch": True}
NAMES = ("A雷达", "B操作", "C手册")
WANT = ("radar", "operator", "manual")
SYM_TXT = {"tri": "三角", "dia": "菱形", "dot": "圆点", "sq": "方块", "vent": "泄压"}


async def click_text(page, pat):
    return await page.evaluate(
        """(src) => {
          const re = new RegExp(src, 'i');
          const b = [...document.querySelectorAll('button')].find(x => re.test(x.textContent || ''));
          if (b && !b.disabled) { b.click(); return true; }
          return false;
        }""", pat)


async def main():
    errors, steps = [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        pages = []
        for i in range(3):
            ctx = await browser.new_context(**VIEW)
            page = await ctx.new_page()
            page.on("pageerror", lambda e, n=NAMES[i]: errors.append(f"[{n}] pageerror: {e}"))
            page.on("console", lambda m, n=NAMES[i]: errors.append(f"[{n}] console.error: {m.text}")
                    if m.type == "error" else None)
            await page.add_init_script(
                f"sessionStorage.setItem('starship_player_name', '{NAMES[i]}');")
            pages.append(page)

        await pages[0].goto(BASE, wait_until="networkidle")
        await asyncio.sleep(1.5)
        room = await pages[0].evaluate(
            """() => { const m = document.body.innerText.match(/\\b([A-Z0-9]{4})\\b/); return m ? m[1] : null; }""")
        print("房间号:", room)
        for i in (1, 2):
            await pages[i].goto(f"{BASE}/?room={room}", wait_until="networkidle")
            await asyncio.sleep(1.0)

        # 选角：服务端 join 时不带 preferredRole，随机分配。
        # 脚本只读实际角色，再把页面映射到 A/B/C，不强改。
        # 按船员列表里的名字定位，避免 .tag.role 首个匹配不是自己
        async def self_role(page, name):
            return await page.evaluate(
                """(name) => {
                  const rows = [...document.querySelectorAll('.screen.row')];
                  for (const r of rows) {
                    if (!r.textContent.includes(name)) continue;
                    const t = r.querySelector('.tag.role');
                    const txt = t ? t.textContent : '';
                    if (/雷达/.test(txt)) return 'radar';
                    if (/操作/.test(txt)) return 'operator';
                    if (/手册/.test(txt)) return 'manual';
                  }
                  return '';
                }""", name)

        await click_text(pages[0], "进入登船大厅")
        await asyncio.sleep(0.8)

        got = [await self_role(pg, NAMES[i]) for i, pg in enumerate(pages)]
        print("实际角色:", " / ".join(got))
        if len(set(got)) != 3 or '' in got:
            print("⚠️ 角色未互斥，后续点击可能落空")
        host = pages[0]  # 第一台是房主，点火只能它点
        # 按实际角色重排页面顺序：pages[0]=A(radar) pages[1]=B(operator) pages[2]=C(manual)
        by_role = {r: pg for r, pg in zip(got, pages)}
        pages = [by_role.get("radar", pages[0]), by_role.get("operator", pages[1]),
                 by_role.get("manual", pages[2])]

        for page in pages:
            await click_text(page, "准备就绪")
            await asyncio.sleep(0.3)
        await asyncio.sleep(0.5)
        await click_text(host, "点火")
        await asyncio.sleep(4.2)

        A, B, C = (pages[0], pages[1], pages[2])
        shot_v = {"vent": False}

        async def sym_now():
            return await A.evaluate(
                "() => document.querySelector('.sign .sym')?.getAttribute('data-sym') || null")

        async def act(sym):
            if sym == "tri":
                await B.evaluate("() => document.querySelector('.leverbox.hit')?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))")
            elif sym == "dia":
                box = await B.locator(".slider.hit").bounding_box()
                if box:
                    y = box["y"] + box["height"] / 2
                    await B.mouse.move(box["x"] + box["width"] * 0.2, y)
                    await B.mouse.down()
                    await B.mouse.move(box["x"] + box["width"] * 0.9, y, steps=6)
                    await B.mouse.up()
            elif sym == "dot":
                await B.evaluate("() => document.querySelectorAll('.leverbox.hit')[1]?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))")
            elif sym == "sq":
                await B.evaluate("() => document.querySelectorAll('.cable.hit')[0]?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))")
            elif sym == "vent":
                if not shot_v["vent"]:
                    shot_v["vent"] = True
                    for nm, pg in zip(("A-radar", "B-operator", "C-manual"), pages):
                        await pg.screenshot(path=f"{OUT}/04-ventstep-{nm}.png", full_page=True)
                # 三端同时按住泄压钮（A/C 用 .emg.on，B 用 .bigbtn.r）
                await asyncio.gather(*[
                    pg.evaluate("""() => {
                      const b = document.querySelector('.emg.on') || document.querySelector('.bigbtn.r');
                      if (b) b.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
                    }""") for pg in pages])
                await asyncio.sleep(0.6)
                for nm, pg in zip(("A-radar", "B-operator", "C-manual"), pages):
                    await pg.screenshot(path=f"{OUT}/04-venthold-{nm}.png", full_page=True)
                await asyncio.sleep(2.2)
                await asyncio.gather(*[
                    pg.evaluate("""() => {
                      const b = document.querySelector('.emg.on') || document.querySelector('.bigbtn.r');
                      if (b) b.dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
                    }""") for pg in pages])

        last = None
        for _ in range(300):
            st = await A.evaluate("() => document.querySelector('.sign')?.innerText || ''")
            if "结算" in (await A.inner_text("body")) or await A.evaluate(
                    "() => !!document.querySelector('.rating, [class*=result]')"):
                pass
            sym = await sym_now()
            if sym and sym != last:
                last = sym
                steps.append(sym)
                print(f"  步骤 {len(steps)}: {sym} ({SYM_TXT.get(sym, '?')})")
                await asyncio.sleep(0.5)
                await act(sym)
                await asyncio.sleep(0.9)
            # 结算判定
            if await A.evaluate("() => /再来一局/.test(document.body.innerText)"):
                break
            await asyncio.sleep(0.4)

        await asyncio.sleep(1.5)
        for nm, pg in zip(("A-radar", "B-operator", "C-manual"), pages):
            await pg.screenshot(path=f"{OUT}/05-result-{nm}.png", full_page=True)
        print("结果页文本:", (await A.inner_text("body"))[:400].replace("\n", " | "))

        await browser.close()

    print("经历符号:", " ".join(steps))
    print("=== JS 报错 ===")
    print("\n".join(errors) if errors else "无")


asyncio.run(main())
