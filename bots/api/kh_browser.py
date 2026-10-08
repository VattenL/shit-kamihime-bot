"""Shared browser plumbing for the API-driven bots (raid_api.py, host_api.py).

Holds the browser connect/launch matrix and the `Game` wrapper, so the bots
only contain game logic.

Browser support
---------------
Chromium-family (Chrome, Edge, Brave, Vivaldi, Opera):
    --attach PORT       attach to a running instance started with
                        --remote-debugging-port=PORT
    --channel chrome    launch the installed Chrome/Edge
    --executable PATH   launch an arbitrary Chromium build

Firefox:
    --browser firefox   launch Playwright's bundled Firefox

Zen, LibreWolf, Waterfox and other Gecko forks CANNOT be driven by Playwright.
They have no CDP endpoint, and Playwright's Firefox driver needs its own
Juggler-patched build, so pointing --executable at them fails. Use Playwright's
bundled Firefox (--browser firefox), a Chromium-family browser, or run the logic
as a Tampermonkey userscript inside the browser you prefer.
"""

from __future__ import annotations

import json
import random
import time

ROOT = None  # set by the importing module if it needs it

PLAY_URL = "https://www.nutaku.net/games/kamihime-r/play/"
GAME_HOST = "nkh.dmmgames.com"

# Only the cocos game frame exposes kh.createInstance; the Nutaku wrapper frame
# on the same host defines a partial `kh` that lacks it.
GAME_FRAME_TEST = "typeof kh !== 'undefined' && typeof kh.createInstance === 'function'"


def log(*a):
    print(f"[{time.strftime('%H:%M:%S')}]", *a, flush=True)


def jitter(base: float) -> float:
    """The screen-reading bots used flat time.sleep(). Constant gaps are their
    own fingerprint, so every wait is base + up to 100% of base."""
    return base + random.random() * base


def add_browser_args(ap):
    """Register the browser selection flags on an ArgumentParser."""
    ap.add_argument("--attach", type=int, metavar="PORT",
                    help="attach to a running Chromium-family browser on this "
                         "debug port (start it with --remote-debugging-port=PORT). "
                         "Not available for Firefox/Zen.")
    ap.add_argument("--browser", choices=("chromium", "firefox"), default="chromium",
                    help="which Playwright engine to launch (default: chromium)")
    ap.add_argument("--channel",
                    help="installed browser channel to launch, e.g. chrome, msedge")
    ap.add_argument("--executable",
                    help="path to a Chromium-family binary (Brave, Vivaldi, ...)")
    ap.add_argument("--profile", help="user-data dir to launch with (persists login)")
    ap.add_argument("--headless", action="store_true")


def open_browser(p, args, profile_dir, init_scripts=()):
    """Return (ctx, page, attached). `ctx` is None when attached over CDP and
    the caller must not close it."""
    if args.attach:
        browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{args.attach}")
        if not browser.contexts:
            raise RuntimeError("attached browser exposes no context")
        ctx = browser.contexts[0]
        page = next((pg for pg in ctx.pages
                     if "nutaku" in pg.url or GAME_HOST in pg.url),
                    ctx.pages[0] if ctx.pages else ctx.new_page())
        log(f"attached to browser on :{args.attach}")
        if init_scripts:
            log("NOTE: --attach cannot inject scripts; use the browser's "
                "userscript manager instead")
        return None, page, True

    engine = getattr(p, args.browser)
    launch = {
        "user_data_dir": str(args.profile or profile_dir),
        "headless": bool(args.headless),
        "viewport": {"width": 1440, "height": 900},
    }
    if args.browser == "chromium":
        launch["args"] = ["--disable-blink-features=AutomationControlled"]
        if args.channel:
            launch["channel"] = args.channel
        if args.executable:
            launch["executable_path"] = args.executable
    elif args.channel or args.executable:
        # Gecko forks are the common reason to reach for this; be explicit
        # rather than failing deep inside the driver.
        raise SystemExit(
            "--channel/--executable only apply to --browser chromium.\n"
            "Playwright's Firefox needs its own patched build, so Zen, LibreWolf "
            "and stock Firefox cannot be launched this way. Use\n"
            "  --browser firefox        (Playwright's bundled Firefox), or\n"
            "  --attach PORT            (any Chromium-family browser), or\n"
            "  run the logic as a Tampermonkey userscript in your own browser.")

    ctx = engine.launch_persistent_context(**launch)
    for script in init_scripts:
        ctx.add_init_script(script)
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    if "nutaku" not in page.url:
        page.goto(PLAY_URL, wait_until="domcontentloaded", timeout=120_000)
    return ctx, page, False


