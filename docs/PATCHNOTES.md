# Kamihime Ability Bypass - Patch Notes

## 1.11.3

- **Auto no longer casts reserve (sub) skills.** `party_members` carries all 7
  members, reserves included with 0-cooldown abilities, and Auto walked all of
  them. Casters and heal/buff targets are now limited to field slots P1-P5 (soul/job + 4) and
  living members; a reserve that comes in takes the fallen member's slot.
- Script mode rejects `P6`/`P7` lines (and `> P6`/`> P7` targets) with
  "đang ở sub" instead of sending them.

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
