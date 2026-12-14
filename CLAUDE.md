# CLAUDE.md

Automation for Kamihime Project (Nutaku/DMM, cocos2d-js client). Three independent families drive the same game; README.md has per-script tables and CLI flags.

## Commands

No build, tests or lint. Screen bots are Windows only.

```bash
python bots/screen/host.py                  # screen bot (ESC kills, Space pauses); system Python 3.11, no venv
python bots/api/host_api.py --browser zen   # API bot on the game open in Zen, read-only dry run by default
python bots/api/host_api.py --browser zen --execute
python bots/api/api_sniffer.py --zen --tag x     # record traffic + run ad-hoc JS in the live game
node --check userscripts/kamihime_host.user.js   # only check available for userscripts
```

Userscripts are installed into Tampermonkey by hand and can't be run from here: verify by reasoning + `node --check`, and say so.

## Live game (Zen bridge, not Playwright)

Anything that needs the running game (probe an API, read state, sniff traffic, catch a seed, run an API bot) goes through the bridge, never a Playwright launch: the user keeps the game open in Zen with `kamihime_bridge.user.js` installed.

- Start the Python script in the background (`run_in_background`) and read its log; don't open a browser or ask the user to log in. Bots: `--browser zen`; sniffer: `--zen`. The script waits for the game frame to connect (up to ~30 s, the userscript's retry backoff); if nothing connects, ask the user to open/reload the game in Zen.
- Ad-hoc JS in the game frame: keep `api_sniffer.py --zen` running, write a function body to `.sniff-cmd.js` (`return` the value, `await` allowed via `return (async () => ...)()`), read `.sniff-out.json` (`ok`, `result` / `error`). Or a scratch script using `zen_bridge.Bridge` + `kh_browser.Game`.
- One script at a time: they all bind 127.0.0.1:47615 (`--bridge-port` changes it, but the userscript only dials 47615). Stop the sniffer before starting a bot.
- Read-only first (dry run / GETs). `--execute` or any POST/PUT spends AP/items or moves the real account: confirm with the user before running it.
- Over the bridge there are no request headers (session tokens never leave the page) and the frame only sees its own XHR/fetch; `token_ttl.py` refuses `zen`. Playwright (`--browser chromium/firefox`, `--attach`) only when the user asks for it.

## Architecture

**`bots/screen/`**: pixel bots on `screen_grab.py` (OpenCV template matching on `resource/*.png`, scale calibration in `.env`, pyautogui cursor). Templates are named `resource\foo.png`; `_template()` resolves them against the repo root. These bots define "the flow" the newer code ports (e.g. `raid.py`'s `unconfirmed.png` → `batch_check.png`). Multi-match goes through `_group_matches` (keeps single-pixel hits, reading order, which `click_specific_occurrence`'s index relies on); masked `TM_CCOEFF_NORMED` through `_drop_nonfinite` (inf/NaN reads as a perfect match). A bigger cleanup was deferred; the six copied scaling blocks are known duplication, don't refactor unasked.

**`bots/api/`**: Playwright bots evaluating JS in the game frame. `kh_browser.py` = plumbing + `JS_*` payloads; `host_api.py` / `raid_api.py` port the screen bots; `--inject` loads the userscripts. Playwright can't drive Zen: `--browser zen` (and `api_sniffer.py --zen`) instead serve `zen_bridge.py` on ws://127.0.0.1:47615 and run the same payloads through `userscripts/kamihime_bridge.user.js` in the open game (Origin allow-list, no request headers sent; `BridgePage`/`BridgeContext` stand in for Playwright's Page/Context).

