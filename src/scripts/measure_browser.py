"""Local 3-screen performance sample using the production build, at normal speed."""

import argparse
import json
import time

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--game-port", type=int, required=True)
parser.add_argument("--chromium", default="/usr/bin/chromium")
parser.add_argument("--seconds", type=int, default=12)
args = parser.parse_args()
base = f"http://127.0.0.1:{args.game_port}"
hooks = """
window.commits = 0;
window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true, inject() {return 1}, onCommitFiberRoot() {window.commits++},
  onCommitFiberUnmount() {}
};
"""


def metrics(session):
    data = session.send("Performance.getMetrics")
    return {m["name"]: m["value"] for m in data["metrics"]}


def frames(sample):
    def record(data):
        if isinstance(data, str) and data.startswith('42["game:state_'):
            sample.append(len(data.encode()))

    return record


def transfers(page):
    return page.evaluate(r"""() => Object.fromEntries(performance.getEntriesByType('resource')
      .filter(r=>/\.(?:js|css|woff2|wav)(?:\?|$)/.test(r.name))
      .map(r=>[new URL(r.name).pathname,r.transferSize]))""")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=args.chromium)
    screens = []
    room = ""
    result = {}
    for i in range(3):
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page.add_init_script(hooks)
        client = page.context.new_cdp_session(page)
        client.send("Performance.enable")
        updates = []
        page.on("websocket", lambda sock, sample=updates: sock.on("framereceived", frames(sample)))
        page.goto(base + ("" if i == 0 else "/?room=" + room))
        if i == 0:
            page.get_by_role("button", name="进入大厅").wait_for()
            page.evaluate("document.fonts.ready")
            page.get_by_role("button", name="进入大厅").click()
            room = page.evaluate("sessionStorage.getItem('starship_room_id')")
            page.wait_for_selector(".rolecard")
            page.wait_for_load_state("networkidle")
            result["cold"] = transfers(page)
            page.reload()
            page.get_by_role("button", name="✅ 准备").wait_for()
            page.evaluate("document.fonts.ready")
            page.wait_for_load_state("networkidle")
            result["warm"] = transfers(page)
        page.get_by_role("button", name="✅ 准备").click()
        role = page.locator(".frame").get_attribute("data-role")
        screens.append((role, page, client, updates))
    screens[0][1].get_by_role("button", name="点火起飞").click()
    for _, p, _, _ in screens:
        p.locator("[data-route]").wait_for()
    start = {}
    for role, p, c, updates in screens:
        start[role] = metrics(c)
        p.evaluate("window.commits=0")
        updates.clear()
    now = time.monotonic()
    page.wait_for_timeout(args.seconds * 1000)
    result["duration"] = round(time.monotonic() - now, 2)
    result["screens"] = {}
    for role, p, c, updates in screens:
        stats = metrics(c)
        sample = {
            k: round((stats[k] - start[role][k]) * 1000, 2)
            for k in ["ScriptDuration", "TaskDuration", "LayoutDuration", "RecalcStyleDuration"]
        }
        sample.update(commits=p.evaluate("window.commits"), frames=len(updates), bytes=sum(updates))
        result["screens"][role] = sample
    assert len(result["screens"]) == 3
    print(json.dumps(result, ensure_ascii=False))
    browser.close()
