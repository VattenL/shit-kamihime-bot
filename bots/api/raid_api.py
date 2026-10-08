"""API-driven port of raid.py -- no screen reading, no cursor.

raid.py is left untouched; run this side by side and compare.

How it differs from raid.py
---------------------------
Every `screen_grab.image_exists_in_region(...)` becomes a question asked of the
game's own JavaScript, and every `pyautogui.click(...)` becomes a call to the
game's own function. Nothing is matched against pixels and the mouse is never
moved, so `GLOBAL_SCALE`, `CALIBRATED` and the whole calibration path in
screen_grab.py are irrelevant here.

Requests are issued by the game's client code (kh.Api.*), not by Python, so they
carry the rolling x-kh-session / x-xsrf-token pair automatically. Python only
says "do X"; the page does it.

Division of labour
------------------
This script drives the OUTER loop only: confirm results, check AP/BP, pick a
raid, start it, wait, leave. The in-battle ability/attack loop stays with
kamihime_ability_priority.user.js under Tampermonkey. If that userscript is not
detected, this script can inject it itself (--inject).

Usage
-----
    python raid_api.py --probe          # dump API shapes, change nothing
    python raid_api.py                  # dry run: read-only, logs decisions
    python raid_api.py --execute        # actually join and run raids
    python raid_api.py --attach 9333    # drive an already-open Chromium browser
    python raid_api.py --browser firefox  # Playwright's bundled Firefox
    python raid_api.py --channel chrome   # installed Chrome

See kh_browser.py for the full browser matrix (and why Zen cannot be driven).
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from kh_browser import (
    Game as BaseGame, add_browser_args, jitter, log, open_browser, wait_ready,
)

# Repo root. Every path below is anchored to it rather than to this file's
# folder or to the shell's working directory, so a bot runs the same from
# anywhere.
ROOT = Path(__file__).resolve().parents[2]
PROFILE_DIR = ROOT / ".sniff-profile"

ABILITY_SCRIPT = ROOT / "userscripts" / "kamihime_ability_priority.user.js"
RELOAD_SCRIPT = ROOT / "userscripts" / "kamihime_reload.user.js"

# raid.py hardcoded 3; it is the number of raids kept in flight at once.
MAX_CONCURRENT_RAIDS = 3


# --------------------------------------------------------------------------
# JS payloads. Each runs inside the game frame, in page context.
# --------------------------------------------------------------------------

# kind:"unverified" -- the results raid.py detected as unconfirmed.png
JS_UNVERIFIED = "(async () => (await kh.createInstance('apiABattles').getUnverifiedList()).body)()"

# kind:"raid_request" -- the joinable list behind the "regular" tab
JS_RAID_REQUESTS = "(async () => (await kh.createInstance('apiABattles').getRaidRequestList()).body)()"

# GET /a_battles/{id} -- the game's own pre-join BP check
JS_CHECK_BP = """
(async () => (await kh.createInstance('apiABattles').getCheckUserBattlePoint(ARGS.battleId)).body)()
"""

# POST /a_battles/{id} -- joinBattle(id, summonId, partyId, questType, elementType)
JS_JOIN = """
(async () => (await kh.createInstance('apiABattles').joinBattle(
  ARGS.battleId, ARGS.summonId, ARGS.partyId, ARGS.questType, ARGS.elementType)).body)()
