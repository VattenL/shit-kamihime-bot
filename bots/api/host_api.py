"""API-driven port of host.py -- no screen reading, no cursor.

host.py is left untouched; run this side by side and compare.

What host.py does
-----------------
It HOSTS raids rather than joining them, and it CLEARS what it hosts. Per
element tab:

    count the raid_hook icons on screen
    only the top 1-2 still hooked? scroll down; nothing below -> next tab
    otherwise click the LAST hook -- the bottom of a hardest-first list, so
      the easiest raid still available -- host it, fight it to the end, come
      back to the raid list and count again

So it drains an element from the bottom up, keeps the top raid, and only then
moves on. It is NOT one raid per element. `raid_hook.png` counting was "what is
still hostable and visible", and `element[count]` was the next element tab.

All of that is explicit in the API:

    GET  /v1/a_quests?json={"type":"raid"}
         -> raid_quest_lists keyed "0".."5", each {element_type, data[...]}
         -> data[i].limit_info.remaining_challenge_count   (0 or 1, daily)
         -> data[i].limit_info.rank, data[i].quest_ap
    PUT  /v1/a_parties/{id}          {"selected": true}
    POST /v1/a_quests/{quest_id}/start
         {"type":"raid","a_party_id":N,"support_a_summon_id":N,
          "support_summon_tab_element_type":N}
         -> {"next_info": {"id": <battleId>, "next_kind": "battle"}}

Division of labour
------------------
This drives the OUTER loop: pick an element, host its lowest raid, wait for the
fight, repeat until that element is down to its top raid, then move on. The
in-battle loop itself (host.py's attack.png clicking) belongs to
kamihime_ability_priority.user.js -- pass --inject and it is loaded by
Playwright, so no userscript manager is involved.

--leave-open opts out of fighting: host and bail immediately, leaving the raid
for raid_api.py. That is faster but it is not what host.py did.

Usage
-----
    python host_api.py --probe                 # dump shapes, change nothing
    python host_api.py                         # dry run: read-only
    python host_api.py --execute               # actually host raids
    python host_api.py --attach 9333           # drive a running Chrome/Edge/Brave
    python host_api.py --browser firefox       # Playwright's bundled Firefox
    python host_api.py --channel chrome        # installed Chrome
    python host_api.py --execute --inject      # host and clear, ability script loaded
    python host_api.py --leave-open            # host only, do not fight
    python host_api.py --execute --then-raid   # host everything, then run raid_api.py
    python host_api.py --execute --no-refill   # never spend AP items

See kh_browser.py for the full browser matrix (and why Zen cannot be driven).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from kh_browser import (
    Game, add_browser_args, jitter, log, open_browser, wait_ready,
)

# Repo root. Every path below is anchored to it rather than to this file's
# folder or to the shell's working directory, so a bot runs the same from
# anywhere.
ROOT = Path(__file__).resolve().parents[2]
PROFILE_DIR = ROOT / ".sniff-profile"
ABILITY_SCRIPT = ROOT / "userscripts" / "kamihime_ability_priority.user.js"
RELOAD_SCRIPT = ROOT / "userscripts" / "kamihime_reload.user.js"

# raid_quest_lists is keyed by ELEMENT TYPE, not by tab order, and a positional
# list gets three of them wrong: 4 is dark and 5 is light (not the other way
# round), phantom is 8, and 6 is a bucket the raid list has no tab for at all --
# the 0 AP guardian leftovers. The client reconciles this in q_011 with
#   _tabNumberToElementType(t) { return 8 === t ? 6 : t }
# i.e. element type 8 is drawn in tab_6_node. A key missing from this map has no
# tab, so it is not hostable from the raid list and is skipped.
#
# This matters beyond logging: MAX_DIFFICULTY_ELEMENTS is matched by NAME, and
# the old list called key 6 "phantom" while real phantom (key 8) fell through to
# the string "8" -- so phantom never got its top-difficulty raid.
ELEMENT_NAMES = {
    0: "fire", 1: "water", 2: "wind", 3: "thunder",
    4: "dark", 5: "light", 8: "phantom",
}

# POST /a_quests/{questId}/start -- host a raid of our own.
JS_START_QUEST = """
(async () => (await kh.createInstance('apiABattles')._http.post({
  url: '/a_quests/' + ARGS.questId + '/start',
  json: {
    type: ARGS.questType,
    a_party_id: ARGS.partyId,
    support_a_summon_id: ARGS.summonId,
    support_summon_tab_element_type: ARGS.elementType
  }
})).body)()
"""

JS_RAID_QUESTS = """
(async () => (await kh.createInstance('apiABattles')._http.get(
  { url: '/a_quests', json: { type: 'raid' } })).body)()
