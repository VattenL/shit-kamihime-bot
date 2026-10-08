# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Automation for the browser game Kamihime Project (Nutaku/DMM, a cocos2d-js client). Three independent families drive the same game in different ways; see README.md for the per-script tables and CLI flags.

## Commands

No build step, test suite or lint config. Windows only for the screen bots.

```bash
.venv\Scripts\activate                      # interpreter configured in .vscode/settings.json
python bots/screen/host.py                  # screen bot (ESC kills, Space pauses)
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
- `kamihime_quest_loop.user.js` (port of `elem.py`) reads the same state object the same way as the hoster, and is the one script that presses `btn_retry` on purpose (result screen, off-battle only).
- `.android` / `.safari` variants are separate ports of the ability script and don't pick up changes automatically.

## Game-client facts the code depends on

- API access: `kh.createInstance('apiABattles')._http.get/post({ url, json })` carries session headers; responses are unwrapped via `res.body ?? res`. Most `kh.createInstance(...)` singletons are rebuilt on every navigation, so hooks on them (e.g. `watchQuestStarts`) have to be re-armed after each navigation.
- A battle scene is one whose running scene has `getBattleId()`. A reload (`battleWorld().reloadBattle(false)`) keeps the battle id but changes `scene.__instanceId`, so scene identity is tracked by `__instanceId`.
- The quest result screen (`quest/q_003_1`, `btn_back_top` + `btn_retry`) also answers `getBattleId()` and keeps the `#!battle/:id` hash, so "has getBattleId" alone mistakes it for a battle. `btn_retry` there navigates to `quest/q_002` (supporter list) for the same quest.
- Scenes hold every popup pre-built and hidden. Widget lookups must check the whole ancestor chain is visible (`visibleChain`). Button pressing is **allow-list only** (`ADVANCE_BUTTONS` / `NEVER_PRESS`): pressing arbitrary `btn_*` has hit `btn_retry` (re-runs the quest) and `btn_withdrawal`.
- `raid_quest_lists` is keyed by element type, not tab order: 4 = dark, 5 = light, 8 = phantom (drawn in tab 6), 6 = untabbed leftovers.
- Only one quest may be open per account; a start while one is open answers 200 with `cannot_progress_info.type = has_quest_in_progress`.
- Captured request/response shapes are in `data/fight_api_calls_*.json`.

## Conventions

- Bump `@version` in a userscript's header when changing it; ability-script changes get an entry in `docs/PATCHNOTES.md`.
- Comments in the userscripts record *why* (observed client behaviour, bundle method names, past failures). Keep that style and don't strip them.
- `api_dumps/`, `.sniff-profile/`, `.sniff-out.json` and `.env` contain live session tokens/cookies. They're gitignored; never commit, paste or upload them.
- `shit-kamihime-bot/` is an archived older version; don't edit it.
