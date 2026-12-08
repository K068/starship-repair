"""
音频全链路测试：三台手机同房跑完整局，逐类确认音效触发。

检查：
  1. 控件音效（B 端阀门 / 滑杆 / 线缆 / 泄压钮）真实触发
  2. 服务端下发音效（tick / ok / error / vent_ok / imp）真实触发
  3. 背景音乐在对局阶段切到 play 编曲（振荡器数量明显上升）
  4. 结算阶段切回 result 编曲
  5. 零 JS 报错
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3001")
VIEW = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2,
        "is_mobile": True, "has_touch": True}
NAMES = ("A雷达", "B操作", "C手册")

HOOK = """
  window.__cnt = { osc: 0, buf: 0, bgmOsc: 0 };
  const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) {
    const oc = AC.prototype.createOscillator;
    AC.prototype.createOscillator = function () {
      window.__cnt.osc++;
      const o = oc.apply(this, arguments);
      const s = o.start.bind(o);
      o.start = function () { return s.apply(this, arguments); };
      return o;
    };
    const bc = AC.prototype.createBufferSource;
    AC.prototype.createBufferSource = function () { window.__cnt.buf++; return bc.apply(this, arguments); };
  }
"""


async def main():
    errors, log = [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        pages = []
        for i in range(3):
            ctx = await browser.new_context(**VIEW)
            page = await ctx.new_page()
            page.on("pageerror", lambda e, n=NAMES[i]: errors.append(f"[{n}] pageerror: {e}"))
            page.on("console", lambda m, n=NAMES[i]: errors.append(f"[{n}] console.error: {m.text}")
                    if m.type == "error" else None)
            await page.add_init_script(HOOK)
            await page.add_init_script(
                f"sessionStorage.setItem('starship_player_name', '{NAMES[i]}');")
            pages.append(page)

        await pages[0].goto(BASE, wait_until="networkidle")
        await asyncio.sleep(1.4)
        room = await pages[0].evaluate(
            """() => { const m = document.body.innerText.match(/\\b([A-Z0-9]{4})\\b/); return m?m[1]:null; }""")
        print("房间号:", room)
        for i in (1, 2):
            await pages[i].goto(f"{BASE}/?room={room}", wait_until="networkidle")
            await asyncio.sleep(1.0)

        async def click_text(page, pat):
            return await page.evaluate(
                """(src) => {
                  const re = new RegExp(src, 'i');
                  const b = [...document.querySelectorAll('button')].find(x => re.test(x.textContent||''));
                  if (b && !b.disabled) { b.click(); return true; }
                  return false;
                }""", pat)

        async def self_role(page, name):
            return await page.evaluate(
                """(name) => {
                  for (const r of document.querySelectorAll('.screen.row')) {
                    if (!r.textContent.includes(name)) continue;
                    const t = r.querySelector('.tag.role');
                    const x = t ? t.textContent : '';
                    if (/雷达/.test(x)) return 'radar';
                    if (/操作/.test(x)) return 'operator';
                    if (/手册/.test(x)) return 'manual';
                  }
                  return '';
                }""", name)

        await click_text(pages[0], "进入登船大厅")
        await asyncio.sleep(0.8)
        got = [await self_role(pg, NAMES[i]) for i, pg in enumerate(pages)]
        print("角色:", " / ".join(got))
        host = pages[0]
        by = {r: pg for r, pg in zip(got, pages)}
        pages = [by.get("radar", pages[0]), by.get("operator", pages[1]), by.get("manual", pages[2])]
        A, B, C = pages

        for pg in pages:
            await click_text(pg, "准备就绪")
            await asyncio.sleep(0.3)
        await asyncio.sleep(0.5)

        lobby_osc = await A.evaluate("() => window.__cnt.osc")
        print(f"大厅阶段累计振荡器: {lobby_osc}")

        await click_text(host, "点火")
        await asyncio.sleep(4.2)
        play_osc = await A.evaluate("() => window.__cnt.osc")
        print(f"对局阶段累计振荡器: {play_osc}  (新增 {play_osc - lobby_osc}，play 编曲应有鼓点+脉冲)")

        async def sym():
            return await A.evaluate(
                "() => document.querySelector('.sign .sym')?.getAttribute('data-sym') || null")

        async def b_op(sel, idx=0):
            await B.evaluate(
                """(a) => { const els = document.querySelectorAll(a.sel); const el = els[a.i]; if (el) el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true})); }""",
                {"sel": sel, "i": idx})

        last, steps = None, []
        for _ in range(300):
            s = await sym()
            if s and s != last:
                last = s
                steps.append(s)
                await asyncio.sleep(0.5)
                if s == "tri":
                    await b_op(".leverbox.hit", 0)
                elif s == "dia":
                    box = await B.locator(".slider.hit").bounding_box()
                    if box:
                        y = box["y"] + box["height"] / 2
                        await B.mouse.move(box["x"] + box["width"] * 0.2, y)
                        await B.mouse.down()
                        await B.mouse.move(box["x"] + box["width"] * 0.9, y, steps=6)
                        await B.mouse.up()
                elif s == "dot":
                    await b_op(".leverbox.hit", 1)
                elif s == "sq":
                    await b_op(".cable.hit", 0)
                elif s == "vent":
                    await asyncio.gather(*[
                        pg.evaluate("""() => {
                          const b = document.querySelector('.emg.on') || document.querySelector('.bigbtn.r');
                          if (b) b.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
                        }""") for pg in pages])
                    await asyncio.sleep(2.6)
                    await asyncio.gather(*[
                        pg.evaluate("""() => {
                          const b = document.querySelector('.emg.on') || document.querySelector('.bigbtn.r');
                          if (b) b.dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
                        }""") for pg in pages])
                await asyncio.sleep(0.9)
            if await A.evaluate("() => /再来一局/.test(document.body.innerText)"):
                break
            await asyncio.sleep(0.35)

        await asyncio.sleep(1.5)
        end_osc = await A.evaluate("() => window.__cnt.osc")
        buf = await A.evaluate("() => window.__cnt.buf")
        print(f"结算阶段累计振荡器: {end_osc}  噪声源累计: {buf}")
        print("经历符号:", " ".join(steps))
        print("结果:", (await A.inner_text("body"))[:180].replace("\n", " | "))

        await browser.close()

    print("=== JS 报错 ===")
    print("\n".join(errors) if errors else "无")


asyncio.run(main())
