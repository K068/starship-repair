"""仅针对本机测试实例。详见 README.md。"""
import argparse
import json
import re
import time
import unittest

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description="对本地构建运行浏览器回归用例，至少指定一个端口。")
parser.add_argument("--game-port", type=int)
parser.add_argument("--chromium", help="可选的 Chromium 可执行文件路径")
args = parser.parse_args()
if not args.game_port:
    parser.error("请指定 --game-port")

def button(p, pattern):
    return p.get_by_role("button", name=re.compile(pattern))

def text(p):
    return p.locator("body").inner_text()

class BrowserTest(unittest.TestCase):
    def page(self, width=390):
        context = chromium.new_context(
            viewport={"width": width, "height": 844 if width < 768 else 960},
            is_mobile=width < 768, has_touch=width < 768,
            locale="zh-CN", timezone_id="Asia/Shanghai",
        )
        self.addCleanup(context.close)
        context.set_default_timeout(5200)
        context.route("**/*", lambda route: route.continue_()
                      if route.request.url.startswith((self.base + "/", "data:", "blob:"))
                      else route.abort())
        return context.new_page()

@unittest.skipUnless(args.game_port, "未选星际破船抢修队")
class Repair(BrowserTest):
    base = "http://127.0.0.1:" + str(args.game_port)

    def host(self):
        p = self.page()
        p.goto(self.base)
        button(p,"进入大厅").click()
        button(p,"✅ 准备").wait_for()
        return p, p.evaluate("sessionStorage.getItem('starship_room_id')")

    def test_tutorial(self):
        host, code = self.host()
        pages = [host, self.page(), self.page()]
        for page in pages[1:]:
            page.goto(self.base + "/?room=" + code)
            button(page, "✅ 准备").wait_for()
        crew = {p.locator(".frame").get_attribute("data-role"): p for p in pages}
        a, b, c = crew["radar"], crew["operator"], crew["manual"]
        button(host, "^疯狂$").click()
        for p in pages:
            p.get_by_text("最多 3 处故障").wait_for()
        button(host, "新手练习").click()
        button(a, "通报橙色圆形").click(delay=1150)
        button(c, "紫色方形").click()
        c.get_by_role("status").filter(has_text="再看一眼").wait_for()
        button(c, "橙色圆形").click()
        button(b, "红色按键").click()
        button(a, "播报密钥").click()
        for index, color in enumerate("蓝绿红黄"):
            b.get_by_text(f"第 {index+1} / 4 个颜色").wait_for()
            button(b, color+"色按键").click()
        for p in pages:
            button(p, "按住点火").focus()
            p.keyboard.down("Space")
        for p in pages:
            button(p, "完成练习").wait_for()
            p.keyboard.up("Space")
        button(host, "完成练习").click()
        for p in pages:
            button(p, "✅ 准备").wait_for()
            self.assertIn("最多 3 处故障", text(p))

    def test_solo_training(self):
        p, _ = self.host()
        button(p, "^新手$").click()
        button(p, "新手练习").click()
        button(p, "全队跳过").click()
        self.assertIn("最多 1 处故障", p.get_by_text("最多 1 处故障").inner_text())
        seat = p.locator('.rolecard[data-role="manual"]')
        if seat.is_enabled():
            seat.click()
        button(p, "新手练习").click()
        button(p, "橙色圆形").click()
        p.get_by_role("button", name="按住点火 · 2/3").click(delay=2500, timeout=16000)
        button(p, "完成练习").click()
        self.assertTrue(button(p, "加 AI").is_enabled())

    def test_quick(self):
        p, _ = self.host()
        button(p, "^新手$").click()
        for _ in range(2):
            button(p, "加 AI").click()
            p.wait_for_timeout(200)
        role = p.locator(".frame").get_attribute("data-role")
        button(p, "✅ 准备").click()
        button(p, "点火起飞").click()
        p.get_by_text("航行高光").wait_for(timeout=150000)
        self.assertIn("团队默契度", text(p))
        button(p, "换岗快速开局").click()
        p.get_by_text("90 秒 · 四幕").wait_for()
        self.assertNotEqual(role, p.locator(".frame").get_attribute("data-role"))

    def test_audio_mix(self):
        p, _ = self.host()
        p.get_by_text("音量设置", exact=True).click()
        p.get_by_label("配乐音量").press("Home")
        p.get_by_label("音效音量").press("ArrowLeft")
        buses = "window.__audioDebug.debugBuses()"
        p.wait_for_function(f"{buses}.bgm.gain.value < .001 && Math.abs({buses}.sfx.gain.value - .2755) < .001")
        self.assertFalse(p.evaluate("window.__audioDebug.state().scheduling"))
        p.evaluate("window.__audioDebug.setBgmMode('play',4,25,'IGNITION')")
        p.wait_for_timeout(250)
        self.assertLess(p.evaluate(f"{buses}.bgm.gain.value"), .001)
        p.reload()
        p.get_by_text("音量设置", exact=True).click()
        self.assertEqual(p.get_by_label("配乐音量").input_value(), "0")
        self.assertEqual(p.get_by_label("音效音量").input_value(), "95")
        button(p, "恢复默认").click()
        p.wait_for_function(f"Math.abs({buses}.bgm.gain.value - .115) < .001 && Math.abs({buses}.sfx.gain.value - .29) < .001")
        self.assertTrue(p.evaluate("window.__audioDebug.state().scheduling"))
        button(p, "试听音效").click()

    def test_music(self):
        """Music follows the act, survives mute and backs off during emergencies."""
        p, _ = self.host()
        state = "window.__audioDebug.state()"
        self.assertEqual(p.evaluate(state)["scene"], "lobby")
        for act in range(1, 5):
            p.evaluate("act => window.__audioDebug.setBgmMode('play', act, 80)", act)
            self.assertEqual(p.evaluate(state)["scene"], f"act{act}")
        for hp, low in [(30, True), (34, True), (36, False)]:
            p.evaluate("hp => window.__audioDebug.setBgmMode('play', 4, hp)", hp)
            self.assertEqual(p.evaluate(state)["danger"], low)
        p.evaluate("window.__audioDebug.setBgmMode('play',4,25,'IGNITION')")
        button(p, "🔊 声音").click()
        p.wait_for_function("window.__audioDebug.debugBuses().master.gain.value < .01")
        self.assertFalse(p.evaluate(state)["scheduling"])
        button(p, "🔇 静音").click()
        self.assertTrue(p.evaluate(state)["scheduling"])
        p.wait_for_function("window.__audioDebug.debugBuses().master.gain.value > .99")
        self.assertEqual(p.evaluate(state)["scene"], "warp")
        self.assertTrue(p.evaluate(state)["emergency"])

    def test_route_relay(self):
        """Three distinct seats relay one signal, with only the current seat able to act."""
        host, code = self.host()
        pages = [host, self.page(), self.page()]
        for page in pages[1:]:
            page.goto(self.base + "/?room=" + code)
            button(page, "✅ 准备").wait_for()
        for page in pages:
            button(page, "✅ 准备").click()
        button(host, "点火起飞").click()
        for p in pages:
            p.locator("[data-route]").wait_for(timeout=10000)
        used = set()
        for step in range(3):
            for p in pages:
                p.locator("[data-route]").get_by_text(f"{step}/3").wait_for()
            acting = [p for p in pages if p.locator("[data-route] .relay-game").count()]
            self.assertEqual(len(acting), 1)
            p = acting[0]
            used.add(p)
            game = p.locator(".relay-game")
            role = game.get_attribute("data-station")
            signal = re.search("「(.)」", game.inner_text()).group(1)
            svg = game.locator("svg")
            inputs = [t.split("→")[0].strip() for t in svg.locator("text").all_text_contents()]
            target = inputs.index(signal)
            def move(x, y, steps=1, svg=svg, p=p):
                point = svg.evaluate("""(svg, xy) => {
                    const p = new DOMPoint(...xy).matrixTransform(svg.getScreenCTM())
                    return [p.x, p.y]
                }""", [x, y])
                p.mouse.move(*point, steps=steps)
            if role == "operator":
                move(150, 94)
                dest = ([52,150,248][target], 44)
            elif role == "manual":
                move(150, 61)
                dest = (150, 61 + (target-1)*32)
            else:
                move(150, 102)
                dest = [(83,59),(150,24),(217,59)][target]
            p.mouse.down()
            move(*dest, steps=4)
            p.mouse.up()
            if role != "operator":
                button(game, signal + " →").click()
        self.assertEqual(len(used), 3)
        for p in pages:
            p.locator("[data-route=complete]").wait_for()

    def test_three_roles(self):
        """三端开局、雷达长按通报、手册翻页与注塑控制台。"""
        host, code = self.host()
        pages = [host, self.page(), self.page()]
        for p in pages[1:]:
            p.goto(self.base + "/?room=" + code)
            button(p, "✅ 准备").wait_for()
        for p in pages:
            button(p, "✅ 准备").click()
        crew = {p.locator(".frame").get_attribute("data-role"): p for p in pages}
        button(host, "点火起飞").click()
        a, b, c = crew["radar"], crew["operator"], crew["manual"]
        report = a.get_by_text("📡 按住通报", exact=True).first
        report.wait_for(timeout=12000)
        report.click(delay=1100)
        a.get_by_text("📡 已通报", exact=True).first.wait_for()
        self.assertEqual(b.locator("button.keycap").count(), 4)
        self.assertEqual(b.locator(".keycap").all_text_contents(), [""] * 4)
        self.assertEqual(b.locator(".keycap .pilot").count(), 4)
        self.assertEqual(b.locator(".safety-key,.patch-key").count(), 0)
        self.assertEqual(b.locator(".togglekey").count(), 2)
        self.assertEqual(b.locator(".valvekey").count(), 2)
        button(c, "电路舱").click()
        self.assertGreater(c.locator(".manual-rule").count(), 0)
        self.assertEqual(button(c, "电路舱").get_attribute("aria-pressed"), "true")
        knob = b.locator(".kknob2").first
        b.locator(".vhalf.right").first.click()
        self.assertIn("45deg", knob.get_attribute("style"))
        b.locator(".vhalf.left").first.click()
        self.assertIn("rotate(0deg)", knob.get_attribute("style"))
        b.locator(".thalf.up").first.click()
        b.locator('.thalf.up[aria-pressed="true"]').first.wait_for()
        cdp = b.context.new_cdp_session(b)
        cdp.send("Network.enable")
        sent = []
        cdp.on("Network.webSocketFrameSent", lambda e: sent.append(e["response"]["payloadData"]))
        keys = b.locator("button.keycap")
        keys.first.click()
        keys.nth(1).dblclick(delay=30)
        for direction in ["up", "down"]:
            switch = b.locator(".togglekey").nth(1).locator(".thalf." + direction)
            switch.tap()
            b.locator(".togglekey").nth(1).locator(f'.thalf.{direction}[aria-pressed="true"]').wait_for()
        b.wait_for_timeout(120)
        actions = [re.search(r'"actionType":"(\w+)"', msg).group(1)
                   for msg in sent if "game:operate_control" in msg]
        self.assertEqual(actions, ["tap", "tap", "tap", "toggle_on", "toggle_off"])
        for p in pages:
            self.assertFalse(button(p, "退出房间").is_enabled())

    def test_join(self):
        """对照组 · 另一名玩家可加入有效房间"""
        _host, code = self.host()
        q = self.page()
        q.goto(self.base + "/?room=" + code)
        button(q,"✅ 准备").wait_for()
        self.assertIn(code, text(q))

    def test_wrong_code(self):
        """G02 错误房号提示消失后仍有操作入口"""
        p = self.page()
        p.goto(self.base + "/?room=0000")
        p.wait_for_timeout(750)
        if button(p,"关闭").is_visible():
            button(p,"关闭").click()
        p.wait_for_timeout(1000)
        button(p, "返回首页").click()
        button(p, "手动输入房间号").click()
        _, code = self.host()
        p.get_by_placeholder("4 位房间号").fill(code)
        button(p, "^加入$").click()
        button(p, "✅ 准备").wait_for()
        self.assertIn(code, text(p))

    def test_stale_session(self):
        """刷新后存档房间已失效，也能重新建房。"""
        p, _ = self.host()
        p.evaluate("sessionStorage.setItem('starship_room_id', '0000')")
        p.reload()
        button(p, "返回首页").click()
        button(p, "进入大厅").wait_for()
        self.assertNotEqual(p.evaluate("sessionStorage.getItem('starship_room_id')"), "0000")

    def test_leave_and_recreate(self):
        p, code = self.host()
        button(p, "退出房间").click()
        button(p, "进入大厅").wait_for()
        self.assertNotEqual(p.evaluate("sessionStorage.getItem('starship_room_id')"), code)

    def test_return(self):
        """G02 单人加两名机器人，结算后回到可操作页面"""
        p, _ = self.host()
        for _ in range(2):
            button(p, "加 AI").click()
            p.wait_for_timeout(200)
        button(p,"✅ 准备").click()
        button(p,"点火起飞").click()
        button(p,"返回大厅").wait_for(timeout=150000)
        button(p,"返回大厅").click()
        p.wait_for_timeout(1200)
        button(p, "进入大厅").wait_for()

    def test_offline(self):
        """G04 已准备的真人离线后不能开局"""
        p, code = self.host()
        q = self.page()
        q.goto(self.base + "/?room=" + code)
        button(q,"✅ 准备").click()
        button(q,"取消准备").wait_for()
        q.close()
        p.wait_for_timeout(600)
        button(p,"加 AI").click()
        button(p,"✅ 准备").click()
        p.wait_for_timeout(300)
        self.assertFalse(button(p,"点火起飞").is_enabled())

    def test_victory(self):
        """三台手机走完一局。只读取三端各自收到的内容，所有动作都点击实际控件。"""
        pages = [self.page() for _ in range(3)]
        views = {}
        code = ""
        def receive(page, data):
            if not isinstance(data, str) or not data.startswith('42['):
                return
            event, payload = json.loads(data[2:])
            if event == "game:state_update":
                views[page] = payload["state"]
            elif event == "game:state_patch":
                self.assertEqual(views[page]["stateVersion"], payload["baseVersion"])
                views[page].update(payload["changes"])

        for i, p in enumerate(pages):
            p.on("websocket", lambda ws, page=p: ws.on("framereceived", lambda data: receive(page, data)))
            p.goto(self.base if i == 0 else self.base + "/?room=" + code)
            if i == 0:
                button(p, "进入大厅").click()
                button(p, "^新手$").click()
                code = p.evaluate("sessionStorage.getItem('starship_room_id')")
            button(p, "✅ 准备").click()
        crew = {views[p]["selfRole"]: p for p in pages}
        radar, operator, manual = (crew[role] for role in ("radar", "operator", "manual"))
        button(pages[0], "点火起飞").click()
        radar.locator("[data-route]").wait_for(timeout=10000)
        colors = {"red": "红色", "green": "绿色", "yellow": "黄色", "blue": "蓝色"}
        labels = {"tap": "按键", "double_tap": "按键", "toggle_on": "开关：拨到开",
                  "toggle_off": "开关：拨到关", "rotate_cw": "旋钮：顺时针转", "rotate_ccw": "旋钮：逆时针转"}
        solved = set()
        until = time.monotonic() + 125
        while time.monotonic() < until:
            radar.wait_for_timeout(85)
            a = views[radar]
            if a["phase"] == "RESULT":
                break
            event = a["emergency"]
            if event:
                if event["kind"] == "HOLD":
                    button(crew[event["targetRole"]], "按住应急阀").click(delay=2200)
                elif event["kind"] == "TAPS":
                    button(crew[event["targetRole"]], "连点抢修").click()
                elif event["stage"] == "code":
                    holder = crew[event["holderRole"]]
                    receiver = crew[event["entererRole"]]
                    if not event["codeAnnounced"]:
                        button(holder, "传达口令").click()
                    else:
                        keys = views[holder]["emergency"]["code"]
                        label = colors[keys[len(event["entered"])]]
                        receiver.get_by_role("button", name=label, exact=True).click()
                else:
                    for p in pages:
                        target = button(p, "按住点火")
                        target.hover()
                        p.mouse.down()
                    radar.get_by_text("航行高光").wait_for(timeout=10000)
                    for p in pages:
                        p.mouse.up()
                    break
                continue
            if a["radarNoiseLevel"]:
                button(radar, "去噪（干扰").click()
                continue
            if not a["activeCrises"]:
                continue
            crisis = a["activeCrises"][0]
            if crisis["kind"] == "calibration":
                cal = crisis["calibration"]
                if not cal["inZone"]:
                    button(operator, "调低" if cal["currentValue"] > cal["targetMax"] else "调高").click()
                continue
            key = (crisis["crisisId"], crisis["currentStepIndex"])
            if key in solved:
                continue
            rule = next(rule for rule in views[manual]["manualRules"] if rule["visualCue"] == crisis["visualCue"])
            alt = crisis.get("branch", {}).get("branch") == "alternate"
            steps = rule["condition"]["altSteps"] if alt else rule["steps"]
            step = steps[crisis["currentStepIndex"]]
            action = step["actionType"]
            target = button(operator, colors[step["color"]] + labels[action])
            if action == "double_tap":
                target.dblclick(delay=40)
            else:
                target.click()
            solved.add(key)
        self.assertTrue(solved)
        for p in pages:
            p.get_by_text("航行高光").wait_for()
            self.assertTrue(views[p]["result"]["victory"], views[p]["result"]["reason"])
            self.assertEqual(views[p]["actionLogs"][-1]["type"], "GAME_END")

    def test_patch_recovery(self):
        """丢包、连接告警、补发、AI 临时接管和同一座位重连。"""
        host, code = self.host()
        guest = self.page(width=360)
        guest.add_init_script(r"""
            window.recovery = {drop:false, requests:0, full:0, patches:0};
            window.WebSocket = class Observed extends WebSocket {
                constructor(...args) {
                    super(...args);
                    recovery.socket = this;
                    this.addEventListener('message', e => {
                        if (typeof e.data !== 'string' || !e.data.startsWith('42[')) return;
                        const [event, payload] = JSON.parse(e.data.slice(2));
                        if (event === 'game:state_patch') {
                            if (recovery.drop) return e.stopImmediatePropagation();
                            recovery.patches++;
                        }
                        if (event === 'game:state_update' && payload.state.phase === 'PLAYING') {
                            recovery.full++;
                            recovery.seat = payload.state.selfClientId;
                            recovery.role = payload.state.selfRole;
                            recovery.roster = payload.state.players;
                        }
                    });
                }
                send(data) {
                    if (typeof data === 'string' && data.includes('game:state_resync')) recovery.requests++;
                    return super.send(data);
                }
            };
        """)
        guest.goto(self.base + "/?room=" + code)
        button(guest, "✅ 准备").click()
        button(host, "加 AI").click()
        button(host, "✅ 准备").click()
        button(host, "点火起飞").click()
        guest.wait_for_function("recovery.full === 1 && recovery.patches > 2", timeout=12000)
        seat = guest.evaluate("[recovery.seat, recovery.role]")
        guest.evaluate("recovery.drop = true")
        guest.get_by_text("连接不稳定", exact=True).wait_for()
        guest.evaluate("recovery.drop = false")
        guest.wait_for_function("recovery.requests === 1 && recovery.full === 2")
        guest.get_by_text("连接不稳定", exact=True).wait_for(state="hidden")
        self.assertEqual(guest.evaluate("[recovery.seat, recovery.role]"), seat)
        guest.context.set_offline(True)
        guest.evaluate("recovery.socket.close()")
        guest.get_by_text("正在重连", exact=True).wait_for()
        guest.wait_for_timeout(3400)
        guest.context.set_offline(False)
        guest.wait_for_function("recovery.full === 3", timeout=12000)
        guest.get_by_text("正在重连", exact=True).wait_for(state="hidden")
        self.assertEqual(guest.evaluate("[recovery.seat, recovery.role]"), seat)
        self.assertTrue(guest.evaluate("""recovery.roster.length === 3 &&
            recovery.roster.every(p => p.isConnected) && recovery.roster.filter(p => p.isBot).length===1"""))
        guest.evaluate("recovery.patches = 0")
        guest.wait_for_function("recovery.patches > 1")
        self.assertEqual(guest.evaluate("recovery.requests"), 1)

    def test_delayed_lan(self):
        """G07 延迟返回地址后入房链接无需点击就能更新"""
        p = self.page()
        pending = []
        p.route("**/lanips", lambda route: pending.append(route))
        p.goto(self.base,wait_until="domcontentloaded")
        p.wait_for_timeout(650)
        self.assertTrue(pending)
        pending[0].fulfill(status=200, json={"ips":["192.0.2.35"],"public":False})
        p.wait_for_timeout(1600)
        self.assertIn("192.0.2.35", text(p))

if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(headless=True, executable_path=args.chromium)
        try:
            suite = unittest.TestSuite()
            if args.game_port:
                suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(Repair))
            result = unittest.TextTestRunner(verbosity=2).run(suite)
        finally:
            chromium.close()
    raise SystemExit(0 if result.wasSuccessful() else 1)