**`userscripts/`**: Tampermonkey, `@sandbox raw`, direct `kh` / `cc` access. Cross-script contracts (renaming any key/field/status breaks the other side):
- **Ability script** (`kamihime_ability_script.user.js`; older `kamihime_ability_priority.user.js`) polls and fights any unclaimed battle scene. Publishes `window.__kamihimeAbilityPriority` = `{ status, lastBattleId, result, holding, config }`. Statuses: `running`, `resuming`, `holding` (wiped raid party waiting for raid end), `complete`, `aborted`, `stalled`, `error`.
- **Hoster** (`kamihime_host.user.js`, gitignored) walks raid list q_011 → setup q_009/q_002 → battle, then waits on that object: `ABILITY_BUSY` statuses = not done; `result.won` / `result.defeated` / `post.live` decide how to leave.
- `config` is the ability script's live `CONFIG`, re-read at every use. Hoster sets `supportRequestOnDefeat = false` and sends help itself (friends 5 min, everyone 10 min after raid open, from `time_left` vs 2 h); Leecher swaps `abilityDelayMs` / `afterAttackDelayMs` for random 3-6.7 s getters. Both restore on stop.
- Leech on defeat (hoster `leechOnDefeat`): on `holding`, hoster sends one help to everyone, goes to q_006, calls `khRaid.start({ byHost: true })` (no `khRaid.running`, so a reload ends it). It watches `/a_quest_info` until the quest closes or has an unverified result, then `khRaid.stopWhenIdle()` and resumes hosting. Contract: `khRaid.start/stop/stopWhenIdle/state.running`.
- Per-raid scripts: hoster panel stores `quest_id -> 'auto' | recordings id` in `khHost.scriptPlans` (Host) / `khRaid.scriptPlans` (Leech). On engage the ability script asks `khHost.planFor(battleId)` then `khRaid.planFor(battleId)` → `{ mode: 'auto' } | { mode: 'script', recId, name } | null`, non-null only for a battle that script started (`lastStart`) or joined (request list `a_battle_id -> quest_id`).
- Script map (ability panel ⚙ settings popup): `khAbility.bossScripts` = `{ 'Name Lv120': { recId | 'auto', party?: 'A9', at } }` and `khAbility.partyScripts` = `{ 'A9': { recId, at } }`. Entries only come from the map (`pinned` on pre-1.19.2 entries is ignored). Party label = index into `/a_parties/list` `a_party_ids` (12 per group A-G); party in use = `selected_order_number`. Engage order: boss entry (skipped if its `party` isn't in use) > per-raid `planFor` > party entry > editor; the pick loads over the editor without asking (unsaved text kept as recording id `draft`). Hoster/Leecher pick `bossScripts[key].party` before starting, using `khAbility.questBosses` (`quest_id -> boss key`) learned via `khHost.noteBoss` / `khRaid.noteBoss(battleId, key)`, called by the ability script on engage.
- `kamihime_quest_loop.user.js` (port of `elem.py`) reads the state object like the hoster; the only script that presses `btn_retry` on purpose (result screen, off-battle). The ability script carries a copy as its Quest loop tab (Auto only): loop screen-logic changes go in both.
- Variants: `.android` / `.safari` are separate ports, not auto-updated. Ability script, hoster, Leecher `@match` both Nutaku and DMM (`r.kamihimeproject.net`), so no DMM copy. Generated builds, never edit directly, rebuild after changing the source (builds fail loudly on moved anchors): `kamihime_ability_script.public.user.js` (no Quest loop, `python tools/build_ability_public.py`), `kamihime_ability_script.ios.user.js` (`python tools/build_ability_ios.py`), and `*.ios.user.js` for hoster/Leecher/speed/story (`python tools/build_userscripts_ios.py`). iOS = Safari + Userscripts app; iPhone gets the SP client (`components-sp/game/app.html`, touch, same `kh` API); Desktop mode breaks it.

## Game-client facts

- API: `kh.createInstance('apiABattles')._http.get/post({ url, json })` carries session headers; unwrap `res.body ?? res`. Most `kh.createInstance(...)` singletons are rebuilt on navigation: re-arm hooks (e.g. `watchQuestStarts`) after each.
- Battle scene = running scene with `getBattleId()`. A reload keeps the battle id but changes `scene.__instanceId`; track identity by `__instanceId`.
- Result screen (`quest/q_003_1`, `btn_back_top` + `btn_retry`) also answers `getBattleId()` and keeps `#!battle/:id`. Detect it by router fragment `/^quest\/q_003/`, not buttons (undrawn for minutes in an unfocused window). Its `btn_retry` goes to `quest/q_002` for the same quest.
- Scenes pre-build every popup hidden: widget lookups must check the whole ancestor chain (`visibleChain`). Button pressing is **allow-list only** (`ADVANCE_BUTTONS` / `NEVER_PRESS`); arbitrary `btn_*` has hit `btn_retry` and `btn_withdrawal`.
- `raid_quest_lists` keyed by element type, not tab: 4 dark, 5 light, 8 phantom (tab 6), 6 untabbed leftovers.
- One open quest per account; starting another answers 200 with `cannot_progress_info.type = has_quest_in_progress`.
- Captured request/response shapes: `docs/API_CAPTURES.md` (every endpoint seen in the 2026-09..11 sniffer logs, keys only; the logs were deleted 2026-11-27) and `data/fight_api_calls_*.json`. Need values or a new flow: sniff again (`api_sniffer.py --zen`).

## Game database

"The db" (eidolon/weapon/character names, series, max levels, uncaps) = JP wiki https://wikiwiki.jp/kamiprodb/ (e.g. `/kamiprodb/幻獣/SSR/光`, one page per eidolon). Match game data by `summon_id`, not name (wiki is Japanese, Nutaku names differ).

## Conventions

- Bump `@version` on every userscript change; ability-script changes get a `docs/PATCHNOTES.md` entry.
- Userscript comments: terse, only what the code can't say (observed client behaviour, bundle method names, a past failure that dictates design). No narrative.
- `api_dumps/`, `.sniff-profile*/`, `.sniff-out*.json`, `.env` hold live session tokens: gitignored, never commit, paste or upload.

## Roulette seeds

Goal: enough login-roulette seeds to work out the server's pick (`docs/ROULETTE.md`). When asked to catch the seed:

- Run `python bots/api/api_sniffer.py --zen --tag seed-YYYYMMDD` in the background (the game open in Zen; jsonl `profile` = `zen`). User presses Start and enters mypage; seed comes with the day's first `PUT /a_mypage/next_login_bonus`. Wait for the spin so the server's `amount` is recorded.
- `roulette.watch` appends raw records to `data/roulette_seeds.jsonl` (gitignored, has dmm ids). Then **always add every new seed to `data/roulette_seeds.csv`** (tracked): one row per seed, result merged, account `main` / `alt` / `?` (match dmm id against older jsonl rows; a `zen` row with no dmm id: ask which account), never the dmm id. Never drop or rewrite old rows; a seed without result still gets a row with empty result columns.
- Report seed, predicted and real amount; flag any mismatch against the slot table (means `SEGMENTS` or the decode is wrong).