"""


class Game(BaseGame):
    """Raid-specific calls. Everything generic lives in kh_browser.Game."""

    def unverified(self):
        return self.js(JS_UNVERIFIED)

    def raid_requests(self):
        return self.js(JS_RAID_REQUESTS)

    def check_battle_point(self, battle_id):
        return self.js(JS_CHECK_BP, {"battleId": battle_id})

    def join_battle(self, battle_id, summon_id, party_id, quest_type, element_type):
        return self.js(JS_JOIN, {
            "battleId": battle_id, "summonId": summon_id, "partyId": party_id,
            "questType": quest_type, "elementType": element_type,
        })


def probe(game: Game, out_path: Path):
    """Dump the shapes this port has to reason about.

    The raid-request and unverified lists were never captured in the sniffer
    session, so the join logic below is written against an assumed shape.
    Run this once and the assumptions can be replaced with facts.
    """
    report = {}
    for name, fn in (
        ("ready", game.ready),
        ("quest_points", game.quest_points),
        ("unverified", game.unverified),
        ("raid_requests", game.raid_requests),
        ("me", game.me),
        ("party_list", game.party_list),
    ):
        try:
            report[name] = fn()
            log(f"probe {name}: ok")
        except Exception as e:
            report[name] = {"error": f"{type(e).__name__}: {e}"}
            log(f"probe {name}: FAILED {e}")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    log(f"probe written -> {out_path}")
    return report


def iter_raid_entries(payload):
    """GET /a_battles?json={"kind":"raid_request"} returns
    {data, max_record_count, unverified_battle_exist, history_battle_exist}."""
    if isinstance(payload, dict) and isinstance(payload.get("data"), list):
        return [e for e in payload["data"] if isinstance(e, dict)]
    if isinstance(payload, list):
        return [e for e in payload if isinstance(e, dict)]
    return []


def pick_join_target(entries, my_rank, my_bp):
    """raid.py counted bp.png icons and clicked index `count`. The same
    decision, made on real numbers instead.

    Skips raids already joined, above our rank, costing more BP than we have,
    or already dead. Prefers the one closest to completion, which is where a
    late join is most likely to land a kill."""
    usable = []
    for e in entries:
        if e.get("is_joined"):
            continue
        if e.get("is_own_raid"):
            continue
        rank = e.get("require_rank")
        if my_rank is not None and rank is not None and rank > my_rank:
            continue
        bp = e.get("battle_bp")
        if my_bp is not None and bp is not None and bp > my_bp:
            continue
        if not e.get("time_left"):
            continue
        hp, hp_max = e.get("enemy_hp"), e.get("enemy_max")
        if isinstance(hp, int) and hp <= 0:
            continue
        remaining = (hp / hp_max) if (hp and hp_max) else 1.0
        usable.append((remaining, e))
    if not usable:
        return None
    usable.sort(key=lambda pair: pair[0])
    return usable[0][1]


def join_params(entry, supporters_payload, party_ids):
    """Assemble joinBattle's five arguments from a raid-request entry.

    The entry carries what this account last used for this quest, which is the
    closest thing to "what the player would have picked":
        episodes[0].previous_a_party_id
        episodes[0].previous_support_summon_element_type
    """
    episode = (entry.get("episodes") or [{}])[0]
    element = (episode.get("previous_support_summon_element_type")
               or entry.get("recommended_element_type"))
    party_id = episode.get("previous_a_party_id")
    if party_id is None:
        party_id = next((p for p in (party_ids or []) if p), None)

    data = (supporters_payload or {}).get("data") or []
    # raid.py clicked eido_choose.png occurrence index 1 (the second entry);
    # fall back to the first if the list is shorter.
    chosen = data[1] if len(data) > 1 else (data[0] if data else None)
    summon_id = ((chosen or {}).get("summon_info") or {}).get("a_summon_id")

    return {
        "battle_id": entry.get("a_battle_id"),
        "summon_id": summon_id,
        "party_id": party_id,
        "quest_type": entry.get("quest_type") or "raid",
        "element_type": element,
    }


def run(game: Game, execute: bool, max_loops: int):
    """Outer loop. Mirrors raid.py's while-True, minus everything that existed
    only to cope with pixels (calibration, region bounds, window focus,
    periodic keep-alive clicks, cancel_check / error_check latches)."""
    joined = 0
    my_rank = None
    party_ids = []
    try:
        me = game.me()
        my_rank = (me or {}).get("rank") or ((me or {}).get("player_info") or {}).get("rank")
        party_ids = (game.party_list() or {}).get("a_party_ids") or []
        log(f"account rank={my_rank}, {len([p for p in party_ids if p])} parties")
    except Exception as e:
        log(f"could not read account info ({e}); rank/party filters disabled")

    for _loop in range(max_loops):
        state = game.ready()
        if not state.get("ready"):
            # raid.py: server_error.png -> click, F5, enter
            log("game not ready, reloading page")
            game.page.reload(wait_until="domcontentloaded")
            wait_ready(game)
            continue

        # raid.py: in_battle.png -- the userscript fights, we only supervise.
        if state.get("inBattle"):
            status = state.get("abilityStatus")
            log(f"in battle {state['battleId']} ({state['questType']}), ability script: {status}")
            if not state.get("abilityScript"):
                log("  WARNING: ability userscript not detected; nobody is fighting")
            if status in ("complete", "aborted", "error"):
                # Battle finished. The client posts the result, then the scene
                # reload is what pops us back to the menu.
                if execute:
                    try:
                        game.battle_result(state["battleId"], state["questType"])
                    except Exception as e:
                        log(f"  result post failed (non-fatal): {e}")
                    time.sleep(jitter(1))
                    game.reload_battle()
                    log("  battle over -> result posted, reloaded out")
                else:
                    log("  [dry-run] would POST /a_battles/"
                        f"{state['battleId']}/result then reload out")
            time.sleep(jitter(3))
            continue

        # raid.py: unconfirmed.png loop + batch_check.png
        pending = iter_raid_entries(game.unverified())
        if pending:
            log(f"{len(pending)} unconfirmed result(s)")
            if execute:
                game.confirm_all_results()
                log("  confirmed all")
            else:
                log("  [dry-run] would POST /a_battles/results")
            time.sleep(jitter(1))
            continue

        # raid.py: refill.png / bp.png -- now an exact number, not an icon count
        points = (game.quest_points() or {}).get("quest_points", {})
        ap, bp = points.get("ap"), points.get("bp")
        log(f"AP {ap}/{points.get('max_ap')}  BP {bp}/{points.get('max_bp')}"
            f"  (recover: {points.get('bp_recover_time')})")

        # raid.py: raid_list.png / no_raid.png / event_reload.png
        payload = game.raid_requests()
        entries = iter_raid_entries(payload)

        # raid.py counted battle_count.png icons for this.
        in_flight = sum(1 for e in entries if e.get("is_joined"))
        if in_flight >= MAX_CONCURRENT_RAIDS:
            log(f"{in_flight} raids already joined, waiting")
            time.sleep(jitter(10))
            continue

        if not entries:
            # raid.py clicked event_reload.png then regular.png here; the list
            # is just re-fetched instead.
            log("no joinable raids, re-checking shortly")
            time.sleep(jitter(8))
            continue

        target = pick_join_target(entries, my_rank, bp)
        if target is None:
            log(f"{len(entries)} raid(s) listed, none joinable "
                f"(rank/BP/already joined); waiting")
            time.sleep(jitter(8))
            continue

        hp_pct = (100.0 * target["enemy_hp"] / target["enemy_max"]) if target.get("enemy_max") else -1
        log(f"target: {target.get('enemy_name')} Lv{target.get('enemy_level')} "
            f"battle={target.get('a_battle_id')} bp={target.get('battle_bp')} "
            f"hp={hp_pct:.1f}% left={target.get('time_left')} "
            f"participants={target.get('participants')}")

        episode = (target.get("episodes") or [{}])[0]
        element = (episode.get("previous_support_summon_element_type")
                   or target.get("recommended_element_type"))
        supporters = game.supporters(element)
        params = join_params(target, supporters, party_ids)
        log(f"  join params: {params}")

        if not all([params["battle_id"], params["summon_id"], params["party_id"]]):
            log("  incomplete join params, skipping this raid")
            time.sleep(jitter(5))
            continue

        if not execute:
            log(f"  [dry-run] would PUT /a_parties/{params['party_id']} then "
                f"POST /a_battles/{params['battle_id']} (joinBattle); stopping here")
            time.sleep(jitter(6))
            continue

        # Observed client order: PUT /a_parties/{id} then POST /a_battles/{id}.
        game.select_party(params["party_id"])
        time.sleep(jitter(0.5))
        result = game.join_battle(params["battle_id"], params["summon_id"],
                                  params["party_id"], params["quest_type"],
                                  params["element_type"])
        joined += 1
        log(f"  joined -> {json.dumps(result)[:200]}")
        time.sleep(jitter(3))

    log("loop budget exhausted")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--execute", action="store_true",
                    help="perform mutating calls (default: read-only dry run)")
    ap.add_argument("--probe", action="store_true",
                    help="dump API shapes to raid_probe.json and exit")
    ap.add_argument("--inject", action="store_true",
                    help="inject the userscripts (only if no userscript manager)")
    ap.add_argument("--max-loops", type=int, default=500)
    add_browser_args(ap)
    args = ap.parse_args()

    scripts = []
    if args.inject:
        for path in (RELOAD_SCRIPT, ABILITY_SCRIPT):
            if path.exists():
                scripts.append(path.read_text(encoding="utf-8"))
                log(f"will inject {path.name}")

    with sync_playwright() as p:
        ctx, page, attached = open_browser(p, args, PROFILE_DIR, scripts)
        game = Game(page)
        log("waiting for game to load (log in if needed)...")
        state = wait_ready(game)
        log(f"ready. hash={state['hash']}  "
            f"ability-script={state['abilityScript']}  reload-script={state['reloadScript']}")

        if not state["abilityScript"]:
            log("NOTE: ability userscript NOT detected -- nothing will fight. "
                "Enable it in your userscript manager, or pass --inject.")

        try:
            if args.probe:
                probe(game, ROOT / "api_dumps" / "raid_probe.json")
                return 0
            run(game, execute=args.execute, max_loops=args.max_loops)
        except KeyboardInterrupt:
            log("interrupted")
        finally:
            if ctx is not None:
                try:
                    ctx.close()
                except Exception:
                    pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
