"""
音频电平测试（分总线隔离测量）。

音乐和音效各挂一个 AnalyserNode，分别量，避开「混在一起互相干扰」的测量误差。
判据：音效瞬态峰值要明显高于音乐稳态峰值。
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:3001")
VIEW = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2,
        "is_mobile": True, "has_touch": True}


async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = await browser.new_context(**VIEW)
        page = await ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: errors.append(f"console.error: {m.text}")
                if m.type == "error" else None)

        await page.goto(BASE, wait_until="networkidle")
        await asyncio.sleep(1.2)
        await page.evaluate("""() => {
          const b = [...document.querySelectorAll('button')].find(x => /进入登船大厅/.test(x.textContent||''));
          if (b) b.click();
        }""")
        await asyncio.sleep(2.5)

        # 给两条总线各挂一个分析器
        await page.evaluate("""() => {
          const d = window.__audioDebug;
          if (!d) { window.__probe = { err: 'no debug hook' }; return; }
          const b = d.debugBuses();
          if (!b) { window.__probe = { err: 'no buses' }; return; }
          const c = b.master.context;
          const mk = () => { const a = c.createAnalyser(); a.fftSize = 1024; return a; };
          const bgmAn = mk(), sfxAn = mk();
          b.bgm.connect(bgmAn);
          b.sfx.connect(sfxAn);
          window.__probe = { bgmAn, sfxAn, c };
        }""")

        err = await page.evaluate("() => window.__probe.err || null")
        if err:
            print("❌", err)
            await browser.close()
            return

        # 音乐稳态：1.5 秒内连续采样
        bgm = await page.evaluate("""async () => {
          const an = window.__probe.bgmAn;
          const d = new Float32Array(an.fftSize);
          let rmsMax = 0, pk = 0;
          for (let i = 0; i < 75; i++) {
            an.getFloatTimeDomainData(d);
            let s = 0;
            for (let j = 0; j < d.length; j++) { s += d[j]*d[j]; pk = Math.max(pk, Math.abs(d[j])); }
            rmsMax = Math.max(rmsMax, Math.sqrt(s / d.length));
            await new Promise(r => setTimeout(r, 20));
          }
          return { rms: rmsMax, pk };
        }""")
        print(f"背景音乐   RMS={bgm['rms']:.5f}  峰值={bgm['pk']:.5f}")

        # 各类音效的瞬态峰值（逐个触发，各自量）
        types = ["ui", "uiBack", "ready", "ignite", "lever", "sliderCommit",
                 "cable", "power", "emgDown", "emgUp", "flip"]
        print("\n音效瞬态（sfx 总线峰值）：")
        rows = []
        for t in types:
            r = await page.evaluate("""async (type) => {
              const { sfxAn } = window.__probe;
              const d = new Float32Array(sfxAn.fftSize);
              const read = () => {
                sfxAn.getFloatTimeDomainData(d);
                let s = 0, pk = 0;
                for (let i = 0; i < d.length; i++) { s += d[i]*d[i]; pk = Math.max(pk, Math.abs(d[i])); }
                return { rms: Math.sqrt(s / d.length), pk };
              };
              window.__audioDebug.playLocal(type);
              let best = { rms: 0, pk: 0 };
              for (let i = 0; i < 10; i++) {
                const v = read();
                if (v.pk > best.pk) best = v;
                await new Promise(r => setTimeout(r, 5));
              }
              await new Promise(r => setTimeout(r, 700));  // 等尾巴收干净
              return best;
            }""", t)
            rows.append((t, r))
            print(f"  {t:14s} RMS={r['rms']:.5f}  峰值={r['pk']:.5f}")

        ui_pk = dict(rows)["ui"]["pk"]
        print(f"\n普通按钮音 / 音乐峰值 = {ui_pk / bgm['pk']:.2f}x")
        lever_pk = dict(rows)["lever"]["pk"]
        print(f"扳阀门音 / 音乐峰值   = {lever_pk / bgm['pk']:.2f}x")

        await browser.close()

    print("\n=== JS 报错 ===")
    print("\n".join(errors) if errors else "无")


asyncio.run(main())
