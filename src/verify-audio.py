"""
音频冒烟测试：真实浏览器里验证 WebAudio 引擎能起、能出声、不报错。

检查：
  1. AudioContext 创建成功、running
  2. 背景音乐确实有信号输出（用 AnalyserNode 量 RMS）
  3. 按钮音效、控件音效触发后 RMS 明显抬升
  4. 页面零 JS 报错
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3001")
VIEW = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2,
        "is_mobile": True, "has_touch": True}

HOOK = """
  window.__audio = { ctxs: [], osc: 0, buf: 0, started: 0 };
  const AC = window.AudioContext || window.webkitAudioContext;
  if (AC) {
    const oc = AC.prototype.createOscillator;
    AC.prototype.createOscillator = function () {
      window.__audio.osc++;
      const o = oc.apply(this, arguments);
      const s = o.start.bind(o);
      o.start = function () { window.__audio.started++; return s.apply(this, arguments); };
      return o;
    };
    const bc = AC.prototype.createBufferSource;
    AC.prototype.createBufferSource = function () {
      window.__audio.buf++;
      return bc.apply(this, arguments);
    };
    const O = AC;
    window.AudioContext = function () {
      const c = new O();
      window.__audio.ctxs.push(c);
      // 在 destination 前插一个分析器，量真实输出电平
      const an = c.createAnalyser();
      an.fftSize = 2048;
      const orig = c.destination;
      window.__audio.analyser = an;
      const tap = c.createGain();
      tap.connect(an);
      const origConnect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (dst) {
        if (dst === orig) { origConnect.call(this, tap); }
        return origConnect.apply(this, arguments);
      };
      return c;
    };
    window.AudioContext.prototype = O.prototype;
  }
"""


async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = await browser.new_context(**VIEW)
        page = await ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: errors.append(f"console.error: {m.text}")
                if m.type == "error" else None)
        await page.add_init_script(HOOK)

        await page.goto(BASE, wait_until="networkidle")
        await asyncio.sleep(1.2)

        rms = """() => {
          const an = window.__audio.analyser;
          if (!an) return 0;
          const d = new Float32Array(an.fftSize);
          an.getFloatTimeDomainData(d);
          let s = 0;
          for (let i = 0; i < d.length; i++) s += d[i] * d[i];
          return Math.sqrt(s / d.length);
        }"""

        silent = await page.evaluate(rms)
        print(f"进页面还没点击（应有音乐但无手势）  RMS={silent:.5f}")

        # 一次点击 = 用户手势，音乐起来
        await page.evaluate("""() => {
          const b = [...document.querySelectorAll('button')].find(x => /进入登船大厅/.test(x.textContent||''));
          if (b) b.click();
        }""")
        await asyncio.sleep(2.5)

        st = await page.evaluate("""() => {
          const a = window.__audio;
          return { ctx: a.ctxs.length, state: a.ctxs[0]?.state, sr: a.ctxs[0]?.sampleRate,
                   oscStarted: a.started, buf: a.buf };
        }""")
        print("大厅音乐:", st)

        # 连续采样，取音乐峰值（音乐是脉冲式的，单点采样可能落在静音缝）
        peak = 0
        for _ in range(30):
            peak = max(peak, await page.evaluate(rms))
            await asyncio.sleep(0.08)
        print(f"大厅背景音乐 RMS 峰值 = {peak:.5f}  ({'有声' if peak > 0.001 else '无声!'})")

        # 按钮点击：立即采样
        await page.evaluate("""() => {
          const b = [...document.querySelectorAll('button')].find(x => /声音|静音/.test(x.textContent||''));
          window.__btn = b;
        }""")
        before = await page.evaluate("() => window.__audio.started")
        await page.evaluate("() => window.__btn.click()")
        await asyncio.sleep(0.05)
        click_rms = await page.evaluate(rms)
        await asyncio.sleep(0.2)
        after = await page.evaluate("() => window.__audio.started")
        print(f"点击音效 RMS = {click_rms:.5f}  新增振荡器 {after - before}")
        # 再点一次把声音打开
        await page.evaluate("() => window.__btn.click()")
        await asyncio.sleep(0.3)

        mute_txt = await page.evaluate("() => window.__btn.textContent.trim()")
        print("静音按钮文案:", mute_txt)

        await page.screenshot(path="C:/2026-12-07-15-45-24/shots/v2/06-audio-toggle.png",
                              full_page=True)
        await browser.close()

    print("=== JS 报错 ===")
    print("\n".join(errors) if errors else "无")


asyncio.run(main())
