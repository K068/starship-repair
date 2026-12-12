"""Run against the locally built game with Chromium's simulated microphone."""
import argparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--game-port", required=True, type=int)
parser.add_argument("--chromium", default="/usr/bin/chromium")
args = parser.parse_args()
base = f"http://127.0.0.1:{args.game_port}"

observe = """
window.mics = [];
window.speakers = new Map();
const connect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function(dest,...args) {
    if (this instanceof AudioBufferSourceNode && this.buffer?.sampleRate === 16000 &&
        this.buffer.length === 512 && this.buffer.getChannelData(0).some(v=>Math.abs(v)>.001)) {
        speakers.set(dest, performance.now());
    }
    return connect.call(this,dest,...args);
};
const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async options => {
    const stream = await capture(options);
    mics.push(...stream.getTracks());
    return stream;
};
window.heard = () => [...speakers.values()].filter(time => performance.now()-time < 1500).length;
"""

def press(page, name):
    page.get_by_role("button", name=name, exact=name not in ("进入大厅", "退出房间")).click()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=args.chromium,
        args=["--use-fake-device-for-media-stream"])
    pages = []
    for i in range(4):
        page = browser.new_page(permissions=["microphone"], viewport={"width":390,"height":844})
        page.set_default_timeout(12000)
        page.add_init_script(observe)
        if i in (0, 3):
            page.goto(base)
            press(page, "进入大厅")
        else:
            page.goto(base + "/?room=" + code)
        page.locator(".voice-fab").wait_for()
        if i == 0:
            code = page.evaluate("sessionStorage.getItem('starship_room_id')")
        assert page.evaluate("mics.length === 0")
        press(page, "加入语音并打开麦克风")
        page.wait_for_function("mics.length === 1")
        pages.append(page)
    a, b, c, other = pages
    for page in pages[:3]:
        page.wait_for_function("heard() === 2")
        assert page.locator(".voice-peers").inner_text() == "2"
    assert other.evaluate("speakers.size === 0")
    print("Three-way audio decoded on six inbound streams. Other room isolated.", flush=True)
    press(a, "静音")
    assert a.evaluate("!mics[0].enabled")
    b.wait_for_function("heard() === 1")
    press(a, "取消静音")
    assert a.evaluate("mics[0].enabled")
    b.wait_for_function("heard() === 2")
    press(b, "退出语音")
    b.wait_for_function("mics[0].readyState === 'ended'")
    a.wait_for_function("document.querySelector('.voice-peers')?.innerText==='1'")
    press(b, "加入语音并打开麦克风")
    for page in pages[:3]:
        page.wait_for_function("heard() === 2")
    press(c, "退出房间")
    c.wait_for_function("mics[0].readyState === 'ended'")
    a.wait_for_function("document.querySelector('.voice-peers')?.innerText==='1'")
    print("Mute, unmute, leave voice, rejoin and room exit passed.")
    c.goto(base + "/?room=" + code)
    press(c, "加入语音并打开麦克风")
    for page in pages[:3]:
        page.get_by_role("button", name="✅ 准备").click()
    a.get_by_role("button", name="点火起飞").click()
    for page in pages[:3]:
        page.locator("[data-route]").wait_for()
        page.evaluate("speakers.clear()")
        page.wait_for_function("heard() === 2")
    assert other.evaluate("speakers.size === 0")
    print("Three-way audio continued into gameplay.")
    denied = browser.new_page()
    denied.add_init_script('''navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('denied', 'NotAllowedError');
    };''')
    denied.goto(base)
    press(denied, "进入大厅")
    press(denied, "加入语音并打开麦克风")
    denied.get_by_text("无法开麦", exact=False).wait_for(timeout=4000)
    assert denied.get_by_role("button", name="加入语音并打开麦克风").is_enabled()
    denied.get_by_role("button", name="✅ 准备").click()
    print("Microphone denial leaves game controls usable.")
    browser.close()
