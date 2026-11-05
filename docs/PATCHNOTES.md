# Kamihime Ability Bypass - Patch Notes

## Raid Hoster 1.17.0 / Leecher 2.4.0

- **Pick a wanted support summon.** `wantedSupports` lists eidolons by
  `summon_id`, minimum level and an ATK-% pattern on `effect_description`
  (uncap only shows there). The first row matching an entry, in list order, is
  taken on the shown tab, in both the screen walk and the API path; with no
  match it takes the first row of `fallbackElement` (default 5, light), then
  `supporterIndex`. Defaults: maxed Shuten-Doji (5065,
  lv 100, ATK 100%), then maxed Heavenly Light Catastrophe (5032, lv 150, ATK
  100%). The log names the supporter taken.

## Ability Script 1.16.9 / Quest Loop 1.1.7

- **Quest loop: shorter wait before Retry.** On the result screen Retry is
  pressed 1 s after it shows (was 3 s), pressed again at most every 4 s if
  the screen does not move on (was 10 s), and with no Retry drawn the loop
  navigates to the setup screen after 5 s (was 12 s). The wait for the
  battle's outcome is unchanged; it ends as soon as the outcome arrives.

## Ability Script 1.16.8

- **Off while a story plays.** On a story screen (router on `scenario/*`:
  harem scenes, story text) the script switches to Off, and back to the mode
  it was in once the story screen is left. The Off is temporary and not saved,
  so a reload during a story still loads the saved mode. A mode picked by hand
  during the story stays afterwards. Not while the Quest loop runs: its story
  quests keep Auto. The DMM copy is re-synced (it was still on 1.16.6) and the
  public build rebuilt.

## Ability Script 1.16.7 / Quest Loop 1.1.6

- **Panels open upwards at the bottom edge.** A panel whose bottom touches the
  bottom of the game frame is pinned there: expanding it, switching tabs or a
  growing log push it up instead of off the screen, and collapsing it drops
  the header back to the edge. Dragging it up unpins it. Panels are now kept
  fully on screen while dragged, not just the header. The pinned state is
  saved with the position. Same change in the Leecher, Hoster and Story
  Runner panels.

## Ability Script 1.16.6 / Quest Loop 1.1.5

- **Quest loop: leaves the result screen in a window without focus.** The
  result screen (q_003_1) was told apart from the battle by its `btn_retry` /
  `btn_back_top` being drawn. With the game window unfocused they were still
  undrawn 10 minutes on, so the loop kept reading the result screen as the
  battle and never pressed Retry (the run count stopped). It now reads the
  router fragment first (`quest/q_003...`), as the hoster does. If Retry still
  isn't drawn after `resultFallbackMs` (12 s), it navigates to the quest's
  setup screen (q_002) itself, which is where Retry goes.
- `kamihime_panel.user.js` removed; no longer used.

## Ability Script 1.16.5 / Panel 1.3.10 / Quest Loop 1.1.4

