"""Kamihime R (Nutaku) API sniffer.

Launches a persistent Chromium profile, opens the Nutaku play page, and records
every non-asset network request/response (all frames + websockets) to JSONL.

Usage:
    python api_sniffer.py            # normal run, log in manually in the window
    python api_sniffer.py --headless # not recommended (login/captcha)

Stop with Ctrl+C; the profile dir keeps the session so next run skips login.
"""

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

# Repo root. Every path below is anchored to it rather than to this file's
# folder or to the shell's working directory, so a bot runs the same from
# anywhere.
ROOT = Path(__file__).resolve().parents[2]
PROFILE_DIR = ROOT / ".sniff-profile"
OUT_DIR = ROOT / "api_dumps"
PLAY_URL = "https://www.nutaku.net/games/kamihime-r/play/"

# assets we never care about
ASSET_RE = re.compile(
    r"\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|css|mp3|mp4|m4a|ogg|wav|atlas|plist)(\?|$)",
    re.I,
)
# hosts worth keeping even if extension looks odd
API_HINT_RE = re.compile(r"(/v\d+/|/api/|\.json(\?|$)|graphql)", re.I)
NOISE_HOST_RE = re.compile(
    r"(google-analytics|googletagmanager|doubleclick|facebook|adservice|"
    r"scorecardresearch|hotjar|sentry|cloudflareinsights|newrelic)",
    re.I,
)

MAX_BODY = 200_000  # chars kept per body


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def interesting(url: str) -> bool:
    if url.startswith(("data:", "blob:")):
        return False
    if NOISE_HOST_RE.search(url):
        return False
    if ASSET_RE.search(url) and not API_HINT_RE.search(url):
        return False
    return True


class Recorder:
    def __init__(self, path: Path):
        self.fh = path.open("a", encoding="utf-8")
        self.n = 0

    def write(self, kind: str, data: dict):
        rec = {"t": now(), "kind": kind, **data}
        self.fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.fh.flush()
        self.n += 1

    def close(self):
        self.fh.close()


# JS injected into every frame before page scripts: mirrors XHR/fetch/WS at the
# JS layer (catches request bodies the CDP layer sometimes drops) and exposes
# window.__apiLog for live poking from the console.
INIT_JS = r"""
(() => {
  if (window.__apiHooked) return;
  window.__apiHooked = true;
  window.__apiLog = [];
  const push = (e) => {
    e.t = Date.now();
    window.__apiLog.push(e);
    if (window.__apiLog.length > 3000) window.__apiLog.shift();
    try { window.__sniff && window.__sniff(e); } catch (_) {}
  };

  const of = window.fetch;
  window.fetch = function (...a) {
    const req = a[0] instanceof Request ? a[0] : null;
    const url = req ? req.url : String(a[0]);
    const init = a[1] || {};
    push({ src: "fetch", url, method: (req && req.method) || init.method || "GET",
           body: init.body ? String(init.body).slice(0, 20000) : null });
    return of.apply(this, a);
  };

  const oo = XMLHttpRequest.prototype.open;
  const os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...r) {
    this.__m = m; this.__u = u; return oo.call(this, m, u, ...r);
  };
  XMLHttpRequest.prototype.send = function (b) {
    push({ src: "xhr", url: this.__u, method: this.__m,
           body: b ? String(b).slice(0, 20000) : null });
    return os.call(this, b);
  };

  const OW = window.WebSocket;
  window.WebSocket = function (u, p) {
    const ws = p ? new OW(u, p) : new OW(u);
    push({ src: "ws-open", url: String(u) });
    const osend = ws.send.bind(ws);
    ws.send = (d) => { push({ src: "ws-send", url: String(u), body: String(d).slice(0, 8000) }); return osend(d); };
    ws.addEventListener("message", (e) => push({ src: "ws-recv", url: String(u), body: String(e.data).slice(0, 8000) }));
    return ws;
  };
  window.WebSocket.prototype = OW.prototype;
})();
"""



CMD_FILE = ROOT / ".sniff-cmd.js"
OUT_FILE = ROOT / ".sniff-out.json"


GAME_FRAME_TEST = "typeof kh !== 'undefined' && typeof kh.createInstance === 'function'"


def game_frame(page):
    """The cocos game frame, not the Nutaku wrapper.

    front/nutaku_main_pc.html sits on the same host and also defines a `kh`,
    but without createInstance -- matching on host alone picks it and every
    call fails with "kh.createInstance is not a function".
    """
    for f in page.frames:
        try:
            if f.evaluate(GAME_FRAME_TEST):
                return f
        except Exception:
            continue
    for f in page.frames:
        if "nkh.dmmgames.com" in (f.url or ""):
            return f
    return page.main_frame


