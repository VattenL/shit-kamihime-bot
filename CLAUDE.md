# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Automation for the browser game Kamihime Project (Nutaku/DMM, a cocos2d-js client). Three independent families drive the same game in different ways; see README.md for the per-script tables and CLI flags.

## Commands

No build step, test suite or lint config. Windows only for the screen bots.

```bash
python bots/screen/host.py                  # screen bot (ESC kills, Space pauses); system Python 3.11, no venv
python bots/api/host_api.py                 # API bot, read-only dry run by default
python bots/api/host_api.py --execute --inject
node --check userscripts/kamihime_host.user.js   # only available check for userscripts
```

Userscripts are installed into Tampermonkey by hand; there is no way to run them from here. Verify changes by reasoning and `node --check`, and say so.

## Architecture

**`bots/screen/`**: pixel bots. `screen_grab.py` is the shared library (OpenCV template matching against `resource/*.png`, scale calibration persisted to `.env`, real cursor via pyautogui). Bots `import screen_grab` as a sibling module and name templates as `resource\foo.png`; `_template()` resolves those against the repo root, so the working directory doesn't matter. The newer code ports the flow these bots encode (e.g. `raid.py`'s `unconfirmed.png` → `batch_check.png`), and it's the reference for what "the flow" is.

`screen_grab.py` matching notes: multi-match helpers go through `_group_matches` (keeps single-pixel hits that `groupRectangles` would drop, returns boxes in reading order, which `click_specific_occurrence`'s index relies on); masked `TM_CCOEFF_NORMED` results go through `_drop_nonfinite` (inf/NaN over flat areas otherwise read as a perfect match). A bigger cleanup (one screen grab per loop, a template cache, a `region=` search, a colour check to tell greyed-out buttons apart, per-template scale drift, a debug dump) was proposed and deferred; the six copied scaling blocks are known duplication, so don't refactor them without being asked.

**`bots/api/`**: Playwright bots that evaluate JS inside the game frame instead of reading pixels. `kh_browser.py` holds the browser plumbing and the JS payloads (`JS_*` strings); `host_api.py` / `raid_api.py` are ports of the screen bots. `--inject` loads the userscripts through Playwright. Zen can't be driven; profile lives in `.sniff-profile/`.

**`userscripts/`**: Tampermonkey scripts running in the game frame (`@sandbox raw`, direct access to the `kh` and `cc` globals). The two that matter work as a pair:
- `kamihime_ability_priority.user.js` polls every second and fights any battle scene it hasn't claimed. It publishes `window.__kamihimeAbilityPriority` = `{ status, lastBattleId, result, holding }`. Statuses: `running`, `resuming`, `holding` (wiped raid party waiting for the raid to end), `complete`, `aborted`, `stalled`, `error`.
- `kamihime_host.user.js` walks the real screens (raid list q_011 → setup q_009/q_002 → battle), then waits on that state object. It treats `ABILITY_BUSY` statuses as "not done" and reads `result.won` / `result.defeated` / `post.live` to decide how to leave. **Changing a status name or result field in one script means changing the other.**
- `window.__kamihimeAbilityPriority.config` is the ability script's live `CONFIG` object, re-read at every use. While running, the hoster sets `supportRequestOnDefeat = false` and sends the help request itself (friends 5 min and everyone 10 min after the raid opened, from `time_left` against a 2 h raid), and the Leecher swaps `abilityDelayMs` / `afterAttackDelayMs` for random getters (3-6.7 s). Both put the old values back on stop. Renaming those keys breaks both.
- Leech on defeat (hoster `leechOnDefeat`): when its own raid party wipes (`holding`), the hoster sends one help request to everyone, navigates to q_006, and calls `khRaid.start({ byHost: true })`. Started that way, the Leecher sets no `khRaid.running`, so a reload ends it. It watches `/a_quest_info` until the raid's quest closes or gets an unverified result, then `khRaid.stopWhenIdle()` (finishes the current fight) and goes back to hosting. `window.khRaid.start/stop/stopWhenIdle/state.running` are the contract.
- Scripts per raid: the hoster's panel stores a pick per `quest_id` (`'auto'` or a `khAbility.recordings` id) in `khHost.scriptPlans` (Host column) and `khRaid.scriptPlans` (Leech column). As the ability script engages a battle it asks `window.khHost.planFor(battleId)`, then `window.khRaid.planFor(battleId)`; each answers `{ mode: 'auto' } | { mode: 'script', recId, name }` only for a battle it started (hoster: `lastStart`) or joined (Leecher: the request list's `a_battle_id` -> `quest_id`), else null. Renaming any of these breaks the pair.
- Script map (ability script's `Map` popup): `khAbility.bossScripts` = `{ 'Name Lv120': { recId: id | 'auto', party?: 'A9', pinned?, at } }` (unpinned = learned from what Script mode ran) and `khAbility.partyScripts` = `{ 'A9': { recId, at } }`. Party labels index `/a_parties/list`'s `a_party_ids` (12 per group A-G); the party in use is `selected_order_number`. Order at engage: pinned boss entry (skipped if its `party` isn't the one in use) > per-raid `planFor` > learned boss entry > party entry > editor. The hoster/Leecher read `bossScripts[key].party` to choose the party before a start; they learn `quest_id -> boss key` into `khAbility.questBosses` through `khHost.noteBoss` / `khRaid.noteBoss(battleId, key)`, which the ability script calls as it engages. Those key names and `noteBoss` are part of the contract.
- `kamihime_quest_loop.user.js` (port of `elem.py`) reads the same state object the same way as the hoster, and is the one script that presses `btn_retry` on purpose (result screen, off-battle only). `kamihime_ability_script.user.js` carries a copy as its Quest loop tab (Auto only, reads `self` directly); a change to the loop's screen logic belongs in both.
- `.android` / `.safari` variants are separate ports of the ability script and don't pick up changes automatically. The ability script, hoster and Leecher `@match` both Nutaku and the DMM/FANZA client (`r.kamihimeproject.net`, same cocos client), so there is no separate DMM copy. `kamihime_ability_script.public.user.js` is the publishable build without the Quest loop tab, generated by `python tools/build_ability_public.py`; rebuild it after changing the ability script, never edit it directly (the build fails loudly if an anchor it cuts on has moved). `kamihime_ability_script.ios.user.js` is the same kind of build for Safari + the Userscripts app (`python tools/build_ability_ios.py`): on an iPhone Nutaku serves the SP client (`components-sp/game/app.html`, touch input, same `kh` / battle API), and Desktop mode breaks it (Nutaku still picks SP, which then rejects the Mac UA). The hoster, Leecher, speed and story scripts get the same treatment from `python tools/build_userscripts_ios.py` (`*.ios.user.js`); rebuild after changing any of them.

## Game-client facts the code depends on

- API access: `kh.createInstance('apiABattles')._http.get/post({ url, json })` carries session headers; responses are unwrapped via `res.body ?? res`. Most `kh.createInstance(...)` singletons are rebuilt on every navigation, so hooks on them (e.g. `watchQuestStarts`) have to be re-armed after each navigation.
- A battle scene is one whose running scene has `getBattleId()`. A reload (`battleWorld().reloadBattle(false)`) keeps the battle id but changes `scene.__instanceId`, so scene identity is tracked by `__instanceId`.
- The quest result screen (`quest/q_003_1`, `btn_back_top` + `btn_retry`) also answers `getBattleId()` and keeps the `#!battle/:id` hash, so "has getBattleId" alone mistakes it for a battle. `btn_retry` there navigates to `quest/q_002` (supporter list) for the same quest. Tell it apart by the router fragment (`/^quest\/q_003/`), not by its buttons: in an unfocused window they can stay undrawn for minutes.
- Scenes hold every popup pre-built and hidden. Widget lookups must check the whole ancestor chain is visible (`visibleChain`). Button pressing is **allow-list only** (`ADVANCE_BUTTONS` / `NEVER_PRESS`): pressing arbitrary `btn_*` has hit `btn_retry` (re-runs the quest) and `btn_withdrawal`.
- `raid_quest_lists` is keyed by element type, not tab order: 4 = dark, 5 = light, 8 = phantom (drawn in tab 6), 6 = untabbed leftovers.
- Only one quest may be open per account; a start while one is open answers 200 with `cannot_progress_info.type = has_quest_in_progress`.
- Captured request/response shapes are in `data/fight_api_calls_*.json`.

## Game database

When asked for "the db" (eidolon/weapon/character names, series, max levels, uncap effects), use the JP wiki https://wikiwiki.jp/kamiprodb/ (eidolons by rarity and element: `/kamiprodb/幻獣/SSR/光` etc., one page per eidolon). `userscripts/武器・幻獣・アクセの教科書.xlsx` (+ `Kamihime_Weapon_Eidolon_Accessory_Guide_EN.xlsx`) only rates series (鬼装, カタス, 160幻 ...) with one sample image each; it doesn't list members. Wiki names are Japanese; Nutaku's English names differ, so match game data by `summon_id`, not name.

## Conventions

- Bump `@version` in a userscript's header when changing it; ability-script changes get an entry in `docs/PATCHNOTES.md`.
- Userscript comments are kept short: only what the code can't say (observed client behaviour, bundle method names, a past failure that dictates the design). No narrative, no restating the code. The ability script, hoster and panel were trimmed to this; keep new comments in the same terse style.
- `api_dumps/`, `.sniff-profile/`, `.sniff-out.json` and `.env` contain live session tokens/cookies. They're gitignored; never commit, paste or upload them.

## Roulette seeds

Goal: collect enough login-roulette seeds to work out how the server picks them (see `docs/ROULETTE.md`). When asked to open Playwright and catch the seed:

- Launch `python bots/api/api_sniffer.py --profile seed-20261017 --tag seed-YYYYMMDD` in the background (logged-in main account; `.sniff-profile/` was downgraded and no longer loads). The user presses Start and enters mypage by hand; the seed arrives with the first `PUT /a_mypage/next_login_bonus` of the day. Wait for the spin too, so the server's `amount` is recorded.
- `roulette.watch` appends raw records to `data/roulette_seeds.jsonl` (gitignored, holds dmm ids). Afterwards **always add every new seed to `data/roulette_seeds.csv`**, the tracked archive: one row per seed, result merged in, account as `main` / `alt` / `?` (match the dmm id against older jsonl rows), never the dmm id itself. Never drop or rewrite old rows. A seed with no result still gets a row with the result columns left empty.
- Report the seed, the predicted amount and the real amount, and flag any mismatch against the slot table; a mismatch means `SEGMENTS` or the decode is wrong.