- **Quest loop: no ability delay on story and daily quests.** On entering a
  battle the loop reads `scene.getQuestType()`; for `main` (story) or `daily`
  it sets the ability script's `abilityDelayMs` to 0, and puts the old value
  (or the Leecher's getter) back on any other quest type and when the loop
  stops. `afterAttackDelayMs` is left alone.

## Ability Script 1.16.4 / Ability Bypass 2.2.5 / Panel 1.3.9 / Raid Hoster 1.16.1

- **Hold ends when the raid is won by others.** Recorded live: helpers killed
  the boss of a raid whose party was wiped, the client walked on to the result
  screen and claimed it (`next_state` -> `/result`) within 4 seconds, but the
  hold kept going. The result screen (q_003_1) still answers `getBattleId()`
  with the same battle, keeps the `#!battle` hash and even
  `battleWorld.characterAbilityList`, so the hold thought it was still in the
  battle. Its next check POSTed `/start` on the claimed battle (HTTP 500, the
  client's error popup) and reloaded the result screen. The hold now reads the
  router fragment (`quest/q_003...`) and ends as `result-screen`, counted as a
  win. Solo raids end by time running out, so they never hit this.
- **Hoster: the result screen is not a battle.** `currentBattleId` reads the
  same fragment, so the hoster leaves through `btn_back_top` and sends no help
  request (`/start`) from the result screen.
- **Dead enemies in `/start`.** A dead enemy's slot comes back as `{}` or `[]`,
  not with `hp: 0` (the client's `_checkEnemiesDownConditions`). The hold
  checked `hp <= 0`, so `enemy-dead` never fired. Empty slots now count as
  dead, the unverified-result check runs before `revived`, and `revived` needs
  an enemy still standing.

## Ability Script 1.16.2 / Ability Bypass 2.2.3 / Raid Hoster 1.15.2 / Panel 1.3.7 / Raid Runner 2.1.2

- **Hold lets go of a finished raid at once.** A wiped raid party's hold
  checked whether the scene had left only once every `holdReloadMs` (2 min).
  Once the raid ended and the hoster started the next one, the script still
  said `holding` on the old battle, so the hoster gave up on the new one as
  `not-engaged`. Now it checks every poll. A reload's rebuild counts as
  "still there" for up to `holdRebuildWaitMs`.
- **Hoster: no wasted Elixir after an API refill.** An item used through the
  API left the client's cached AP stale (AP 158, "Not enough AP!" for a
  100 AP raid), so the popup spent another Half Elixir. The cache is now
  cleared after a refill (`myselfInfoRepository.clearQuestPointCache()`, as
  the client's scenes do). Raid Runner does the same after a BP refill.
- **Hoster: start again after "Item used".** The client drops the start once
  the refill popup closes; the raid-list path now starts it again (up to two
  times) instead of falling through to q_002.
- **Hoster: q_002 fallback waits for the screen** instead of a fixed 2.6s.
  A slow build was reported as `not-on-setup`.
- **Hoster: goes into a started battle the client never showed.** If the start
  names a battle but no scene comes within `battleAppearMs`, it navigates
  there. Before, the run stopped on the open quest.
- Hoster: logs how the battle it was already in at the start of a run ended.
- Hoster and Panel refill cap (`maxRefillsPerRun`, `host_api.py`
  `MAX_REFILLS_PER_RUN`) raised from 4 to 1000, matching the Quest loop and
  Raid Runner.

## Ability Script 1.16.1

- Also runs on the DMM/FANZA (JP) client, `r.kamihimeproject.net`, next to
  Nutaku's `gnkh-api-r.prod.nkh.dmmgames.com`. The other userscripts got the
  same `@match` (patch version bumps).

## Kamihime Raid Runner 2.1.0 / Raid Hoster 1.15.0

Errors after a while of running: the Quest loop's fix (ability script 1.15.2)
ported to both, plus the client's error popups.

- **No pressing while the screen moves.** Every press waits until nothing has
  been pressed or navigated (the client's own navigations included, via a
  router hook) for `settleMs` (2s), and the same button isn't pressed again
  within `repressMs` (10s). Before, presses landed every 0.25-0.9s during a
  slow navigation, the same pattern that made the Quest loop error every 20-30
  runs.
- **The ability script walks out first.** After a battle's outcome, next/OK
  is pressed only if the battle scene is still up after `exitGraceMs` (20s);
  pressing alongside the ability script's own exit doubled navigations.
  No canvas tap while a pressed button may still be navigating.
- **No second join / start.** Once the join (`POST /a_battles/{id}`) or host
  (`/start`) has been sent, nothing is confirmed until it answers.
- **Error popups handled.** The client opens "Session error / Connection
  failed" on HTTP 401/440 and then leaves every request unanswered
  (`aborted_connection`), and "A server error occured" on 408. A watchdog
  presses their OK (the client's own reload / retry); a dead connection with
  no popup reloads the game. Every API call now times out after
  `apiTimeoutMs` (30s) instead of hanging.
- **Resume after a reload** (`resumeAfterReload`), as the Quest loop: a run
  that ends on a reload, an error popup or a dead connection starts again by
  itself. The scripts now also run on `components-pc/top/app.html`, where a
  reload lands, and press Start Game when a run is set to resume. Stop by
  hand, a stop with a reason, or a hoster run that finished doesn't resume.
  Keys `khRaid.running` / `khHost.running`.

## Kamihime Raid Runner 2.0.0 (`kamihime_raid.user.js`)

Brought up to the hoster's (1.14.1) battle handling, and the join rewritten
against the q_006 client code.

- **Rows are touched the client's way.** Each raid-request row's `quest_base`
  carries the API record on its touch listener; the runner calls
  `_touchRaidPanel(quest_base, record)` with it, so the client runs its own
  rank / max-joins / unconfirmed-results / BP checks before q_009. Emulating
  the touch was dropped: speed-rescue rows use a held-time listener whose long
  press POSTs a speed rescue. The regular tab (`tab_0`) is selected first,
  since q_006 opens on the last tab used.
- A popup raised while still on q_006 counts as a refusal: logged, closed, and
  unconfirmed results are claimed. q_009 refusals (`already_finished`,
  `already_participants_max`, `does_not_have_enough_bp`, ...) are read from the
  join response.
- **Cap is the server's now: 5** (`max_battle_count`, was 3 in raid.py).
  `maxConcurrentRaids: null` uses it; a number caps lower. In flight is
  `aQuestInfo.getJoinCount()` (joined raids plus your own hosted ones), and
  unclaimed results (`help_unverified_count`) take a slot until claimed, as in
  the client's own check.
- **Ability script states:** `holding`, `paused`, `stopped` and Off mode are
  handled as in the hoster (manual waits uncapped, `aborted` only after 8s,
  `post.live` battles left without pressing). The q_003_1 result screen no
  longer reads as a battle.
- **Wiped party:** `leaveOnHold` (on) leaves the raid joined and goes on
  joining, as raid.py did; off, it sits in the ability script's hold until
  the raid ends. A join made while the ability script is still in an earlier
  hold waits for it instead of failing as `not-engaged`.
- After a battle: MVP popup, then `btn_back_top`, else q_006 outright.
- A run stops when no ability script is installed, or after
  `maxStuckInARow` (2) battles in a row that never finished.
- **BP refill on by default**, with Energy Seeds only (`refillItemIds: [9]`,
  +1 BP each; Energy Leaf, item 8, left out). Before each join it uses exactly
  the seeds that raid's `battle_bp` needs, in one `useItem(a_item_id, num)`
  call; `maxRefillsPerRun` counts items. Only listed ids are ever used (an
  empty list used to mean any `bp_gain` item).
- Copy log button; panel rows show why a raid is skipped (rank, BP, own).
- Panel styled like the ability script's (see hoster 1.14.2 below), position
  kept in `khRaid.panelPos`.

## Kamihime Raid Hoster 1.14.2 (`kamihime_host.user.js`)

- **Panel looks like the ability script's:** 400px, black translucent,
  Consolas 11px, grey buttons, a `#222` header to drag by, buttons in one row.
- **Remembers where it was left.** Dragged by the header (pointer capture),
  clamped so the header stays on screen, saved to `khHost.panelPos` and put
  back on the next load; double-click the header to return it to the corner.
  Keystrokes on the panel no longer reach the game.

## Kamihime Ability Script 1.16.0

- **Script per boss.** The saved script (REC or Import, picked with Load)
  that Script mode runs on a boss is remembered for that boss, keyed by name
  and level (`khAbility.bossScripts`). The boss's next battle loads it and
  runs it in Script mode, even if the panel is in Auto; the panel goes back
  to Auto when that battle is over. A boss with nothing remembered plays in
  the panel's mode as before. Off, REC and the Quest loop are left alone.
- Loaded once per battle: a Load + Resume / Từ đầu inside it sticks, and the
  newly run script becomes the remembered one. Script text edited and not
  saved is never replaced (logged instead) and never remembered.
- A remembered script with no `fallback` line falls back to `auto` instead of
  pausing, since nobody may be watching.
- Panel row `<boss> Lv<n> → <script>`, with **Quên** to forget it. A
  remembered script that was deleted is dropped on the boss's next battle.

## Kamihime Ability Script 1.15.3 / Panel 1.3.5

- **Export starts with `fallback auto`.** The exported file's first line is
  always `fallback auto`; any fallback line in the script is dropped from the
  file. The editor text is unchanged.

## Kamihime Ability Script 1.15.2

- **Quest loop tab: Retry waits.** Retry is pressed only once the result
  screen has been up, with nothing pressed, for `retryDelayMs` (3 s), and
  pressed again only after `retryRepressMs` (10 s) if the screen hasn't moved.
  It used to go the moment the screen showed, and again every ~1.6 s while a
  slow navigation was still under way; the loop errored every 20-30 runs.
  Popups on the result screen are still dismissed while it waits.

## Kamihime Panel 1.3.4 / Quest Loop 1.1.2

- Same Retry delay as ability script 1.15.2.

## Kamihime Ability Script 1.15.1

- Comments trimmed to what the code can't say; no code change (checked:
  the non-comment lines are identical to 1.15.0).

## Kamihime Ability Script 1.15.0

- **Script lines for stamps and items.** `stamp <id>` sends that stamp (in a
  raid it can earn a Super Potion). `item sp` is a Super Potion (whole
  field), `item el` an Elixir, `item hp > P<n>` a Potion on one character.
  An item with none left, or one that would heal nobody, is skipped and the
  script goes on; so is a stamp or item the server refuses (not re-sent).
  A stamp's earned items are counted straight away, so `item sp` right after
  `stamp 99` sees the new potion.
- **REC records them.** A stamp sent by hand becomes `stamp <id>` (with the
  items it earned as a comment), and an item becomes `item sp` /
  `item el` / `item hp > P<n>` instead of the old "redo by hand" comment.
- **Elixir revives.** In Script mode, a wiped party whose next line is
  `item el` (with an Elixir left) runs that line before the battle is called
  lost. During a raid hold, using any item (by hand) ends the wait at once and
  re-checks whether the party is standing; if so the battle is re-armed and
  fought on, instead of staying a defeat until the next 2-minute check.
- **Team heal (1.14.0) is Auto mode only.** A script uses its own `stamp` /
  `item` lines; a battle a script hands to Auto gets it back.

## Kamihime Ability Script 1.14.0

- **Team heal: stamp, then Super Potion.** At the start of each turn (Auto)
  or before the next line (Script), when the field's total HP (sum of `hp`
  over sum of `max_hp`, slots 0-4, the fallen counting as 0) is under 50%,
  the script sends one stamp and then drinks a Super Potion (`cure-medic`,
  heals the whole field). Recorded live: `POST /a_battles/{id}/stamp`
  answers with `cure_item_status` and "Cure Medic earned!", and
  `POST /a_battles/{id}/cure-medic/use` heals without a `chara_pos`.
- At most one stamp per battle (`maxHealStampsPerBattle`), since every raid
  participant sees it; the counter survives a reload of the same battle.
  At most one check per turn. No potion is used when nobody alive is missing
  HP (a Super Potion does not revive) or none are left.
- Config: `emergencyHeal`, `emergencyHealRatio` (0.5), `healStampId` (99),
  `maxHealStampsPerBattle` (1).

## Kamihime Ability Script 1.13.1

- **`party` check runs on every new battle.** It used to be skipped whenever
  the pointer was past the first action line, and a Stop or a battle that ended
  while paused leaves the pointer mid-script. The next battle with another
  party then skipped the check and paused on a `P` line instead of falling
  back. It now runs on the first entry into each battle, whatever the pointer;
  a re-entry into the same battle still skips it past the first action.
- **`fallback auto` sticks for the battle.** After a fallback (or `end auto`)
  hands a battle to Auto, a re-entry into it (reload, re-arm) stays in Auto
  instead of resuming the script past a death it had already counted. Run /
  Resume on the panel, or picking a mode, takes it back.
- **`fallback auto` written in while paused** on a death or a wrong party now
  hands over on Resume, instead of carrying on with the script.
- **Từ đầu restarts for real.** It used to be refused while a line was being
  sent ("đang chạy, bấm Stop trước"), and while paused it carried on at L1 in
  place, with the old log and no party check. It now drops whatever the run is
  doing (sending, paused, or handed to Auto), clears the fight log, and
  re-enters the battle on the first line with a fresh state read and the
  `party` check. The retired run logs `aborted: restart`.
- Defaults: `abilityDelayMs` 1100 -> 1000, `afterAttackDelayMs` 2200 -> 2000.
  Quest loop tab: `maxRefills` 5 -> 1000 (Half Elixir per Start press).

## Kamihime Panel 1.3.2 (`kamihime_panel.user.js`)

- Same defaults as ability script 1.13.1: `abilityDelayMs` 1000,
  `afterAttackDelayMs` 2000, quest loop `maxRefills` 1000.

## Kamihime Quest Loop 1.1.1 (`kamihime_quest_loop.user.js`)

- `maxRefills` 5 -> 1000.

## Kamihime Ability Script 1.13.0

- **Quest loop folded in, as a second panel tab.** The panel now has an
  Ability tab (script editor, field, fight log) and a Quest loop tab (AP,
  runs, runs-to-do, Start/Stop, phase, Copy log, its own log). The loop is
  `kamihime_quest_loop.user.js` 1.1.0's screen logic unchanged: result ->
  Retry -> supporter -> Go to Quest -> battle, Half Elixir refills, defeat
  streak, stall fallback to the setup screen, resume after a reload. It reads
  the battle outcome straight off the shared state object.
- **The loop fights in Auto only.** Start switches the mode to Auto; while the
  loop runs, Script, Off and REC are refused until it is stopped.
- Same install guard as the standalone (`__khQuestLoopInstalled`): if the
  standalone loop or the panel's copy loads first, the tab says so and stays
  idle. Disable the standalone in Tampermonkey.
- Console: `khAbility.loop` / `window.khQuestLoop` (`start`, `stop`, `CONFIG`,
  `state`, `inspect`, `tick`, `setupParams`). localStorage keys are the
  standalone's, so the saved runs-to-do value and an interrupted run carry over.

## Kamihime Ability Script 1.12.1

- **`can_action: false` no longer ends a battle on its own word.** A raid has
  no stage info, so every refusal used to read as "battle over": the run
  stopped as `can_action-false` and walked a live battle out. A fresh read now
  decides:
  - boss dead, raid timer out, or no enemy in the state: over, walked out as
    before (`can_action-false`);
  - next stage loaded, or action allowed again: the run carries on;
  - still refused with the boss alive: `can_action-wait`, the battle is not
    left, and the main loop re-enters it after `resumeDelayMs` (counts against
    `maxResumesPerBattle`). Script mode resumes on the same line.

## Kamihime Panel 1.3.1 (`kamihime_panel.user.js`)

- Same `can_action` handling as ability script 1.12.1.

## Kamihime Ability Script 1.12.0

Raid end handling brought up to the priority script's (2.0).

- **Raid defeat holds until the raid ends.** A wiped party used to reload once
  and report `defeat` with the battle still open, so the hoster walked away and
  its next start was refused with `has_quest_in_progress`. It now holds (status
  `holding`, details in `window.__kamihimeAbilityPriority.holding`): every
  `holdReloadMs` (2 min) it checks whether the raid is over, reloads the scene,
  and re-sends the help request once the 5 minute cooldown is up.
  - Boss dead or a new unverified result in `/a_quest_info`: counted as a win
    (`result.won`, `result.wonAfterDefeat`), then walked out through the
    result screen.
  - Raid timer ran out: `result.expired`, walked out.
  - Party standing again: the battle is re-armed and fought; Script mode carries
    on from the line it was on.
  - `holdMaxMs` (65 min) caps it. `post.live` says whether the battle is still
    running server-side.
  - New keys: `holdOnRaidDefeat`, `holdReloadMs`, `holdMaxMs`,
    `holdSupportEveryMs`, `holdRebuildWaitMs`.
- **Stuck-exit reload is raid-only and followed up.** When the end screens will
  not walk out, a raid is reloaded and then walked out once more (the battle is
  settled by then, so nothing else pressed the rebuilt end screen). A non-raid
  battle is no longer reloaded: its re-POSTed `/start` fails and raises the
  client's error dialog.
- **The quest result screen counts as off the battle.** `quest/q_003_1` still
  answers `getBattleId()`, so walking out used to carry on there with
  `endBattle()`, two canvas taps and a reload. A visible `btn_back_top` or
  `btn_retry` now ends the walk-out.
- `result` is cleared when a battle is engaged, so the previous battle's outcome
  is never read as this one's.

## Kamihime Panel 1.3.0 (`kamihime_panel.user.js`)

- Same raid end handling as ability script 1.12.0: hold after a raid defeat,
  stuck-exit reload for raids only with a second walk-out, result screen counts
  as off the battle.

## Kamihime Ability Script 1.11.5

- **`party P2 <id> P3 <id> ...`** script line: the `party_members` id the
  script was written for at each position. Checked once when the script starts
  on a battle (not on a re-entry past the first action line); a position
  holding someone else triggers the `fallback` like a death would, so with
  `fallback auto` a script for another party hands the battle to Auto at once.
  P1 (the Soul) is never checked.
- REC writes the `party` line under the `# party:` header, every position but
  the Soul's, reserves included.
- `window.__kamihimeAbilityPriority.mode` publishes the panel mode
  (`auto` / `script` / `off`) for the raid hoster.

## Kamihime Raid Hoster 1.14.0 (`kamihime_host.user.js`)

Runs with `kamihime_ability_script.user.js` as well as the priority script.

- Ability script **Off** (picked by hand or REC's temporary Off), a Script run
  **paused** on a line, or a run **stopped** from the panel: the hoster no
  longer gives up with `not-engaged` or `timeout`. It logs that the battle is
  in your hands and waits without a cap until the battle is played out and
  left, or the bot picks it back up. The warning line says when the ability
  script is Off.
- `aborted` only counts as a battle's outcome after it has stayed for 8s
  (`abortedGraceMs`). A Script/Auto switch or a reload aborts the run and the
  next poll re-enters the same battle; before, the hoster could walk out of a
  battle in that gap.

## Kamihime Ability Script 1.11.4

- **`fallback none|continue|auto`** script line (one per script, best on the
  first line): what a death or a reserve taking a slot does. `none` pauses as
  before, `continue` carries on, `auto` hands the rest of the battle to Auto.
  Read on every death, so an edit made while paused applies to the next one.
- **Soul down locks summons**: Auto skips them, Script skips `U` lines with
  "Soul đã chết, không summon được", and the panel says so.
- Party block is back on the panel as a compact field view: one line per
  field member (HP, BU, `S1..S4` as `✓` / turns left / `ban` / `đk`), a
  summon line and a `Dự bị:` line.
- Log lines for abilities, summons and attacks end with the damage dealt to
  enemies (`dmg 4.78m`), summed from the response's `scenario[].damage`.
- **Load** is refused while a script is running (Stop or pause first) and
  always starts the loaded script at its first line.
- Picking a mode by hand while REC is on stops the recording, so the bot's
  own requests are never recorded as taps.
- REC: deaths and reserve swaps are noted as `# P3 X đã chết` /
  `# P3 X -> Y` comments next to the line that caused them; responses without
  a `scenario` are not recorded; a recording whose battle disappears (lost,
  retreated, raid finished elsewhere) stops itself as "rời trận"; the party
  header labels the job as `(Soul)`.

## 1.11.3

- **Auto no longer casts reserve (sub) skills.** `party_members` carries all 7
  members, reserves included with 0-cooldown abilities, and Auto walked all of
  them. Casters and heal/buff targets are now limited to field slots P1-P5 (soul/job + 4) and
  living members; a reserve that comes in takes the fallen member's slot.
- Script mode rejects `P6`/`P7` lines (and `> P6`/`> P7` targets) with
  "đang ở sub" instead of sending them.

## Kamihime Panel 1.2.1 (`kamihime_panel.user.js`)

- The `bản ghi` dropdown remembers the recording last loaded (picked or
  imported) in `khAbility.lastRecording` and shows it again after a reload,
  instead of jumping to the newest recording.

## Kamihime Panel 1.2.0 (`kamihime_panel.user.js`)

- **Script by difficulty removed.** The Host tab is back to plain hosting; the
  ability section no longer looks up quest difficulty or switches mode per
  battle. The stored `khPanel.difficultyScripts` key is simply ignored.
- Picking a recording in the Ability tab's `bản ghi` dropdown loads it straight
  into the editor; the Load button is gone. The confirm now only appears when
  the editor holds text no saved recording has, and cancelling it puts the
  dropdown back.

## Kamihime Panel 1.1.1 (`kamihime_panel.user.js`)

- Same reserve fix as ability script 1.11.3: Auto casts and heal/buff targets
  limited to P1-P5, Script rejects `P6`/`P7` with "đang ở sub".

## Kamihime Panel 1.1.0 (`kamihime_panel.user.js`)

- **Script by difficulty** in the Host tab: a checkbox plus one dropdown per
  raid difficulty (standard, expert, ultimate, ragnarok, malicious, cataclysm)
  listing the Ability tab's saved recordings, or Auto. When on, every new
  battle looks up its quest's difficulty; a mapped one loads that recording
  into the editor and switches to Script, any other switches to Auto.
- Applied once per battle id, so a mode picked by hand mid-battle survives a
  reload. Off (and REC's temporary Off) is never overridden, and a battle
  whose difficulty can't be read keeps the current mode.
- The difficulty comes from the quest data's `difficulty` field: the battle's
  quest id is taken from `scene.routerParams` or the client's navigation to
  the `battle` route, then looked up in `/a_quests?type=raid` (one read a
  minute at most). Non-raid quests are read once each with
  `GET /a_quests/{id}`; daily quests share some difficulty names, so a mapping
  applies to them too.
- An editor holding text that matches no saved recording is kept as
  `(editor trước khi đổi)` in the recordings list before being replaced.

## Kamihime Panel 1.0.0 (`kamihime_panel.user.js`)

The ability script (1.11.2), raid hoster (1.13.1) and quest loop (1.1.0) in
one file and one panel, styled like the ability script's: tabs **Ability**,
**Host** and **Quest loop**, each with the old panel's status dot. REC and
Auto / Script / Off stay in the header. The panel drags by its header,
collapses, and remembers its position, collapse state and open tab.

- Each section's logic is unchanged; only its panel code was rewritten to draw
  into its tab. The sections still talk through `__kamihimeAbilityPriority`,
  `khHost` and `khQuestLoop`.
- Install it instead of the three standalone scripts. Each section keeps its
  install guard, so a standalone copy that loads first takes the page and the
  tab says so.
- The ability section now clears `result` when it engages a battle, as the
  priority script does, so the hoster and quest loop never read the previous
  battle's outcome.
- The hoster refuses to start while the quest loop runs (the quest loop
  already refused the other way round).

## Kamihime Ability Script 1.11.2

- The panel can be dragged by its header bar. The position is kept across page
  loads (`khAbility.panelPos`) and clamped so the header stays on screen,
  including after a window resize. Double-click the header to put it back in
  the top-right corner.

## Kamihime Ability Script 1.11.1

- **Import** also saves the file to the recordings list under its file name, so
  it can be loaded again later. Re-importing a file of the same name replaces
  its entry.

## Kamihime Ability Script 1.11.0 (`kamihime_ability_script.user.js`)

Separate script: the Auto / Script / Off panel, plus this script's recorder.
It shares the install guard with the priority script, so only one of the two
runs per page.

- **REC** in the panel header records a battle played by hand as a script in
  the panel format (`# === T<n> ===` per turn, `P2 S1`, `P3 S2 > P1`, `U5`,
  `attack`, ending in `end auto`). A win saves it by itself; a click stops and
  saves. Saved recordings download as `.txt` and are listed under the editor
  (Load / Xóa). Battle items go in as comments, since the format has no item line.
- **Summon lines never pause.** A `U<n>` whose slot is on cooldown, missing or
  refused is skipped with a log line. A bare `U` uses whichever summon is ready.
- Ryomen Sukuna's built-in macro is converted to `userscripts/sukuna.txt`.

## 2.2.1

### Macros: a recorded summon that can't go is skipped

The supporter's eidolon is not part of the macro key, so a macro recorded with
one supporter is replayed with any other, whose summon cooldown can differ. A
recorded summon step whose slot is not ready, or that the server refuses, is
now skipped (logged as `macro turn N: summon P skipped`) and the replay carries
on with the next step. It used to drop the whole macro and fall back to auto.
Abilities, items and the attack still drop the macro when they can't be played.

## 2.2.0

### Macros: record a battle, replay it tap for tap

A `REC` button sits next to `EXEC/DRY`. Press it, play a battle by hand, and
the taps are saved as a macro for that raid + team. In EXEC, a battle whose
raid and team match a macro is played from it instead of the auto priority.

- **Key:** the boss `enemy_id` (the same on every run; battle and quest-run
  ids are fresh each time) plus the party as a set of member ids, order-free.
- **Recording:** hooks `kh.Api.InABattles` (`postAbilityJson`,
  `postAttackSummonJson`, `postUseItem`, `postAttack`), which every manual tap
  goes through. Only successful responses are kept, tagged with the turn they
  were sent on. The bot goes to DRY while recording and back afterwards. A win
  saves on its own; pressing the button again saves what is there. Saved in
  `localStorage` (`khAbility.macros`); a new recording replaces the old one for
  the same raid + team.
- **Replay:** each turn plays that turn's taps in the recorded order (abilities
  repeat within a turn when another resets their cooldown), potions included,
  then the recorded attack with its burst setting. A recorded heal/buff target
  is used while that member is alive, else the auto picker chooses.
- **Fallback to auto** for the rest of the battle when a step cannot be played
  as recorded (member missing, skill or summon not ready, no target, the server
  refuses it), and once the recording runs out. (2.2.1: summons are skipped
  instead.)
- **Built in:** Ryomen Sukuna (enemy 3404) with team J50 / 5375 / 5362 / 5428 /
  9003 / 5219 / 9011, a 10-turn manual win captured 2026-10-03.
- A `MACRO n/m` tag shows replay progress in the battle (`MACRO off` with the
  reason on hover once it falls back).
- Console: `khAbility.macros.list()`, `.get(key)`, `.remove(key)`,
  `.export()`, `.import(json)`; `khAbility.record.start()` / `.stop()`.

## 2.1.0

### EXEC/DRY toggle button

A small button in the top-right corner of the game frame flips
`CONFIG.execute` with one click: green `EXEC` acts, red `DRY` only reports.

- The choice is saved in `localStorage` (`khAbility.execute`) and outlives a
  page reload; `CONFIG.execute` is only the default before the first click.
- A battle already being fought finishes in the mode it started in.
- Switching to `EXEC` re-arms the unsettled battle on screen, so a battle that
  was only dry-run gets fought right away.
- Console: `khAbility.setExecute(true|false)`.

## 2.0.0

### Raid defeat: stay until the raid ends

A wiped party in a raid used to reload once and give up on the battle. It now
holds: every `holdReloadMs` (2 min) it checks whether the raid is over, reloads
the scene, and re-sends the help request once the 5 minute cooldown is up.

- Over when every enemy is at 0 HP, or a new unverified result shows up in
  `/a_quest_info`: counted as a win (`result.won`, `result.wonAfterDefeat`),
  then the battle is walked out through its result screen.
- Timer ran out: `result.expired`, walked out.
- Party standing again: the battle is re-armed and fought.
- Status is `holding` for the duration; `holdMaxMs` (65 min) caps it.
- `post.live` says whether the battle is still running server-side.

The hoster (1.8.0) waits through `holding` instead of walking away, and drains
each element lowest raid first before moving to the next.

## 1.7.0

### Ability selection now matches the game's auto mode

Rewritten against `kh.AutoScenario.Handler` from the game bundle.

- Availability respects `ready`, `ability_bans`, `ability_not_satisfied` and
  `is_condition_satisfy`, not just cooldown. Banned and unsatisfied abilities
  are no longer fired and rejected.
- Party-member targets are resolved for `heal`, `revive` and `buff` abilities.
  Previously every cast went out as `target: -1` with a null target, so
  single-target heals and revives were wasted. Abilities that need a target and
  cannot resolve one are now skipped, matching `_isAvailableAbility`.
- Selection re-evaluates after every cast instead of firing a list computed once
  per turn. Mirrors `_playAvailableAbility` - best ability within the first
  character that has one, reservoir tie-break, then re-derive.
- Priority table corrected to the real values: blue 1500, green 1400,
  yellow 1300, red 1200, black 1100, white 1000. Reload abilities (type 62)
  rank below all colours at 540/530/520/510 by slot.
- Enemy target now comes from `world.getTarget()` rather than a hardcoded `-1`.

### Reload safety

- Battle runs are keyed on `scene.__instanceId` instead of battle id. A reload
  keeps the same battle id, so the previous check never re-armed the loop.
- `stale()` is checked at six points across the cycle. A reload mid-run sets
  `aborted: 'scene-reloaded'` and exits cleanly instead of acting on a scene
  that is being torn down.
- Aborted runs stay eligible for re-entry, so a manual reload restarts the bot.
  Won and defeated battles are recorded in `settled` and not re-entered.

### Post-battle handling

- Win: reloads the battle scene, which returns the client to the menu.
- Defeat: sends a raid support request, then reloads.
- Support requests skip targets that are not `usable`, are not sent outside
  raids, and respect the server's five minute cooldown.
- `result.defeated` is set only on real party wipes, so network errors no longer
  trigger a support request or a reload.

### Request volume

- Removed the per-ability `GET /start`. `POST /ability` and `POST /summon_attack`
  already return the same `status` block, which is now folded back into the
  working state.
- Net effect is one request per ability, unchanged from before the rewrite.
  A full re-fetch happens only when a party member has died and a revive target
  may be needed.

### Config

New keys: `reloadOnWin`, `reloadOnDefeat`, `supportRequestOnDefeat`,
`reloadDelayMs`.

Unchanged: `abilityDelayMs`, `afterAttackDelayMs`.

### Known gaps

- `forceBurst: true` overrides both the in-game burst toggle and
  `status.burst_bans`.
- `maxAbilitiesPerCycle` is 99. Now that selection re-evaluates, a
  cooldown-reduction ability can legitimately extend a turn's chain further than
  before. Lower it if a cycle runs long.