def pump_control(page, rec):
    """If .sniff-cmd.js exists, eval its contents in the game frame, write
    the result to .sniff-out.json, and delete the command file."""
    if not CMD_FILE.exists():
        return
    try:
        code = CMD_FILE.read_text(encoding="utf-8")
    except Exception:
        return
    try:
        CMD_FILE.unlink()
    except Exception:
        pass
    res = {"t": now(), "code": code}
    try:
        f = game_frame(page)
        res["frame"] = f.url
        res["result"] = f.evaluate(f"(() => {{ {code} }})()")
        res["ok"] = True
    except Exception as e:
        res["ok"] = False
        res["error"] = f"{type(e).__name__}: {e}"
    OUT_FILE.write_text(json.dumps(res, default=str, indent=1), encoding="utf-8")
    rec.write("control", res)
    print(f"[ctrl] {'ok' if res.get('ok') else 'ERR'} {str(res.get('result') or res.get('error'))[:200]}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--headless", action="store_true")
    ap.add_argument("--minutes", type=float, default=180.0)
    ap.add_argument("--tag", default="")
    args = ap.parse_args()

    OUT_DIR.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out = OUT_DIR / f"net-{stamp}{('-' + args.tag) if args.tag else ''}.jsonl"
    rec = Recorder(out)
    print(f"[sniffer] log -> {out}", flush=True)

    with sync_playwright() as p:
        launch = dict(
            user_data_dir=str(PROFILE_DIR),
            headless=args.headless,
            viewport={"width": 1440, "height": 900},
            args=["--disable-blink-features=AutomationControlled", "--start-maximized",
                  "--remote-debugging-port=9333"],
        )
        try:
            ctx = p.chromium.launch_persistent_context(channel="chrome", **launch)
        except Exception:
            ctx = p.chromium.launch_persistent_context(**launch)

        ctx.add_init_script(INIT_JS)
        helper = ROOT / "userscripts" / "kamihime_reload.user.js"
        if helper.exists():
            ctx.add_init_script(helper.read_text(encoding="utf-8"))

        def on_request(req):
            if not interesting(req.url):
                return
            try:
                post = req.post_data
            except Exception:
                post = None
            rec.write("request", {
                "method": req.method, "url": req.url,
                "rtype": req.resource_type,
                "frame": (req.frame.url if req.frame else None),
                "headers": dict(req.headers),
                "post": (post[:MAX_BODY] if post else None),
            })

        def on_response(resp):
            url = resp.url
            if not interesting(url):
                return
            body = None
            ct = (resp.headers or {}).get("content-type", "")
            if "json" in ct or "text" in ct or "javascript" in ct:
                try:
                    body = resp.text()[:MAX_BODY]
                except Exception:
                    body = None
            rec.write("response", {
                "status": resp.status, "method": resp.request.method, "url": url,
                "ctype": ct, "headers": dict(resp.headers or {}), "body": body,
            })
            if API_HINT_RE.search(url):
                print(f"  {resp.status} {resp.request.method} {url[:160]}", flush=True)

        def on_ws(ws):
            rec.write("ws-open", {"url": ws.url})
            print(f"  [WS] {ws.url}", flush=True)
            ws.on("framesent", lambda pl: rec.write("ws-send", {"url": ws.url, "body": str(pl)[:MAX_BODY]}))
            ws.on("framereceived", lambda pl: rec.write("ws-recv", {"url": ws.url, "body": str(pl)[:MAX_BODY]}))
            ws.on("close", lambda *_: rec.write("ws-close", {"url": ws.url}))

        def wire(page):
            page.on("request", on_request)
            page.on("response", on_response)
            page.on("websocket", on_ws)
            page.on("console", lambda m: rec.write("console", {"type": m.type, "text": m.text[:4000]}))
            page.on("framenavigated", lambda f: rec.write("nav", {"url": f.url, "name": f.name}))

        ctx.on("page", wire)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        wire(page)

        page.goto(PLAY_URL, wait_until="domcontentloaded", timeout=120_000)
        print("[sniffer] page open. LOG IN in the browser window. Recording...", flush=True)

        deadline = time.time() + args.minutes * 60
        try:
            while time.time() < deadline:
                # Closing the browser window is a normal way to stop recording,
                # so treat a vanished page/context as a clean exit rather than
                # letting TargetClosedError escape.
                if not ctx.pages or page.is_closed():
                    print("[sniffer] browser closed, stopping", flush=True)
                    break
                try:
                    page.wait_for_timeout(500)
                    pump_control(page, rec)
                except Exception as e:
                    if "closed" in str(e).lower():
                        print("[sniffer] browser closed, stopping", flush=True)
                        break
                    raise
        except KeyboardInterrupt:
            pass
        finally:
            print(f"[sniffer] {rec.n} records -> {out}", flush=True)
            rec.close()
            try:
                ctx.close()
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main())