class Game:
    """Thin wrapper: every method is a question or an instruction for the page.

    Nothing here touches pixels or the cursor. Requests are issued by the game's
    own client code (kh.Api.*), so they carry the rolling x-kh-session /
    x-xsrf-token pair automatically.
    """

    def __init__(self, page):
        self.page = page
        self._frame = None

    @property
    def frame(self):
        """Locate the cocos game frame.

        Two separate traps, both hit in practice:

        1. Playwright fills frame URLs from frameNavigated events, so a client
           attaching to an already-running browser sees blank URLs for frames
           created before it connected -- URL matching finds nothing at all.
        2. front/nutaku_main_pc.html is on the same host as the game and also
           defines a `kh`, but one without createInstance. Matching on host
           picks that wrapper and every later call dies with
           "kh.createInstance is not a function".

        Testing for kh.createInstance itself sidesteps both.
        """
        if self._frame is not None:
            try:
                if not self._frame.is_detached() and self._frame.evaluate(GAME_FRAME_TEST):
                    return self._frame
            except Exception:
                pass
            self._frame = None

        for f in self.page.frames:
            try:
                if f.evaluate(GAME_FRAME_TEST):
                    self._frame = f
                    return f
            except Exception:
                continue
        return self.page.main_frame

    def js(self, expr: str, args=None):
        if args is not None:
            expr = f"((ARGS) => {expr})({json.dumps(args)})"
        return self.frame.evaluate(expr)

    # -- generic API access -------------------------------------------------
    def http_get(self, url, json_params=None):
        return self.js(JS_HTTP_GET, {"url": url, "json": json_params})

    def http_post(self, url, json_body=None):
        return self.js(JS_HTTP_POST, {"url": url, "json": json_body})

    def ready(self):
        try:
            return self.js(JS_READY)
        except Exception as e:
            return {"ready": False, "error": str(e)}

    def quest_points(self):
        return self.http_get("/a_players/me/quest_points")

    def me(self):
        return self.http_get("/a_players/me")

    def party_list(self):
        return self.http_get("/a_parties/list")

    def supporters(self, element_type):
        return self.http_get("/a_summons/supporters", {"element_type": element_type})

    def select_party(self, party_id):
        return self.js(JS_SELECT_PARTY, {"partyId": party_id})

    def reload_battle(self):
        return self.js(JS_RELOAD)

    def battle_result(self, battle_id, quest_type):
        return self.js(JS_BATTLE_RESULT, {"battleId": battle_id, "questType": quest_type})

    def confirm_all_results(self):
        return self.js(JS_CONFIRM_ALL)

    def navigate(self, fragment, params=None):
        return self.js(JS_NAVIGATE, {"fragment": fragment, "params": params or {}})


# --------------------------------------------------------------------------
# JS payloads. Each runs inside the game frame, in page context.
# --------------------------------------------------------------------------

# KHApiABattles' HttpConnection resolves urls from the api root and carries the
# session/xsrf headers, so anything can be reached through it without Python
# ever touching a token.
JS_HTTP_GET = """
(async () => {
  const api = kh.createInstance('apiABattles');
  const res = await api._http.get(ARGS.json ? { url: ARGS.url, json: ARGS.json }
                                            : { url: ARGS.url });
  return res?.body ?? res;
})()
"""

JS_HTTP_POST = """
(async () => {
  const api = kh.createInstance('apiABattles');
  const res = await api._http.post(ARGS.json ? { url: ARGS.url, json: ARGS.json }
                                             : { url: ARGS.url });
  return res?.body ?? res;
})()
"""

JS_READY = """
(() => {
  if (typeof kh === 'undefined' || typeof cc === 'undefined') return { ready: false };
  const scene = cc.director.getRunningScene();
  return {
    ready: true,
    hash: location.hash,
    inBattle: !!(scene && typeof scene.getBattleId === 'function'),
    battleId: scene && scene.getBattleId ? scene.getBattleId() : null,
    questType: scene && scene.getQuestType ? scene.getQuestType() : null,
    abilityScript: !!window.__kamihimeAbilityPriorityInstalled,
    abilityStatus: window.__kamihimeAbilityPriority?.status ?? null,
    reloadScript: !!window.khReload
  };
})()
"""

# PUT /a_parties/{id} {"selected":true} -- kh.Api.AParties.changeDeck.
JS_SELECT_PARTY = """
(async () => (await kh.createInstance('apiAParties').changeDeck(ARGS.partyId)).body)()
"""

# Reload the battle scene, which is what makes a finished battle navigate out.
JS_RELOAD = """
(() => {
  if (window.khReload) return window.khReload.reload();
  kh.createInstance('scenarioPlayer').clearScenarioQueue();
  kh.createInstance('pubsubBattle').removeAllEventListeners();
  kh.createInstance('battleWorld').reloadBattle(false);
  return true;
})()
"""

JS_BATTLE_RESULT = """
(async () => (await kh.createInstance('apiABattles').getBattleResult(
  ARGS.battleId, ARGS.questType)).body)()
"""

JS_CONFIRM_ALL = "(async () => (await kh.createInstance('apiABattles').confirmAllBattleResults()).body)()"

JS_NAVIGATE = "(() => { kh.createInstance('router').navigate(ARGS.fragment, {}, ARGS.params || {}); return location.hash; })()"


def wait_ready(game: Game, timeout=180, allow_reload=True):
    """Wait for the game to boot (the start_game.png / logo.png branch).

    When attaching to a browser that was already running, Playwright builds its
    frame tree from frameNavigated events it never received, so the nested game
    frame (nutaku.net -> gi.nutaku.com/play-frame -> gnkh-api-r) can be missing
    entirely. One reload regenerates those events for this client.
    """
    deadline = time.time() + timeout
    reloaded = False
    last_error = None
    while time.time() < deadline:
        state = game.ready()
        if state.get("ready") and state.get("hash"):
            return state
        last_error = state.get("error")
        if allow_reload and not reloaded and time.time() > deadline - timeout + 20:
            log("game frame not visible; reloading page to rebuild the frame tree")
            game.page.reload(wait_until="domcontentloaded")
            game._frame = None
            reloaded = True
        time.sleep(1)
    raise TimeoutError(f"game did not become ready (last error: {last_error})")