"""


def raid_quests(game: Game):
    return game.js(JS_RAID_QUESTS)


def start_quest(game: Game, quest_id, party_id, summon_id, element_type, quest_type="raid"):
    return game.js(JS_START_QUEST, {
        "questId": quest_id, "partyId": party_id, "summonId": summon_id,
        "elementType": element_type, "questType": quest_type,
    })


def iter_buckets(payload):
    """raid_quest_lists is an object keyed "0".."5"; keep numeric order so the
    element walk is stable between runs."""
    lists = (payload or {}).get("raid_quest_lists") or {}
    out = []
    order = {et: i for i, et in enumerate(ELEMENT_WALK_ORDER)}
    for key in sorted(lists.keys(),
                      key=lambda k: order.get(int(k), 99) if str(k).isdigit() else 99):
        bucket = lists[key] or {}
        name = ELEMENT_NAMES.get(int(key)) if str(key).isdigit() else None
        if name is None:
            # No tab in the raid list -> not hostable. Skipping is what host.py
            # did by never having a tab image for it.
            continue
        out.append({
            "key": key,
            "element_type": bucket.get("element_type"),
            "name": name,
            "quests": [q for q in (bucket.get("data") or []) if isinstance(q, dict)],
        })
    return out


# host.py walked the element TABS in this order: fire is whatever tab the raid
# list opens on, and `element[]` clicked water, wind, elec, light, dark, phantom
# from there. Numeric key order would put dark (4) before light (5), so the tab
# order is spelled out instead of sorted.
ELEMENT_WALK_ORDER = (0, 1, 2, 3, 5, 4, 8)

# How many of the hardest raids an element keeps. host.py never hosted the top
# one: when only the top raid was still hooked it scrolled down, saw nothing
# left below, and moved to the next tab.
DIFFICULTY_OFFSET = 1

# host.py had NO per-element exception -- every element skipped its top raid.
# Left as an opt-in escape hatch; adding a name here hosts that element's
# hardest raid too.
MAX_DIFFICULTY_ELEMENTS = ()


def usable_quests(bucket, my_rank, my_ap):
    """Everything this account could still host in one element, HARDEST FIRST.

    `remaining_challenge_count` is what the raid_hook icon stood in for, and the
    API hands back the whole element in one payload, so host.py's scroll-down
    step has no equivalent -- it was only there to see the rest of the list.
    """
    usable = []
    for q in bucket["quests"]:
        limit = q.get("limit_info") or {}
        if not limit.get("remaining_challenge_count"):
            continue
        rank = limit.get("rank")
        if my_rank is not None and rank is not None and rank > my_rank:
            continue
        ap = q.get("quest_ap")
        if my_ap is not None and ap is not None and ap > my_ap:
            continue
        usable.append((rank or 0, q))
    usable.sort(key=lambda pair: pair[0], reverse=True)
    return [q for _rank, q in usable]


def host_queue(bucket, my_rank, my_ap):
    """Every raid host.py would host in this element, in the order it hosts them.

    This is the part a one-raid-per-element reading gets wrong. host.py stayed
    on an element until it was done with it:

        count the raid_hook icons on screen
        if only the top 1-2 are left, scroll down; nothing below -> next element
        otherwise click the LAST hook occurrence -- the bottom of a
        hardest-first list, i.e. the EASIEST raid still hooked -- host it,
        fight it to the end, come back to the raid list and count again

    So the queue is everything below the top `DIFFICULTY_OFFSET`, lowest rank
    first. An element whose only remaining raid is the top one yields an empty
    queue, which is exactly the "scrolled down and saw nothing" branch.
    """
    usable = usable_quests(bucket, my_rank, my_ap)
    if not usable:
        return []
    if bucket["name"] in MAX_DIFFICULTY_ELEMENTS:
        queue = usable
    else:
        queue = usable[DIFFICULTY_OFFSET:]
    return list(reversed(queue))


def pick_quest(bucket, my_rank, my_ap):
    """The next raid to host in this element, or None when it is done."""
    queue = host_queue(bucket, my_rank, my_ap)
    return queue[0] if queue else None


def host_params(quest, supporters_payload, party_ids, element_type):
    """Assemble the /start body. Mirrors join_params in raid_api.py."""
    episode = (quest.get("episodes") or [{}])[0]
    element = (episode.get("previous_support_summon_element_type")
               or element_type
               or quest.get("recommended_element_type"))
    party_id = episode.get("previous_a_party_id")
    if party_id is None:
        party_id = next((p for p in (party_ids or []) if p), None)

    data = (supporters_payload or {}).get("data") or []
    # host.py clicked eido_choose.png occurrence index 1 (the second entry).
    chosen = data[1] if len(data) > 1 else (data[0] if data else None)
    summon_id = ((chosen or {}).get("summon_info") or {}).get("a_summon_id")

    return {
        "quest_id": quest.get("quest_id"),
        "a_quest_id": quest.get("a_quest_id"),
        "party_id": party_id,
        "summon_id": summon_id,
        "element_type": element,
        "quest_type": "raid",
        "quest_ap": quest.get("quest_ap"),
        "title": quest.get("title"),
    }


# --------------------------------------------------------------------------
# AP refill -- host.py's handle_refill(): the refill popup, `use` then `OK`.
# --------------------------------------------------------------------------

# GET /a_items?type=ap_gain lists the AP items, POST /a_items/{a_item_id}/use
# spends one. useItem takes the INVENTORY id (a_item_id), which differs per
# account, so the list has to be read -- only item_id is stable.
#
# Half Elixir (item_id 7, +81 AP) ONLY. Elixir (item_id 6, +156 AP) is
# deliberately absent: there are only a handful and they are not for hosting.
REFILL_ITEM_IDS = (7,)
MAX_REFILLS_PER_RUN = 4


def ap_gain_items(game: Game):
    payload = game.http_get("/a_items", {"type": "ap_gain"}) or {}
    return [i for i in (payload.get("data") or payload.get("a_items") or [])
            if isinstance(i, dict)]


def ensure_ap(game: Game, cost, budget, execute):
    """Ensure `cost` AP is on hand, spending refill items if the budget allows.

    Returns the AP actually available afterwards, so the caller decides whether
    to skip. `budget` is a one-key dict shared across the run, which is what
    makes MAX_REFILLS_PER_RUN a per-run ceiling and not a per-element one.
    """
    def current_ap():
        return ((game.quest_points() or {}).get("quest_points") or {}).get("ap")

    ap = current_ap()
    if cost is None or ap is None or ap >= cost:
        return ap

    try:
        items = [i for i in ap_gain_items(game) if i.get("item_id") in REFILL_ITEM_IDS]
    except Exception as e:
        log(f"  could not read AP items ({e}); not refilling")
        return ap

    while ap is not None and ap < cost and budget["left"] > 0:
        item = next((i for i in items if (i.get("num") or 0) > 0), None)
        if item is None:
            log("  no refill items of the allowed kind left")
            break
        label = (f"{item.get('name')} (+{item.get('recovered_amount')} AP), "
                 f"{(item.get('num') or 0) - 1} left")
        if not execute:
            log(f"  [dry-run] would use {label}")
            return ap
        log(f"  refill: {label}")
        try:
            game.http_post(f"/a_items/{item['a_item_id']}/use", {"num": 1})
        except Exception as e:
            log(f"  refill failed: {e}")
            break
        item["num"] = (item.get("num") or 0) - 1
        budget["left"] -= 1
        time.sleep(jitter(1))
        ap = current_ap()
    return ap


def probe(game: Game, out_path: Path):
    report = {}
    for name, fn in (("ready", game.ready),
                     ("quest_points", game.quest_points),
                     ("me", game.me),
                     ("party_list", game.party_list),
                     ("raid_quests", lambda: raid_quests(game))):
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


def summarise(game: Game):
    """The read-only view host.py had to reconstruct by counting icons."""
    buckets = iter_buckets(raid_quests(game))
    for b in buckets:
        avail = [q for q in b["quests"]
                 if (q.get("limit_info") or {}).get("remaining_challenge_count")]
        log(f"  {b['name']:<8} element_type={b['element_type']}  "
            f"{len(avail)}/{len(b['quests'])} attempts left")
    return buckets


def hand_off_to_raid(execute: bool):
    """host.py's tail: once every element is hosted, start the raid clearer.

    host.py pressed F5, then Enter, then `subprocess.Popen(["python","raid.py"])`
    -- the reload and the keypress were only there to get the screen bot back to
    a known screen, which an API bot does not need. raid_api.py opens its own
    browser, so this is a plain hand-off; --execute is passed through, because a
    dry run that silently starts a live clearer would be a nasty surprise.
    """
    cmd = [sys.executable, str(Path(__file__).with_name("raid_api.py"))]
    if execute:
        cmd.append("--execute")
    if not execute:
        log(f"  [dry-run] would launch: {' '.join(cmd)}")
        return None
    log(f"  launching {' '.join(cmd)}")
    return subprocess.Popen(cmd)


def run(game: Game, execute: bool, fight: bool = True, max_loops: int = 200,
        refill: bool = True, then_raid: bool = False):
    """Outer loop. Mirrors host.py's element walk, minus the pixel scaffolding
    (calibration, region bounds, window focus, keep-alive clicks, the
    error_check / cancel_check latches and the recursive handle_host_list)."""
    my_rank = None
    party_ids = []
    try:
        me = game.me()
        my_rank = (me or {}).get("rank") or ((me or {}).get("player_info") or {}).get("rank")
        party_ids = (game.party_list() or {}).get("a_party_ids") or []
        log(f"account rank={my_rank}, {len([p for p in party_ids if p])} parties")
    except Exception as e:
        log(f"could not read account info ({e}); rank/party filters disabled")

    hosted = 0
    exhausted = set()
    # Shared across the run so MAX_REFILLS_PER_RUN is a real ceiling.
    refill_budget = {"left": MAX_REFILLS_PER_RUN if refill else 0}

    for _loop in range(max_loops):
        state = game.ready()
        if not state.get("ready"):
            log("game not ready, reloading page")
            game.page.reload(wait_until="domcontentloaded")
            wait_ready(game)
            continue

        # host.py's handle_in_battle: it sat in a while loop clicking
        # attack.png until in_battle.png was gone, THEN went back to the raid
        # list. So the default is to stay and fight; the ability script does the
        # clicking. --leave-open is the opt-out that hosts and bails, leaving
        # the raid for raid_api.py.
        if state.get("inBattle"):
            status = state.get("abilityStatus")
            if fight:
                log(f"in battle {state['battleId']}, ability script: {status}")
                if status not in ("complete", "aborted", "error"):
                    time.sleep(jitter(3))
                    continue
                log(f"  battle {state['battleId']} finished ({status})")
            if execute:
                try:
                    game.battle_result(state["battleId"], state["questType"])
                except Exception as e:
                    log(f"  result post failed (non-fatal): {e}")
                time.sleep(jitter(1))
                game.reload_battle()
                log(f"  left battle {state['battleId']}"
                    + ("" if fight else " (raid stays open)"))
            else:
                log(f"  [dry-run] would leave battle {state['battleId']}")
            time.sleep(jitter(3))
            continue

        points = (game.quest_points() or {}).get("quest_points", {})
        ap = points.get("ap")
        log(f"AP {ap}/{points.get('max_ap')}  BP {points.get('bp')}/{points.get('max_bp')}"
            f"  (AP recover: {points.get('ap_recover_time')})")

        buckets = iter_buckets(raid_quests(game))
        if not buckets:
            log("no raid quest list returned; waiting")
            time.sleep(jitter(10))
            continue

        # host.py stayed on one element tab until every raid below the top one
        # was cleared, then clicked the next tab. An element is only exhausted
        # when its queue comes back EMPTY -- which is the "scrolled down and saw
        # no hooks left" branch -- so the walk never advances early.
        target = None
        for b in buckets:
            if b["key"] in exhausted:
                continue
            queue = host_queue(b, my_rank, None if refill else ap)
            if not queue:
                exhausted.add(b["key"])
                kept = len(usable_quests(b, my_rank, None))
                log(f"{b['name']}: done"
                    + (f" ({kept} left, top {DIFFICULTY_OFFSET} skipped)" if kept else ""))
                continue
            ranks = [(q.get("limit_info") or {}).get("rank") for q in queue]
            log(f"{b['name']}: {len(queue)} to host, lowest first {ranks}")
            target = (b, queue[0])
            break

        if target is None:
            # host.py's `count == 7` branch: every element done, hand off.
            log(f"every element done ({hosted} hosted this run)."
                + ("" if fight else " Raids are open -- raid_api.py clears them."))
            if then_raid:
                hand_off_to_raid(execute)
            else:
                log("  pass --then-raid to launch it automatically")
            return hosted

        bucket, quest = target
        params = host_params(quest, game.supporters(
            (quest.get("episodes") or [{}])[0].get("previous_support_summon_element_type")
            or bucket["element_type"]), party_ids, bucket["element_type"])

        limit = quest.get("limit_info") or {}
        log(f"host {bucket['name']}: quest_id={params['quest_id']} "
            f"ap={params['quest_ap']} rank={limit.get('rank')} "
            f"left={limit.get('remaining_challenge_count')} | {params['title']}")
        log(f"  params: party={params['party_id']} summon={params['summon_id']} "
            f"element={params['element_type']}")

        if not all([params["quest_id"], params["party_id"], params["summon_id"]]):
            log("  incomplete params, skipping this element")
            exhausted.add(bucket["key"])
            time.sleep(jitter(3))
            continue

        # Top up BEFORE the start, so a refusal is never just "not enough AP"
        # discovered after the party has already been changed.
        if refill:
            ap = ensure_ap(game, params["quest_ap"], refill_budget, execute)
        if params["quest_ap"] is not None and ap is not None and ap < params["quest_ap"]:
            log(f"  need {params['quest_ap']} AP, have {ap} - skipping")
            exhausted.add(bucket["key"])
            time.sleep(jitter(2))
            continue

        if not execute:
            log(f"  [dry-run] would PUT /a_parties/{params['party_id']} then "
                f"POST /a_quests/{params['quest_id']}/start")
            exhausted.add(bucket["key"])   # so the dry run walks every element
            time.sleep(jitter(4))
            continue

        game.select_party(params["party_id"])
        time.sleep(jitter(0.5))
        result = start_quest(game, params["quest_id"], params["party_id"],
                             params["summon_id"], params["element_type"])
        battle_id = ((result or {}).get("next_info") or {}).get("id")
        hosted += 1
        log(f"  hosted -> battle {battle_id}")
        time.sleep(jitter(3))

    log("loop budget exhausted")
    return hosted


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--execute", action="store_true",
                    help="perform mutating calls (default: read-only dry run)")
    ap.add_argument("--probe", action="store_true",
                    help="dump API shapes to host_probe.json and exit")
    ap.add_argument("--leave-open", action="store_true",
                    help="host and leave each raid immediately instead of "
                         "fighting it (host.py fought; default is to fight)")
    ap.add_argument("--inject", action="store_true",
                    help="inject the userscripts (only if no userscript manager)")
    ap.add_argument("--no-refill", action="store_true",
                    help="do not spend AP items when a raid costs more than is "
                         "on hand (host.py's handle_refill; on by default)")
    ap.add_argument("--then-raid", action="store_true",
                    help="launch raid_api.py once every element is hosted, the "
                         "way host.py handed off to raid.py")
    ap.add_argument("--max-loops", type=int, default=200)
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
        log(f"ready. hash={state['hash']}  ability-script={state['abilityScript']}")

        if not args.leave_open and not state["abilityScript"]:
            log("WARNING: nothing is loaded to fight the raids this hosts, so "
                "the loop will sit on the first battle forever.")
            log("         Pass --inject to load kamihime_ability_priority.user.js, "
                "or --leave-open to host without fighting.")

        try:
            if args.probe:
                probe(game, ROOT / "api_dumps" / "host_probe.json")
                return 0
            log("elements:")
            summarise(game)
            run(game, execute=args.execute, fight=not args.leave_open,
                max_loops=args.max_loops, refill=not args.no_refill,
                then_raid=args.then_raid)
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
