// ==UserScript==
// @name         Kamihime Ability Bypass
// @namespace    local.kamihime.tools
// @version      2.2.5
// @description  Use ready abilities by color priority, then attack each turn.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(async () => {
  'use strict';

  const CONFIG = {
    execute: true,
    maxCycles: 100,
    maxAbilitiesPerCycle: 99,
    pollMs: 1000,
    abilityDelayMs: 1000,
    afterAttackDelayMs: 2000,
    forceBurst: true,
    // Post-battle. A finished battle is left the way the client leaves it: press
    // next/OK, which posts /a_quests/{id}/next_state then /a_battles/{id}/result
    // and walks the reward screens. reloadBattle() is NOT that -- it re-POSTs
    // /a_battles/{id}/start, and on a finished non-raid battle (story episode,
    // daily) that call fails and the client raises its own error dialog, which
    // is what broke clearing an episode and batch claiming the rewards.
    exitOnFinish: true,
    exitTimeoutMs: 45000,
    exitPressMs: 900,
    // Press ceilings. The result screens hand back the same widget for as long as
    // they are up, so without these one button gets pressed dozens of times.
    maxPressesPerButton: 3,
    maxExitPresses: 12,
    maxCanvasTaps: 2,
    // Reload is only the fallback for a battle that will not walk out, and for a
    // raid defeat, where the battle stays open and a rebuild re-arms it.
    reloadOnStuckExit: true,
    supportRequestOnDefeat: true,
    reloadDelayMs: 1500,
    // A wiped party in a raid does not end the raid: the boss is still up and the
    // other participants can kill it, which is a win for us too. Stay in the
    // battle, reload every holdReloadMs to pick up the current state, and walk out
    // through the result screen once the raid is over. holdMaxMs covers the
    // 60 minute raid timer with room to spare.
    holdOnRaidDefeat: true,
    holdReloadMs: 2 * 60 * 1000,
    holdMaxMs: 65 * 60 * 1000,
    // The server's help-request cooldown is five minutes per target.
    holdSupportEveryMs: 5 * 60 * 1000,
    holdRebuildWaitMs: 20000,
    // A run that ends without a win or a defeat (turn guard, cycle cap) performs
    // no reload, so the scene token never changes and the main loop would never
    // re-enter. Re-arm instead, bounded per battle.
    resumeOnStall: true,
    resumeDelayMs: 4000,
    maxResumesPerBattle: 30,
    // Consecutive request failures that retire a battle instead of re-arming it.
    // Without this, a battle that is already over gets re-entered every
    // resumeDelayMs and every rejected request pops the client's error dialog.
    maxErrorsPerBattle: 3
  };

  // Auto mode priority, verbatim from kh.Ability's table in the game bundle.
  // Reload abilities rank BELOW every colour and score by slot (getIndex() + 1).
  const AUTO_PRIORITY_COLOR =
    { blue: 1500, green: 1400, yellow: 1300, red: 1200, black: 1100, white: 1000 };
  const RELOAD_ABILITY_PRIORITY = { 1: 540, 2: 530, 3: 520, 4: 510 };
  const RELOAD_ABILITY_TYPES = [62];
  const COLOR_NAMES = {
    1500: 'blue', 1400: 'green', 1300: 'yellow', 1200: 'red', 1100: 'black',
    540: 'cooldown_reduction', 530: 'cooldown_reduction',
    520: 'cooldown_reduction', 510: 'cooldown_reduction'
  };
  const POSITION_PRIORITY = [0, 1, 2, 3, 4, 5, 6];
  const DEFEAT_COMMANDS = ['lose', 'defeat', 'failed', 'game_over', 'party_wipe'];

  // Buttons that advance a finished battle, recorded live: btn_next is the one
  // the battle-end screen uses. This is an ALLOW LIST and stays one -- pressing
  // any btn_* instead hit btn_attack, spammed btn_stamp at the other players and
  // then held down btn_retry, which is "challenge again" and re-runs the quest.
  const ADVANCE_BUTTONS =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];
  // Second gate, in case one of those names ever doubles as something else.
  const NEVER_PRESS =
    /cancel|black|close|back|return|dismiss|delete|retire|withdrawal|restart|quit|exit|skip|tweet|share|menu|option|help|setting|retry|again|repeat|attack|stamp|chat|sound|coin|log$|node|burst|summon|auto|speed|order|target|reload|rescue|request|shop|gacha|friend/i;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const shuffled = (list) => {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  if (window.__kamihimeAbilityPriorityInstalled) return;
  window.__kamihimeAbilityPriorityInstalled = true;

  // The EXEC/DRY button's last choice survives a page reload; CONFIG.execute is
  // only the default for a browser that has never pressed it.
  const EXECUTE_KEY = 'khAbility.execute';
  try {
    const saved = localStorage.getItem(EXECUTE_KEY);
    if (saved === 'true' || saved === 'false') CONFIG.execute = saved === 'true';
  } catch (_) {}
  window.__kamihimeAbilityPriority = { status: 'waiting-for-battle', config: CONFIG };

  const hasGame = () => typeof cc !== 'undefined' && typeof kh !== 'undefined';
  // Battle scenes expose getBattleId(); mypage, the quest lists and the reward
  // screens do not.
  const activeScene = () => {
    if (!hasGame()) return null;
    const scene = cc.director.getRunningScene();
    return scene && typeof scene.getBattleId === 'function' ? scene : null;
  };
  const unwrap = (response) => response?.body || response;

  // Scene identity. sceneManager.reloadScene() calls scene.renew(), which does
  // `new this.constructor(...)`, so __instanceId changes on every reload. The
  // battle id does NOT change, so it cannot be used to detect a reload.
  const sceneToken = () => activeScene()?.__instanceId ?? null;

  // battleWorld is a DI singleton (kh.di.battleSingletonDependencyList), so the
  // instance survives a reload and is re-initialised in place. isReloaded() is
  // set by reloadBattle() and cleared by _resetReload() as the last step of scene
  // init, making it an exact "rebuild in progress" flag.
  const battleWorld = () => kh.createInstance('battleWorld');
  const isRebuilding = () => {
    try { return battleWorld().isReloaded() === true; } catch (_) { return false; }
  };

  // The result screen (q_003_1) keeps the battle's getBattleId(), the #!battle
  // hash and battleWorld.characterAbilityList; only the router fragment moves.
  // A hold that missed it kept POSTing /start on a claimed battle (500).
  const onResultRoute = () => {
    try {
      return /^quest\/q_003/.test(String(kh.createInstance('router').getCurrentFragment?.() || ''));
    } catch (_) { return false; }
  };

  // A scene that merely exists is not a battle we can act in: mid-rebuild, or a
  // battle whose UI has not been built yet (the opening scenario of a story
  // episode), and every request would be premature. characterAbilityList is the
  // client's own readiness signal.
  const engageable = (scene) => {
    if (!scene || isRebuilding()) return false;
    if (!Number.isFinite(Number(scene.getBattleId?.()))) return false;
    try { return !!battleWorld().characterAbilityList; } catch (_) { return false; }
  };

  // Same sequence KHRaidReloadButton._onReload fires.
  const doReload = () => {
    try { kh.createInstance('scenarioPlayer').clearScenarioQueue(); } catch (_) {}
    try { kh.createInstance('pubsubBattle').removeAllEventListeners(); } catch (_) {}
    battleWorld().reloadBattle(false);
  };

  // A scene carries every popup it can ever show, built and hidden, so only a
  // widget whose whole ancestor chain is visible is really on screen.
  const visibleChain = (node) => {
    for (let n = node; n; n = n.getParent?.()) {
      if (n.isVisible && !n.isVisible()) return false;
    }
    return true;
  };

  // extractCurrentTouchEvent is the game's own helper; the callback/selector
  // fallbacks cover buttons that leave _touchEventCallback null.
  const pressWidget = (widget) => {
    if (!widget) return false;
    try { widget.extractCurrentTouchEvent().emulateTouchEnded(); return true; } catch (_) {}
    try {
      if (typeof widget._touchEventCallback === 'function') {
        widget._touchEventCallback(widget, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) {}
    try {
      if (typeof widget._touchEventSelector === 'function') {
        widget._touchEventSelector.call(widget._touchEventListener, widget, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) {}
    return false;
  };

  // Every visible, enabled advance button on screen, best name first. `accept`
  // lets the caller drop a button it has already pressed its fill of.
  const advanceButtons = (accept) => {
    const found = [];
    const walk = (node) => {
      if (!node) return;
      const name = node._name;
      if (typeof name === 'string' && ADVANCE_BUTTONS.includes(name) && !NEVER_PRESS.test(name)
        && visibleChain(node) && (node.isEnabled ? node.isEnabled() !== false : true)
        && (!accept || accept(name))) found.push(node);
      (node.getChildren?.() || []).forEach(walk);
    };
    try { walk(cc.director.getRunningScene()); } catch (_) { return []; }
    return found.sort((a, b) =>
      ADVANCE_BUTTONS.indexOf(a._name) - ADVANCE_BUTTONS.indexOf(b._name));
  };

  const pressAdvance = (accept) => {
    for (const node of advanceButtons(accept)) if (pressWidget(node)) return node._name;
    return null;
  };

  // Debug aid: every visible button on screen, allow-listed or not, so an
  // unknown screen can be pinned from the console without guessing.
  const screenButtons = () => {
    const out = [];
    const walk = (node) => {
      if (!node) return;
      if (typeof node._name === 'string' && /^btn/i.test(node._name) && visibleChain(node)) {
        out.push(node._name);
      }
      (node.getChildren?.() || []).forEach(walk);
    };
    try { walk(cc.director.getRunningScene()); } catch (_) {}
    return out;
  };

  // Last resort for a screen that advances on a tap ANYWHERE rather than through
  // a named button, which several of the reward screens do. The PC client has
  // cc.sys.isMobile false and registers mouse handlers only, so a synthetic
  // mousedown/up/click on the canvas is exactly what a real tap looks like to it.
  const clickCanvas = () => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    const box = canvas.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    for (const type of ['mousedown', 'mouseup', 'click']) {
      canvas.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, view: window, button: 0,
        buttons: type === 'mousedown' ? 1 : 0, ...at
      }));
    }
    return true;
  };

  // Raid support ("rescue") request. Drops targets that are not currently usable;
  // the server enforces a 5 minute cooldown per target.
  const sendSupportRequest = async () => {
    const scene = activeScene();
    if (!scene) return { skipped: 'no-scene' };
    const questType = scene.getQuestType();
    if (!/raid/i.test(String(questType))) return { skipped: 'not-raid' };
    const api = new kh.Api.InABattles();
    const status = unwrap(await api.getHelpRequestPossibility(questType));
    if (status.raid_full) return { skipped: 'raid_full' };
    const all = status.to_all?.status === 'usable';
    const friends = status.to_friends?.status === 'usable';
    const union = status.to_union_members?.status === 'usable';
    if (!all && !friends && !union) return { skipped: 'on_cooldown', status };
    // Prefer the game's own object so the in-game popup state stays in sync.
    let helpStatus = null;
    try { helpStatus = kh.createInstance('raidHelpRequestStatus'); } catch (_) {}
    const response = (helpStatus && helpStatus.requestHelp)
      ? await helpStatus.requestHelp(all, friends, union)
      : await api.postHelpRequest(all, friends, union, questType);
    return { sent: { all, friends, union }, result: unwrap(response) };
  };

  /**
   * Walk out of a finished battle through the client's own end sequence.
   *
   * kh.NextButton.emulateNextButtonPress is the "battle finished, tap to
   * continue" press and endBattle() is its programmatic equivalent, tried once if
   * pressing gets nowhere. Everything after that is the reward screens, which are
   * plain popups, so keep pressing until the battle scene is gone.
   */
  const exitBattle = async () => {
    const out = { pressed: [], left: false };
    try {
      if (kh.NextButton?.emulateNextButtonPress) {
        kh.NextButton.emulateNextButtonPress();
        out.pressed.push('NextButton');
      }
    } catch (_) {}
    const deadline = Date.now() + CONFIG.exitTimeoutMs;
    const used = new Map();
    let endTried = false;
    let taps = 0;
    let misses = 0;
    // Every press is capped, per button and in total. A screen that does not move
    // will happily hand back the same button forever, and the last version pressed
    // one 43 times before the timeout saved it.
    while (Date.now() < deadline && out.pressed.length < CONFIG.maxExitPresses) {
      if (!activeScene()) { out.left = true; break; }
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        used.set(hit, (used.get(hit) || 0) + 1);
        out.pressed.push(hit);
        misses = 0;
      } else {
        misses += 1;
        // Nothing left to press. Report what IS on screen once -- the widget names
        // are the only thing this path needs -- then try endBattle() and a tap.
        if (misses === 1) {
          out.seen = screenButtons();
          console.warn('[Kamihime] nothing to press; buttons on screen:', out.seen);
        }
        if (!endTried) {
          endTried = true;
          try { battleWorld().endBattle(); out.pressed.push('endBattle'); } catch (_) {}
        } else if (taps < CONFIG.maxCanvasTaps && clickCanvas()) {
          taps += 1;
          out.pressed.push('canvas-tap');
        } else break;
      }
      await sleep(CONFIG.exitPressMs);
    }
    out.left = out.left || !activeScene();
    // Reload only while a battle scene is genuinely still up: off one, reloadBattle
    // throws inside the client (observed: _adviceBalloonController is null).
    if (!out.left && activeScene() && CONFIG.reloadOnStuckExit) {
      try { doReload(); out.reloaded = true; } catch (error) { out.reloadError = String(error); }
    }
    return out;
  };

  const waitRebuilt = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (engageable(activeScene())) return true;
      await sleep(500);
    }
    return false;
  };

  // GET /a_quest_info. has_own_unverified / help_unverified_count are how the
  // client learns a raid ended while its player was not acting in it.
  const questInfo = async () => {
    try {
      const http = kh.createInstance('apiABattles')._http;
      return unwrap(await http.get({ url: '/a_quest_info' }));
    } catch (_) { return null; }
  };

  const partyWiped = (state) => {
    const members = state?.status?.party_members || [];
    return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
  };

  // A dead enemy's slot comes back as {} or [], not hp 0 (the client's
  // _checkEnemiesDownConditions). A finished raid's /start also reports the
  // party at full HP, so 'revived' is only read with an enemy still up and
  // after the unverified check.
  const enemyDown = (e) => e == null || typeof e !== 'object' || !Object.keys(e).length
    || (e.hp != null && Number(e.hp) <= 0);

  // Whether a raid we can no longer act in has ended, and how:
  //   'enemy-dead'     -- every enemy slot is empty or at 0 HP; somebody finished it.
  //   'result-pending' -- a new unverified result appeared since the hold began.
  //                       The raid is over; the server does not say who won.
  //   'expired'        -- the raid timer ran out with the boss alive.
  //   'revived'        -- our party can act again, so the fight is back on.
  // null while the raid is still running.
  //
  // `watchRevive` is off when the hold began on a party that was NOT all at 0 HP
  // (a defeat reported by scenario command alone): "alive" would then be true
  // from the first check and bounce straight back into the fight.
  const raidVerdict = async (questType, baseline, watchRevive) => {
    if (onResultRoute()) return 'result-screen';
    let fresh = null;
    try { fresh = unwrap(await new kh.Api.InABattles().getStart(questType)); } catch (_) {}
    let revived = false;
    if (fresh) {
      const enemies = Array.isArray(fresh.enemy) ? fresh.enemy : [];
      if (enemies.length && enemies.every(enemyDown)) return 'enemy-dead';
      const secs = Number(fresh.raid_info?.time_left?.seconds ?? fresh.time_left?.seconds);
      if (Number.isFinite(secs) && secs <= 0) return 'expired';
      revived = watchRevive && !partyWiped(fresh) && fresh.can_action !== false
        && enemies.some((e) => !enemyDown(e));
    }
    const info = await questInfo();
    if (info && baseline) {
      if (info.has_own_unverified && !baseline.has_own_unverified) return 'result-pending';
      if (info.in_progress?.is_unverified && !baseline.in_progress?.is_unverified) {
        return 'result-pending';
      }
      if (Number(info.help_unverified_count) > Number(baseline.help_unverified_count)) {
        return 'result-pending';
      }
    }
    return revived ? 'revived' : null;
  };

  /**
   * Sit in a raid whose party was wiped until the raid itself ends.
   *
   * Every holdReloadMs: bail if the scene left on its own, ask the server whether
   * the raid is over, and otherwise reload the scene -- the same thing the
   * in-game reload button does -- and re-send the help request once its cooldown
   * is up. Runs inside runBattle, so the main loop cannot re-engage the rebuilt
   * scene meanwhile; status 'holding' tells the hoster the battle is not done.
   */
  const holdAfterDefeat = async (battleId, questType, lastSupportAt) => {
    const self = window.__kamihimeAbilityPriority;
    const hold = { since: Date.now(), reloads: 0, checks: 0, supports: 0, over: null };
    self.status = 'holding';
    self.holding = hold;
    const baseline = await questInfo();
    let watchRevive = false;
    try {
      watchRevive = partyWiped(unwrap(await new kh.Api.InABattles().getStart(questType)));
    } catch (_) {}
    const deadline = Date.now() + CONFIG.holdMaxMs;
    let supportAt = lastSupportAt;
    console.info('[Kamihime] party down in raid', battleId, '- holding until the raid ends');

    // Checked every second, not once per holdReloadMs: the hoster gives a new
    // battle 45s to be claimed. A reload's rebuild shows no battle scene for a
    // while.
    let goneSince = null;
    const leftBattle = () => {
      const scene = activeScene();
      if (scene && scene.getBattleId() === battleId && !onResultRoute()) {
        goneSince = null;
        return false;
      }
      goneSince = goneSince ?? Date.now();
      const grace = !scene && isRebuilding() ? CONFIG.holdRebuildWaitMs : 3000;
      return Date.now() - goneSince >= grace;
    };
    while (Date.now() < deadline) {
      const wakeAt = Date.now() + CONFIG.holdReloadMs;
      while (Date.now() < wakeAt && !leftBattle()) await sleep(1000);
      if (leftBattle()) { hold.over = onResultRoute() ? 'result-screen' : 'left'; break; }
      if (isRebuilding()) continue;
      hold.checks += 1;
      hold.lastCheck = Date.now();
      const verdict = await raidVerdict(questType, baseline, watchRevive);
      if (verdict) { hold.over = verdict; break; }
      if (CONFIG.supportRequestOnDefeat && Date.now() - supportAt >= CONFIG.holdSupportEveryMs) {
        try {
          const sent = await sendSupportRequest();
          if (sent?.sent) { hold.supports += 1; supportAt = Date.now(); }
        } catch (_) { /* cooldown or raid full; try again next round */ }
      }
      try { doReload(); hold.reloads += 1; } catch (e) { hold.reloadError = String(e); }
      await waitRebuilt(CONFIG.holdRebuildWaitMs);
    }
    if (!hold.over) hold.over = 'hold-timeout';
    self.holding = null;
    console.info('[Kamihime] hold over for battle', battleId, hold);
    return hold;
  };

  // Verdicts after which the raid is finished server-side.
  const HOLD_FINISHED = ['enemy-dead', 'result-pending', 'expired', 'result-screen'];

  // Terminal battles. A raid defeat keeps the battle open for the rescue flow:
  // rebuild the scene and hold until the raid ends, then walk out. Everything
  // else walks out right away.
  //
  // `live` tells the hoster whether the battle is still running server-side, in
  // which case pressing next/OK would act inside it.
  const finishBattle = async (outcome, questType, battleId) => {
    const out = { outcome, support: null, live: false };
    let supportAt = 0;
    if (outcome === 'defeat' && CONFIG.supportRequestOnDefeat) {
      try { out.support = await sendSupportRequest(); } catch (e) { out.support = { error: String(e) }; }
      if (out.support?.sent) supportAt = Date.now();
    }
    await sleep(CONFIG.reloadDelayMs);
    if (!activeScene()) { out.left = 'scene-already-gone'; return out; }
    if (outcome === 'defeat' && /raid/i.test(String(questType))) {
      try { doReload(); out.reloaded = true; } catch (e) { out.reloadError = String(e); }
      out.live = true;
      if (!CONFIG.holdOnRaidDefeat) return out;
      await waitRebuilt(CONFIG.holdRebuildWaitMs);
      out.hold = await holdAfterDefeat(battleId, questType, supportAt);
      if (!HOLD_FINISHED.includes(out.hold.over)) return out;
      out.live = false;
      // Rebuild once more so the client draws the finished battle's end screen,
      // then leave through it the normal way.
      if (activeScene() && !onResultRoute()) {
        try { doReload(); } catch (_) {}
        await waitRebuilt(CONFIG.holdRebuildWaitMs);
      }
      if (CONFIG.exitOnFinish && activeScene() && !onResultRoute()) out.exit = await exitBattle();
      return out;
    }
    if (CONFIG.exitOnFinish) out.exit = await exitBattle();
    return out;
  };

  // ------------------------------------------------------------- macros --
  //
  // A macro is a recorded manual battle replayed tap for tap. It is keyed by the
  // raid (enemy_id, the same on every run; battle and quest-run ids are fresh
  // each time, and a joined raid's /start carries no quest_id) plus the party as
  // a SET of member ids -- order-free, because a sub moving up on a death shuffles
  // positions, and replay finds each caster by id anyway.
  //
  // Steps, in the order they were tapped:
  //   { t, k: 'a', id, j, s, et, tid, tj }  ability: caster id/is_job, slot,
  //                                         enemy target, member target id/is_job
  //   { t, k: 's', p }                      summon slot
  //   { t, k: 'i', item, arg }              battle item (cure-medic is the potion)
  //   { t, k: 'x', b, et }                  attack, burst on/off -- ends turn t
  // `t` is the server's turn.number when the tap happened (0 before the first
  // attack). Abilities repeat within a turn when another one resets their
  // cooldown, so ORDER is the plan, not a per-turn set.
  const MACROS_KEY = 'khAbility.macros';
  const turnNo = (turn) => {
    const value = Number(turn?.number ?? turn);
    return Number.isFinite(value) ? value : null;
  };
  const memberKey = (member) => `${member.is_job ? 'J' : ''}${member.id}`;
  const macroKeyOf = (state) => {
    const enemies = (state?.enemy || []).map((e) => e?.enemy_id).filter((v) => v != null)
      .map(String).sort();
    const team = (state?.status?.party_members || []).filter(Boolean).map(memberKey).sort();
    return enemies.length && team.length ? `${enemies.join('.')}|${team.join(',')}` : null;
  };

  // Built in: Ryomen Sukuna (quest 83, enemy 3404), captured 2026-10-03 from a
  // solo manual win on turn 10. Rows: A turn caster_id is_job slot target_id
  // (members only; every enemy target was -1), S turn summon_pos, I turn item,
  // X turn burst.
  const SUKUNA_ROWS = [
    'S0 6', 'A0 5375 0 2', 'A0 5362 0 2', 'A0 5362 0 1 5428', 'A0 50 1 0', 'A0 5428 0 2', 'A0 5428 0 0',
    'A0 5428 0 2', 'A0 50 1 0', 'A0 50 1 3', 'A0 9003 0 2', 'A0 9003 0 1', 'A0 5428 0 2', 'A0 50 1 0',
    'A0 5362 0 0', 'A0 5428 0 2', 'A0 5362 0 0', 'A0 50 1 0', 'A0 5375 0 0', 'A0 5375 0 1', 'X0 1',
    'S1 5', 'A1 5362 0 1 5428', 'A1 9003 0 2', 'A1 5375 0 0', 'A1 50 1 0', 'A1 5428 0 2', 'A1 5362 0 0',
    'A1 5362 0 0', 'A1 50 1 0', 'A1 9003 0 0', 'A1 5428 0 1', 'A1 5428 0 1', 'A1 50 1 0', 'A1 5428 0 2',
    'A1 5362 0 0', 'A1 9003 0 3', 'A1 50 1 0', 'A1 5428 0 1', 'A1 50 1 2', 'A1 50 1 1', 'X1 1',
    'I2 cure-medic', 'A2 5362 0 1 5375', 'A2 5428 0 2', 'A2 5375 0 0', 'A2 50 1 0', 'A2 9003 0 2',
    'A2 5362 0 0', 'A2 5428 0 2', 'A2 50 1 0', 'A2 5362 0 0', 'A2 5362 0 0', 'A2 5428 0 2', 'A2 50 1 0',
    'A2 5428 0 1', 'A2 5428 0 1', 'A2 5428 0 1', 'A2 50 1 0', 'X2 1',
    'A3 9003 0 2', 'A3 5362 0 1 5375', 'A3 5375 0 0', 'A3 50 1 0', 'A3 5428 0 2', 'A3 9003 0 1',
    'A3 50 1 3', 'A3 5428 0 2', 'A3 50 1 0', 'A3 5362 0 0', 'A3 5362 0 0', 'A3 5428 0 2', 'A3 50 1 0',
    'A3 5362 0 0', 'X3 1',
    'S4 6', 'A4 9003 0 2', 'A4 5362 0 1 5428', 'A4 5375 0 0', 'A4 50 1 0', 'A4 5428 0 2', 'A4 5362 0 0',
    'A4 5362 0 0', 'A4 50 1 0', 'A4 9003 0 0', 'A4 5428 0 2', 'A4 5362 0 0', 'A4 50 1 0', 'X4 1',
    'S5 0', 'A5 5375 0 2', 'A5 5362 0 2', 'A5 5362 0 1 9003', 'A5 50 1 0', 'A5 5428 0 2', 'A5 9003 0 2',
    'A5 5428 0 2', 'A5 50 1 0', 'A5 5362 0 0', 'A5 5362 0 0', 'A5 5362 0 0', 'A5 50 1 0', 'A5 5375 0 0',
    'A5 50 1 2', 'X5 1',
    'S6 1', 'A6 5362 0 1 9003', 'A6 9003 0 1', 'A6 5375 0 0', 'A6 50 1 0', 'A6 5428 0 2', 'A6 5428 0 0',
    'A6 9003 0 2', 'A6 50 1 0', 'A6 5428 0 2', 'A6 50 1 3', 'A6 5362 0 0', 'A6 5428 0 2', 'A6 50 1 0',
    'A6 5375 0 1', 'A6 5375 0 0', 'A6 5375 0 1', 'A6 50 1 0', 'A6 5375 0 0', 'A6 5362 0 0', 'X6 1',
    'S7 2', 'A7 5428 0 2', 'A7 5362 0 1 5428', 'A7 5375 0 0', 'A7 50 1 0', 'A7 9003 0 2', 'A7 5362 0 0',
    'A7 5428 0 2', 'A7 50 1 0', 'A7 5362 0 0', 'A7 5362 0 0', 'A7 5428 0 2', 'A7 50 1 0', 'A7 9003 0 0',
    'A7 50 1 1', 'X7 1',
    'A8 5362 0 1 5375', 'A8 9003 0 2', 'A8 5375 0 0', 'A8 50 1 0', 'A8 5428 0 2', 'A8 5362 0 0',
    'A8 5362 0 0', 'A8 50 1 0', 'A8 5428 0 1', 'A8 5428 0 1', 'A8 5428 0 1', 'A8 50 1 0', 'A8 5428 0 2',
    'A8 5362 0 0', 'A8 5428 0 2', 'A8 50 1 0', 'X8 1',
    'S9 6', 'A9 5362 0 1 5428', 'A9 9003 0 2', 'A9 5375 0 0', 'A9 50 1 0', 'A9 50 1 3', 'A9 5428 0 2',
    'A9 5362 0 0', 'A9 5362 0 0', 'A9 50 1 0', 'A9 5428 0 2', 'A9 5362 0 0', 'A9 50 1 2', 'A9 5428 0 2',
    'A9 50 1 0', 'A9 5362 0 2', 'A9 5362 0 0', 'X9 1'
  ];
  const stepFromRow = (row) => {
    const [head, ...rest] = row.split(' ');
    const k = head[0];
    const t = Number(head.slice(1));
    if (k === 'A') {
      const [id, j, s, tid] = rest;
      return { t, k: 'a', id: Number(id), j: Number(j), s: Number(s), et: -1,
        tid: tid == null ? null : Number(tid), tj: 0 };
    }
    if (k === 'S') return { t, k: 's', p: Number(rest[0]) };
    if (k === 'I') return { t, k: 'i', item: rest[0], arg: null };
    return { t, k: 'x', b: Number(rest[0]), et: -1 };
  };
  const BUILTIN_MACROS = [{
    name: 'Ryomen Sukuna (built-in)',
    enemies: ['Ryomen Sukuna'],
    team: ['J50', '5375', '5362', '5428', '9003', '5219', '9011'],
    key: `3404|${['J50', '5375', '5362', '5428', '9003', '5219', '9011'].sort().join(',')}`,
    builtin: true,
    steps: SUKUNA_ROWS.map(stepFromRow)
  }];

  const loadMacros = () => {
    try { return JSON.parse(localStorage.getItem(MACROS_KEY) || '{}') || {}; } catch (_) { return {}; }
  };
  const saveMacros = (all) => {
    try { localStorage.setItem(MACROS_KEY, JSON.stringify(all)); return true; } catch (_) { return false; }
  };
  // A recording of your own replaces the built-in one for the same raid + team.
  const findMacro = (key) =>
    (key && (loadMacros()[key] || BUILTIN_MACROS.find((m) => m.key === key))) || null;

  // Replay cursor per battle. Lives outside runBattle because a battle is
  // re-entered after every reload/resume and must pick up where it left off.
  const replays = new Map();
  const replayFor = (battleId, state) => {
    if (replays.has(battleId)) return replays.get(battleId);
    const macro = findMacro(macroKeyOf(state));
    const replay = macro ? { macro, idx: 0, off: false, reason: null } : null;
    replays.set(battleId, replay);
    if (macro) console.info('[Kamihime] macro', macro.name, `(${macro.steps.length} steps)`);
    return replay;
  };

  const runBattle = async (scene) => {
    const battleId = scene.getBattleId();
    const questType = scene.getQuestType();
    // Snapshot the scene this run belongs to. A reload replaces it, and every
    // await below is a point where that can happen mid-flight.
    const startedOn = scene.__instanceId;
    const stale = () => sceneToken() !== startedOn || isRebuilding();
    const api = new kh.Api.InABattles();
    const world = typeof kh.createInstance === 'function' ? kh.createInstance('battleWorld') : null;
    const getState = async () => unwrap(await api.getStart(questType));
    const commandsOf = (body) =>
      (Array.isArray(body?.scenario) ? body.scenario.map((step) => step.cmd) : []);

    // Multi-stage quests keep ONE battle id across every stage; POST /start is
    // what pulls the next stage down once the current boss is dead (see the
    // captured run: 3x /start on battle 373808346). Both the stage number and the
    // turn counter restart on each stage, so neither can be compared blindly
    // across a stage boundary.
    const stageNo = (state) => {
      const stage = state?.stage;
      if (stage == null) return null;
      const value = typeof stage === 'object'
        ? (stage.number ?? stage.no ?? stage.current ?? stage.stage) : stage;
      return Number.isFinite(Number(value)) ? Number(value) : null;
    };
    const stageMax = (state) => {
      const stage = state?.stage;
      if (stage == null || typeof stage !== 'object') return null;
      const value = stage.max ?? stage.max_number ?? stage.total ?? stage.last;
      return Number.isFinite(Number(value)) ? Number(value) : null;
    };
    // `win` is emitted at the end of every stage, not only the last one. Re-read
    // state to tell "quest finished" from "next stage loaded".
    const settleWin = async () => {
      let fresh = null;
      try { fresh = await getState(); } catch (_) { return { done: true, state: null }; }
      const current = stageNo(fresh);
      const max = stageMax(fresh);
      result.lastStage = fresh?.stage ?? null;
      return { done: !(current != null && max != null && current < max), state: fresh };
    };

    const abilityObjectAt = (position, slot) => {
      try { return world?.characterAbilityList?.[position]?.[slot] || null; } catch (_) { return null; }
    };
    const abilityDataAt = (position, slot) =>
      abilityObjectAt(position, slot)?.getAbilityData?.() || null;
    const isDefeated = (state) => {
      const members = state?.status?.party_members || [];
      return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
    };
    const hasFailure = (commands) =>
      commands.some((command) => DEFEAT_COMMANDS.includes(String(command).toLowerCase()));
    const makeTeam = (state) => {
      const turns = state?.status?.ability_turns || [];
      return (state?.status?.party_members || []).map((member, position) => ({
        position, id: member.id, name: member.name, isJob: Boolean(member.is_job),
        hp: member.hp, maxHp: member.max_hp, burst: member.burst,
        abilityCooldowns: turns[position] || []
      }));
    };
    const readySummon = (state) => {
      const turns = state?.status?.summon_turns || [];
      for (let pos = turns.length - 1; pos >= 0; pos -= 1) {
        if (Number(turns[pos]) === 0) return { summonPos: pos, cooldown: 0 };
      }
      return null;
    };
    // POST /ability and /summon_attack return the same `status` block that
    // GET /start does, so re-fetching it is a wasted request. The response omits
    // the top-level `ability` definitions and `fallen`; ability definitions are
    // fixed for the battle so carrying them forward is safe. `fallen` does change,
    // so we spend a real request only when someone has actually died and a revive
    // target might be needed.
    const mergeStatus = (previous, body) => (!body?.status ? previous
      : { ...previous, status: body.status, can_action: body.can_action });
    const needsFallenRefresh = (state) =>
      (state?.status?.party_members || []).some((member) => Number(member.hp) <= 0)
      && (state?.fallen || []).length === 0;

    // Mirrors kh.Ability._rejectNotSelectableMember: not_selectable_members is an
    // object whose values carry {avatar_id, is_job}.
    const isNotSelectable = (abilityData, member) => {
      const blocked = abilityData?.not_selectable_members;
      if (!blocked) return false;
      return Object.keys(blocked).some((key) =>
        blocked[key]?.avatar_id === member.avatar_id && blocked[key]?.is_job === member.is_job);
    };

    // Mirrors AutoScenario.Handler._getAbilityTarget and the three
    // _getPartyMemberSingle*Target pickers. `needed` distinguishes "this ability
    // takes no member target" from "it needs one and none resolved" -- the game
    // skips the ability entirely in the second case.
    const resolveMemberTarget = (state, abilityData) => {
      if (!abilityData?.party_member_selectable) return { needed: false, target: null };
      const type = abilityData.party_member_selectable_type;
      const alive = (state?.status?.party_members || [])
        .map((member, index) => ({ ...member, index }))
        .filter((member) => !isNotSelectable(abilityData, member));

      let pick = null;
      if (type === 'revive') {
        const fallen = (state?.fallen || [])
          .map((member, index) => (member ? { ...member, index: member.index ?? index } : null))
          .filter((member) => member && member.id != null && !isNotSelectable(abilityData, member));
        pick = shuffled(fallen).find((member) => member != null) || null;
      } else if (type === 'heal') {
        pick = shuffled(alive).find((member) =>
          Number(member.hp) > 0 && Number(member.hp) < Number(member.max_hp)) || null;
      } else {
        pick = shuffled(alive).find((member) => Number(member.hp) > 0) || null;
      }
      if (!pick) return { needed: true, target: null };
      return { needed: true, target: { pos: pick.index, isJob: Boolean(pick.is_job), id: pick.id } };
    };

    // kh.Ability.getAutoModePriority: server-supplied auto_priority wins, then the
    // reload-ability table, then the colour table.
    const priorityScoreFor = (position, slot, abilityData) => {
      const live = abilityObjectAt(position, slot)?.getAutoModePriority?.();
      if (Number.isFinite(Number(live))) return Number(live);
      if (RELOAD_ABILITY_TYPES.includes(Number(abilityData?.type))) {
        return RELOAD_ABILITY_PRIORITY[slot + 1] ?? 0;
      }
      return AUTO_PRIORITY_COLOR[String(abilityData?.color || '').toLowerCase()] ?? 0;
    };

    // kh.Ability.isUsable() is `ready && !is_banned && is_condition_satisfy`, and
    // _isAvailableAbility additionally drops abilities whose member target cannot
    // be resolved. All of it is already in the /start payload.
    const abilityInfo = (state, position, slot) => {
      const data = state?.ability?.[position]?.[slot] || abilityDataAt(position, slot) || null;
      const member = state?.status?.party_members?.[position] || null;
      const out = { position, slot, data, member, available: false, score: 0, target: null };
      if (!data || !member) return out;

      const banned = (state?.status?.ability_bans?.[position] || []).includes(slot);
      const notSatisfied = (state?.status?.ability_not_satisfied?.[position] || []).includes(slot);
      if (Number(state?.status?.ability_turns?.[position]?.[slot]) !== 0) return out;
      if (data.ready === false || banned || notSatisfied) return out;
      if (data.is_condition_satisfy === false) return out;

      const resolved = resolveMemberTarget(state, data);
      if (resolved.needed && !resolved.target) return out;
      out.target = resolved.target;
      out.available = true;
      out.score = priorityScoreFor(position, slot, data);
      return out;
    };

    // Mirrors _playAvailableAbility + _getHighestPriorityAvailableAbility: walk
    // characters in position order, take the best ability *within* the first
    // character that has one, breaking ties by reservoir sampling.
    const pickNextAbility = (state) => {
      const team = makeTeam(state);
      for (const rank of POSITION_PRIORITY) {
        const member = team[rank];
        if (!member) continue;
        let best = null;
        let bestScore = -1;
        let ties = 1;
        for (let slot = 0; slot < member.abilityCooldowns.length; slot += 1) {
          const info = abilityInfo(state, member.position, slot);
          if (!info.available) continue;
          if (info.score > bestScore) { bestScore = info.score; best = info; ties = 1; }
          else if (info.score === bestScore && Math.random() * (ties += 1) < 1) best = info;
        }
        if (best) return best;
      }
      return null;
    };

    // Reporting only. The execute path uses pickNextAbility, which re-evaluates
    // against fresh state after every cast.
    const candidatesFor = (state) => {
      const team = makeTeam(state);
      const candidates = [];
      POSITION_PRIORITY.forEach((position, positionRank) => {
        const member = team[position];
        if (!member) return;
        member.abilityCooldowns.forEach((cooldown, slot) => {
          const info = abilityInfo(state, member.position, slot);
          if (!info.available) return;
          const rawColor = info.data?.color ?? null;
          candidates.push({
            position: member.position, id: member.id, name: member.name, isJob: member.isJob,
            abilitySlot: slot, abilityName: info.data?.name ?? null, cooldown,
            color: typeof rawColor === 'number'
              ? COLOR_NAMES[rawColor] || String(rawColor)
              : String(rawColor || '').toLowerCase() || null,
            target: info.target, priorityScore: info.score, positionRank
          });
        });
      });
      return candidates.sort((a, b) =>
        a.positionRank - b.positionRank || b.priorityScore - a.priorityScore);
    };

    const initial = await getState();
    const initialTeam = makeTeam(initial);
    const result = {
      battleId,
      questType,
      characterIds: initialTeam.filter((member) => !member.isJob).map((member) => member.id),
      autoPriority: ['blue', 'green', 'yellow', 'red', 'cooldown_reduction'],
      team: initialTeam,
      stagesCleared: 0,
      cycles: [], executed: [], summons: [], attacks: []
    };

    if (!CONFIG.execute) {
      result.mode = 'dry-run';
      result.availableAbilities = candidatesFor(initial);
      console.info('[Kamihime] dry run', result);
      return result;
    }

    result.mode = 'execute';
    const replay = replayFor(battleId, initial);
    const publishReplay = () => {
      self.macro = replay ? {
        name: replay.macro.name, step: replay.idx, total: replay.macro.steps.length,
        off: replay.off, reason: replay.reason
      } : null;
      result.macro = self.macro;
    };
    // Any step that cannot be played as recorded ends the macro for the rest of
    // the battle; the auto logic below takes over from the same point.
    const dropMacro = (reason) => {
      replay.off = true;
      replay.reason = reason;
      console.warn('[Kamihime] macro off, auto from here:', reason);
      publishReplay();
    };
    const memberAt = (state, id, isJob) => (state?.status?.party_members || [])
      .findIndex((m) => m && Number(m.id) === Number(id) && Boolean(m.is_job) === Boolean(isJob));
    // abilityInfo minus the target requirement: a recorded heal names its own
    // target, and the auto picker would refuse a party that is at full HP.
    const macroReady = (state, position, slot) => {
      if (Number(state?.status?.ability_turns?.[position]?.[slot]) !== 0) return false;
      if ((state?.status?.ability_bans?.[position] || []).includes(slot)) return false;
      if ((state?.status?.ability_not_satisfied?.[position] || []).includes(slot)) return false;
      const data = state?.ability?.[position]?.[slot] || abilityDataAt(position, slot);
      return !!data && data.ready !== false && data.is_condition_satisfy !== false;
    };
    publishReplay();
    let pendingState = initial;
    for (let cycle = 0; cycle < CONFIG.maxCycles; cycle += 1) {
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      const state = pendingState || await getState();
      pendingState = null;
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      if (isDefeated(state)) {
        result.failed = true;
        result.failureReason = 'all party members are defeated';
        result.defeated = true;
        break;
      }
      // The stage is already over: POST /start pulls the next one down, or there
      // is no next one and the run is finished.
      if (state?.can_action === false) {
        const outcome = await settleWin();
        if (outcome.done) { result.stalled = 'can_action-false'; break; }
        result.stagesCleared += 1;
        pendingState = outcome.state;
        continue;
      }
      // Single evolving snapshot for this cycle: every mutating response folds its
      // `status` back into it, so nothing re-fetches. stageAdvance is set when a
      // `win` turns out to be a stage clear -- the rest of the cycle is skipped
      // and the next one starts on the freshly loaded stage.
      let liveState = state;
      let stageAdvance = false;
      const cycleResult = {
        cycle: cycle + 1,
        turnBefore: state?.turn || null,
        availableAbilities: candidatesFor(state),
        summon: null, executed: [], attack: null
      };
      result.cycles.push(cycleResult);

      // Macro turn: play this turn's recorded taps in order, then the recorded
      // attack. `macroDrove` set means the whole turn went as recorded and the
      // auto summon/ability passes below are skipped.
      let macroDrove = false;
      let macroAttack = null;
      if (replay && !replay.off) {
        const steps = replay.macro.steps;
        const turn = turnNo(state?.turn);
        // Re-entered later in the battle (reload, page refresh): catch the
        // cursor up to the turn the server is on.
        while (replay.idx < steps.length && turn != null && steps[replay.idx].t < turn) replay.idx += 1;
        if (replay.idx >= steps.length) dropMacro('recording finished');
        else if (steps[replay.idx].t !== turn) dropMacro(`no recorded taps for turn ${turn}`);
        const played = [];
        cycleResult.macro = played;
        while (!replay.off && replay.idx < steps.length && steps[replay.idx].t === turn) {
          if (stale()) { result.aborted = 'scene-reloaded'; break; }
          const step = steps[replay.idx];
          if (step.k === 'x') {
            macroAttack = step;
            replay.idx += 1;
            macroDrove = true;
            break;
          }
          // The supporter's eidolon is not part of the macro key, so a run with a
          // different supporter than the recorded one plays the same macro with a
          // different summon cooldown. A summon that can't go is skipped, not a
          // divergence: the rest of the recording still applies.
          const skipSummon = (why) => {
            console.info(`[Kamihime] macro turn ${turn}: summon ${step.p} skipped (${why})`);
            played.push({ macro: true, summonPos: step.p, skipped: why });
            replay.idx += 1;
            publishReplay();
          };
          let send = null;
          let entry = null;
          if (step.k === 'a') {
            const pos = memberAt(liveState, step.id, step.j);
            if (pos < 0) { dropMacro(`turn ${turn}: member ${step.id} not in the party`); break; }
            if (!macroReady(liveState, pos, step.s)) {
              dropMacro(`turn ${turn}: member ${step.id} skill ${step.s + 1} not ready`);
              break;
            }
            const data = liveState?.ability?.[pos]?.[step.s] || abilityDataAt(pos, step.s);
            let target = null;
            if (step.tid != null) {
              const tpos = memberAt(liveState, step.tid, step.tj);
              const tm = tpos >= 0 ? liveState.status.party_members[tpos] : null;
              if (tm && Number(tm.hp) > 0) target = { pos: tpos, isJob: Boolean(tm.is_job), id: tm.id };
            }
            if (!target && data?.party_member_selectable) {
              target = resolveMemberTarget(liveState, data).target;
              if (!target) { dropMacro(`turn ${turn}: no target for member ${step.id} skill ${step.s + 1}`); break; }
            }
            const caster = { isJob: Boolean(step.j), id: step.id, pos };
            send = () => api.postAbilityJson(questType, caster, step.s, step.et ?? -1, target);
            entry = { macro: true, caster, abilityPos: step.s, target: target ?? step.et ?? -1,
              color: data?.color ?? null, abilityName: data?.name ?? null };
          } else if (step.k === 's') {
            if (Number(liveState?.status?.summon_turns?.[step.p]) !== 0) {
              skipSummon('not ready');
              continue;
            }
            send = () => api.postAttackSummonJson(questType, step.p);
            entry = { macro: true, summonPos: step.p };
          } else if (step.k === 'i') {
            if (typeof api.postUseItem !== 'function') { dropMacro('no postUseItem on this client'); break; }
            send = () => api.postUseItem(questType, step.item, step.arg ?? null);
            entry = { macro: true, item: step.item };
          } else {
            dropMacro(`unknown step kind ${step.k}`);
            break;
          }
          // A refused step (out of potions, a state the check above missed) is a
          // divergence like any other, not a failed battle: failing would re-enter
          // on the same step until the error budget retires the raid.
          let body;
          try {
            body = unwrap(await send());
          } catch (error) {
            if (step.k === 's') { skipSummon(`refused: ${String(error).slice(0, 80)}`); continue; }
            dropMacro(`turn ${turn}: step ${replay.idx + 1} refused: ${String(error).slice(0, 80)}`);
            break;
          }
          replay.idx += 1;
          publishReplay();
          liveState = mergeStatus(liveState, body);
          const commands = commandsOf(body);
          entry.scenarioCommands = commands;
          played.push(entry);
          if (step.k === 'a') { cycleResult.executed.push(entry); result.executed.push(entry); }
          if (step.k === 's') { cycleResult.summon = entry; result.summons.push(entry); }
          if (commands.includes('win')) {
            const outcome = await settleWin();
            if (outcome.done) { result.won = true; break; }
            result.stagesCleared += 1;
            cycleResult.stageAdvance = outcome.state?.stage ?? true;
            pendingState = outcome.state;
            stageAdvance = true;
            break;
          }
          if (hasFailure(commands)) {
            result.failed = true;
            result.failureReason = 'macro step reported defeat';
            result.defeated = true;
            break;
          }
          await sleep(CONFIG.abilityDelayMs);
          if (needsFallenRefresh(liveState)) liveState = await getState();
        }
        // The recording stops partway through this turn (stopped by hand before
        // the attack): past the recording is auto, starting with the rest of
        // this turn.
        if (!replay.off && !macroDrove && !result.won && !result.failed && !result.aborted
          && !stageAdvance) {
          dropMacro('recording ended mid-turn');
        }
      }
      if (result.won || result.failed || result.aborted) break;
      if (stageAdvance) continue;

      // Use the first summon that is ready before any character abilities.
      // liveState, not state: a macro step may already have used the summon.
      const summon = macroDrove ? null : readySummon(liveState);
      if (summon) {
        try {
          // The API client derives /v1/a_battles/{activeBattleId}/summon_attack
          // from the current scene; no battle ID is hardcoded here.
          const body = unwrap(await api.postAttackSummonJson(questType, summon.summonPos));
          liveState = mergeStatus(liveState, body);
          const commands = commandsOf(body);
          cycleResult.summon = { summonPos: summon.summonPos, scenarioCommands: commands };
          result.summons.push(cycleResult.summon);
          if (commands.includes('win')) {
            const outcome = await settleWin();
            if (outcome.done) { result.won = true; break; }
            result.stagesCleared += 1;
            cycleResult.stageAdvance = outcome.state?.stage ?? true;
            pendingState = outcome.state;
            stageAdvance = true;
          }
          if (hasFailure(commands)) {
            result.failed = true;
            result.failureReason = 'summon scenario reported defeat';
            result.defeated = true;
            break;
          }
        } catch (error) {
          result.failed = true;
          result.failureReason = `summon attack: ${String(error)}`;
          break;
        }
        await sleep(CONFIG.abilityDelayMs);
      }
      if (result.won || result.failed || result.aborted) break;
      if (stageAdvance) continue;

      // The game plays ONE ability, then re-derives everything from fresh state.
      // Doing the same keeps bans, conditions and targets accurate -- here the
      // ability response itself supplies that fresh state.
      for (let used = 0; used < (macroDrove ? 0 : CONFIG.maxAbilitiesPerCycle); used += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        const choice = pickNextAbility(liveState);
        if (!choice) break;
        const caster = {
          isJob: Boolean(choice.member.is_job), id: choice.member.id, pos: choice.position
        };
        const enemyTarget = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        try {
          const response = await api.postAbilityJson(
            questType, caster, choice.slot, enemyTarget, choice.target);
          const body = unwrap(response);
          liveState = mergeStatus(liveState, body);
          const commands = commandsOf(body);
          const entry = {
            caster, abilityPos: choice.slot, target: choice.target ?? enemyTarget,
            status: response?.status ?? null, color: choice.data?.color ?? null,
            abilityName: choice.data?.name ?? null, priorityScore: choice.score,
            scenarioCommands: commands
          };
          cycleResult.executed.push(entry);
          result.executed.push(entry);
          if (commands.includes('win')) {
            const outcome = await settleWin();
            if (outcome.done) { result.won = true; break; }
            result.stagesCleared += 1;
            cycleResult.stageAdvance = outcome.state?.stage ?? true;
            pendingState = outcome.state;
            stageAdvance = true;
            break;
          }
          // The server says the stage is over even when no `win` command was
          // scenario-encoded. Acting further just throws.
          if (liveState?.can_action === false) {
            const outcome = await settleWin();
            if (!outcome.done) {
              result.stagesCleared += 1;
              cycleResult.stageAdvance = outcome.state?.stage ?? true;
            } else {
              // No stage left to load. Do not claim a win here -- let the
              // post-loop final check decide win/defeat from real state.
              cycleResult.cannotAct = true;
            }
            pendingState = outcome.state;
            stageAdvance = true;
            break;
          }
          if (hasFailure(commands)) {
            result.failed = true;
            result.failureReason = 'ability scenario reported defeat';
            result.defeated = true;
            break;
          }
        } catch (error) {
          result.failed = true;
          result.failureReason = String(error);
          break;
        }
        await sleep(CONFIG.abilityDelayMs);
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        // Only real re-fetch left: a revive target just became possible.
        if (needsFallenRefresh(liveState)) liveState = await getState();
      }
      if (result.won || result.failed || result.aborted) break;

      try {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        const autoTarget = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        const target = macroAttack ? (macroAttack.et ?? autoTarget) : autoTarget;
        const burstEnabled = macroAttack ? Boolean(macroAttack.b) : CONFIG.forceBurst || (
          typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
            ? world.battleUI.isFlgUseSpecialAttack() : false);
        const body = unwrap(await api.postAttack(questType, burstEnabled, target));
        const commands = commandsOf(body);
        cycleResult.attack =
          { target, burstEnabled, turn: body?.turn ?? null, scenarioCommands: commands };
        result.attacks.push(cycleResult.attack);
        if (commands.includes('win')) {
          const outcome = await settleWin();
          if (outcome.done) { result.won = true; break; }
          result.stagesCleared += 1;
          cycleResult.stageAdvance = outcome.state?.stage ?? true;
          pendingState = outcome.state;
          stageAdvance = true;
        }
        if (hasFailure(commands)) {
          result.failed = true;
          result.failureReason = 'attack scenario reported defeat';
          result.defeated = true;
          break;
        }
      } catch (error) {
        result.failed = true;
        result.failureReason = String(error);
        break;
      }

      await sleep(CONFIG.afterAttackDelayMs);
      if (stageAdvance) continue;
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      const afterAttack = await getState();
      const beforeTurn = Number(state?.turn?.number);
      const afterTurn = Number(afterAttack?.turn?.number);
      cycleResult.turnAfter = afterAttack?.turn || null;
      // The turn counter restarts on a new stage, so a drop across a stage
      // boundary is progress, not a stuck battle. Only compare within a stage.
      const beforeStage = stageNo(state);
      const afterStage = stageNo(afterAttack);
      const sameStage = !(beforeStage != null && afterStage != null && afterStage !== beforeStage);
      if (!sameStage) result.stagesCleared += 1;
      if (sameStage && Number.isFinite(beforeTurn) && Number.isFinite(afterTurn)
        && afterTurn <= beforeTurn) {
        result.turnGuard =
          { before: beforeTurn, after: afterTurn, stage: afterAttack?.stage ?? null };
        console.warn('[Kamihime] turn guard tripped', result.turnGuard);
        break;
      }
      pendingState = afterAttack;
    }

    try {
      const final = await getState();
      result.final = {
        turn: final?.turn || null,
        stage: final?.stage || null,
        abilityCooldowns: final?.status?.ability_turns || []
      };
      if (!result.won && isDefeated(final)) {
        result.failed = true;
        result.failureReason = 'all party members are defeated';
        result.defeated = true;
      }
    } catch (error) {
      result.finalError = String(error);
    }

    if (result.aborted) {
      console.info('[Kamihime] aborted:', result.aborted, result);
      return result;
    }
    if (result.won) result.post = await finishBattle('win', questType, battleId);
    else if (result.defeated) {
      result.post = await finishBattle('defeat', questType, battleId);
      const over = result.post.hold?.over;
      // The raid died with us on the bench: that is the win the hoster waits for.
      // 'result-pending' is counted the same way -- the raid is over and the
      // result screen is the next thing either way.
      if (over === 'enemy-dead' || over === 'result-pending' || over === 'result-screen') {
        result.won = true;
        result.wonAfterDefeat = over;
      } else if (over === 'expired') {
        result.expired = true;
      } else if (over === 'revived') {
        result.revived = true;
      }
    }
    else if (result.stalled === 'can_action-false' && CONFIG.exitOnFinish) {
      // The server refuses further action and no stage is left: the battle IS
      // over, the `win` command just never showed up in a scenario. Walk out
      // rather than re-entering it and collecting rejected requests.
      result.ended = true;
      result.post = { outcome: 'ended', exit: await exitBattle() };
    }

    console.info('[Kamihime] result', result);
    return result;
  };

  // Battles that reached a terminal outcome. Leaving one can still leave the
  // scene up for a moment, and a reload keeps the battle id, so without this the
  // finished battle would be re-entered on the rebuilt scene.
  const settled = new Set();
  const resumes = new Map();
  const errors = new Map();
  const self = window.__kamihimeAbilityPriority;

  // A run that neither won nor lost performed no reload, so the scene token is
  // unchanged and the re-entry test below would never fire again. Clear the token
  // so the next poll picks the same scene back up.
  const rearm = (battleId, reason) => {
    if (!CONFIG.resumeOnStall) return false;
    const used = resumes.get(battleId) || 0;
    if (used >= CONFIG.maxResumesPerBattle) {
      console.warn('[Kamihime] resume budget exhausted for battle', battleId, reason);
      return false;
    }
    resumes.set(battleId, used + 1);
    self.lastSceneToken = null;
    console.info('[Kamihime] resuming battle', battleId, reason,
      `(${used + 1}/${CONFIG.maxResumesPerBattle})`);
    return true;
  };

  // A failed request means the battle may be gone, not merely stuck. Retire it
  // after a few tries: re-entering a battle that is over re-sends requests the
  // server rejects, and every rejection pops the client's error dialog.
  const noteFailure = (battleId, reason) => {
    const count = (errors.get(battleId) || 0) + 1;
    errors.set(battleId, count);
    if (count >= CONFIG.maxErrorsPerBattle) {
      settled.add(battleId);
      console.warn('[Kamihime] retiring battle', battleId, `after ${count} failures:`, reason);
      // 'error' and not 'retired': the hoster reads this status as a terminal
      // outcome and walks the battle out, where an unknown one leaves it waiting
      // for a fight that is never resumed.
      return 'error';
    }
    return rearm(battleId, reason) ? 'resuming' : 'stalled';
  };

  // Console handles: khAbility.exit() walks the current battle out by hand,
  // khAbility.buttons() lists what this script can see to press.
  window.khAbility = {
    exit: exitBattle, press: pressAdvance, tap: clickCanvas,
    buttons: screenButtons, advance: () => advanceButtons().map((n) => n._name),
    config: CONFIG, state: self
  };

  // One-click EXEC/DRY toggle. runBattle reads CONFIG.execute once at the start,
  // so a fight already in progress finishes in the mode it began with.
  // `persist: false` is the recorder's temporary DRY, which must not outlive it;
  // `rearm: false` keeps a finished battle from being re-entered.
  const setExecute = (on, { persist = true, rearm: rearmNow = true } = {}) => {
    CONFIG.execute = on;
    if (persist) {
      try { localStorage.setItem(EXECUTE_KEY, String(on)); } catch (_) {}
    }
    // A dry run is never terminal, so the battle it looked at is still unsettled
    // but may have spent its resume budget. Re-arm it so switching to EXEC fights
    // the battle on screen instead of waiting for the next one.
    if (on && rearmNow && self.lastBattleId != null && !settled.has(self.lastBattleId)) {
      resumes.delete(self.lastBattleId);
      self.lastSceneToken = null;
    }
    renderToggle();
    console.info('[Kamihime] mode =', on ? 'EXECUTE' : 'DRY RUN');
  };

  // ----------------------------------------------------------- recorder --
  //
  // Records a battle you play by hand. Every manual tap goes through the same
  // kh.Api.InABattles methods the bot calls (checked live: the call counts match
  // the network log one for one), so wrapping the prototype sees all of them.
  // Steps are taken from successful responses only, with the turn as it was
  // when the tap was sent. Recording puts the bot in DRY so its own requests do
  // not end up in the recording; the previous mode comes back when it stops.
  const rec = {
    armed: false, battleId: null, key: null, header: null, steps: [], turn: null,
    prevExecute: null, flash: null
  };
  const currentBattleId = () => {
    try { return activeScene()?.getBattleId?.() ?? null; } catch (_) { return null; }
  };
  // The recording belongs to the first battle it sees; anything else is ignored.
  const recording = () => {
    if (!rec.armed) return false;
    const id = currentBattleId();
    if (id == null) return false;
    if (rec.battleId == null) rec.battleId = id;
    return rec.battleId === id;
  };
  const scenarioOf = (body) =>
    (Array.isArray(body?.scenario) ? body.scenario.map((s) => s.cmd) : []);
  const onResponse = (promise, handle) => {
    if (promise && typeof promise.then === 'function') {
      promise.then((res) => { try { handle(unwrap(res)); } catch (_) {} }, () => {});
    }
    return promise;
  };
  const noteStart = (body) => {
    if (!body?.status?.party_members) return;
    const turn = turnNo(body.turn);
    if (turn != null) rec.turn = turn;
    if (rec.key) return;
    rec.key = macroKeyOf(body);
    rec.header = {
      enemies: (body.enemy || []).map((e) => e?.name).filter(Boolean),
      team: body.status.party_members.filter(Boolean)
        .map((m) => `${memberKey(m)} ${m.name || ''}`.trim())
    };
  };
  const addStep = (turn, step, body) => {
    rec.steps.push({ t: turn ?? 0, ...step });
    if (scenarioOf(body).includes('win')) stopRecording('win');
    else renderRec();
  };

  let recorderInstalled = false;
  const installRecorder = () => {
    if (recorderInstalled) return true;
    const proto = hasGame() ? kh.Api?.InABattles?.prototype : null;
    if (!proto) return false;
    recorderInstalled = true;
    if (proto.__khRecorder) return true;
    proto.__khRecorder = true;
    const wrap = (name, after) => {
      const original = proto[name];
      if (typeof original !== 'function') return;
      proto[name] = function (...args) {
        const promise = original.apply(this, args);
        if (recording()) {
          const turn = rec.turn;
          onResponse(promise, (body) => { if (rec.armed) after(args, body, turn); });
        }
        return promise;
      };
    };
    wrap('getStart', (_args, body) => noteStart(body));
    // (questType, caster {isJob,id,pos}, slot, enemyTarget, memberTarget|null, ...)
    wrap('postAbilityJson', ([, caster, slot, enemyTarget, member], body, turn) => {
      if (!caster) return;
      addStep(turn, {
        k: 'a', id: caster.id, j: caster.isJob ? 1 : 0, s: slot, et: enemyTarget ?? -1,
        tid: member?.id ?? null, tj: member?.isJob ? 1 : 0
      }, body);
    });
    // (questType, summonPos, ...)
    wrap('postAttackSummonJson', ([, pos], body, turn) => addStep(turn, { k: 's', p: pos }, body));
    // (questType, itemName e.g. 'cure-medic', arg)
    wrap('postUseItem', ([, item, arg], body, turn) =>
      addStep(turn, { k: 'i', item, arg: arg ?? null }, body));
    // (questType, burstEnabled, target). The response carries the new turn.
    wrap('postAttack', ([, burst, target], body, turn) => {
      const next = turnNo(body?.turn);
      rec.turn = next ?? (turn ?? 0) + 1;
      addStep(turn, { k: 'x', b: burst ? 1 : 0, et: target ?? -1 }, body);
    });
    return true;
  };

  const startRecording = () => {
    if (!installRecorder()) {
      console.warn('[Kamihime] game not loaded yet, cannot record');
      return;
    }
    Object.assign(rec, {
      armed: true, battleId: null, key: null, header: null, steps: [], turn: null,
      prevExecute: CONFIG.execute, flash: null
    });
    setExecute(false, { persist: false });
    // Already in the battle: pull the header and current turn now instead of
    // waiting for the client's next /start.
    const scene = activeScene();
    if (scene && recording()) {
      try { new kh.Api.InABattles().getStart(scene.getQuestType()); } catch (_) {}
    }
    console.info('[Kamihime] recording armed - play the battle by hand');
    renderRec();
  };

  function stopRecording(reason) {
    if (!rec.armed) return;
    rec.armed = false;
    if (rec.key && rec.steps.length) {
      const all = loadMacros();
      const name = `${(rec.header?.enemies || []).join(' + ') || 'raid'} `
        + new Date().toISOString().slice(0, 16).replace('T', ' ');
      all[rec.key] = {
        name, key: rec.key, enemies: rec.header?.enemies || [], team: rec.header?.team || [],
        recordedAt: Date.now(), endedBy: reason, steps: rec.steps
      };
      const ok = saveMacros(all);
      rec.flash = ok ? 'SAVED' : 'FAILED';
      console.info('[Kamihime] recording', ok ? 'saved' : 'NOT saved', name,
        `(${rec.steps.length} steps)`);
    } else {
      rec.flash = 'EMPTY';
      console.warn('[Kamihime] recording stopped with nothing to save',
        rec.key ? '(no taps)' : '(never saw the battle start)');
    }
    // The battle was fought by hand; the bot has no business re-entering it.
    if (reason === 'win' && rec.battleId != null) settled.add(rec.battleId);
    setExecute(Boolean(rec.prevExecute), { persist: false, rearm: false });
    renderRec();
    setTimeout(() => { rec.flash = null; renderRec(); }, 2500);
  }

  // ----------------------------------------------------------------- UI --
  const bar = document.createElement('div');
  bar.style.cssText = [
    'position:fixed', 'top:6px', 'right:6px', 'z-index:2147483647',
    'display:flex', 'gap:4px', 'align-items:center'
  ].join(';');
  const makeButton = () => {
    const button = document.createElement('button');
    button.style.cssText = [
      'padding:4px 10px', 'font:700 11px/1 sans-serif', 'color:#fff',
      'border:1px solid #888', 'border-radius:5px', 'cursor:pointer', 'opacity:0.85'
    ].join(';');
    // Keep the press off the cocos canvas listeners.
    for (const type of ['mousedown', 'mouseup', 'touchstart']) {
      button.addEventListener(type, (event) => event.stopPropagation());
    }
    return button;
  };
  const macroTag = document.createElement('span');
  macroTag.style.cssText = [
    'padding:3px 6px', 'font:700 10px/1 sans-serif', 'color:#fff', 'border-radius:4px',
    'background:rgba(30,60,120,0.85)', 'display:none'
  ].join(';');
  const recButton = makeButton();
  const toggle = makeButton();

  function renderToggle() {
    toggle.textContent = CONFIG.execute ? 'EXEC' : 'DRY';
    toggle.title = CONFIG.execute
      ? 'Ability bot is acting. Click for dry run.'
      : 'Dry run: reporting only. Click to act.';
    toggle.style.background = CONFIG.execute ? '#1f5c34' : '#5a2a2a';
  }
  function renderRec() {
    if (rec.flash) {
      recButton.textContent = rec.flash;
      recButton.style.background = rec.flash === 'SAVED' ? '#1f5c34' : '#5a2a2a';
    } else if (rec.armed) {
      recButton.textContent = `● ${rec.steps.length}`;
      recButton.style.background = '#b01c1c';
    } else {
      recButton.textContent = 'REC';
      recButton.style.background = '#3a3a44';
    }
    recButton.title = rec.armed
      ? 'Recording this battle. Click to stop and save (a win saves by itself).'
      : 'Record the next battle you play by hand as a macro for that raid + team.';
  }
  // What the replay is doing in the battle on screen.
  const renderMacroTag = () => {
    const m = self.macro;
    const live = m && self.lastBattleId != null && self.lastBattleId === currentBattleId();
    macroTag.style.display = live ? '' : 'none';
    if (!live) return;
    macroTag.textContent = m.off ? 'MACRO off' : `MACRO ${m.step}/${m.total}`;
    macroTag.title = m.off ? `${m.name}: ${m.reason}` : m.name;
    macroTag.style.background = m.off ? 'rgba(90,90,90,0.85)' : 'rgba(30,60,120,0.85)';
  };

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    setExecute(!CONFIG.execute);
  });
  recButton.addEventListener('click', (event) => {
    event.stopPropagation();
    if (rec.armed) stopRecording('stopped'); else startRecording();
  });
  bar.append(macroTag, recButton, toggle);
  renderToggle();
  renderRec();
  document.body.appendChild(bar);
  setInterval(renderMacroTag, 1000);

  window.khAbility.setExecute = setExecute;
  window.khAbility.record = {
    start: startRecording, stop: () => stopRecording('stopped'), state: rec
  };
  // khAbility.macros.list() / .get(key) / .remove(key) / .export() / .import(json)
  window.khAbility.macros = {
    list: () => [
      ...Object.values(loadMacros())
        .map((m) => ({ name: m.name, key: m.key, steps: m.steps.length })),
      ...BUILTIN_MACROS
        .map((m) => ({ name: m.name, key: m.key, steps: m.steps.length, builtin: true }))
    ],
    get: (key) => findMacro(key),
    remove: (key) => {
      const all = loadMacros();
      const had = key in all;
      delete all[key];
      saveMacros(all);
      return had;
    },
    export: () => JSON.stringify(loadMacros()),
    import: (json) => {
      const incoming = typeof json === 'string' ? JSON.parse(json) : json;
      return saveMacros({ ...loadMacros(), ...incoming }) ? Object.keys(incoming).length : 0;
    }
  };

  while (true) {
    installRecorder();
    const scene = activeScene();
    if (engageable(scene)) {
      const token = scene.__instanceId;
      const battleId = scene.getBattleId();
      if (self.lastSceneToken !== token && !settled.has(battleId)) {
        self.lastSceneToken = token;
        self.lastBattleId = battleId;
        // Drop the PREVIOUS battle's result before claiming this one. lastBattleId
        // now points here while `result` would still hold the last win for as long
        // as this fight takes, and the hoster reads the pair together -- it saw
        // `won` on a battle that had not started and walked straight back out.
        self.result = null;
        self.status = CONFIG.execute ? 'running' : 'dry-run';
        try {
          const result = await runBattle(scene);
          self.result = result;
          // Aborted runs stay eligible, so the rebuilt scene re-enters them. That
          // is what makes a manual reload re-arm the bot.
          if (result.revived) {
            // The party is standing again mid-raid: fight on.
            self.status = rearm(battleId, 'revived') ? 'resuming' : 'stalled';
          } else if (result.won || result.defeated || result.ended) {
            settled.add(battleId);
            self.status = 'complete';
          } else if (result.aborted) {
            self.status = 'aborted';
          } else {
            await sleep(CONFIG.resumeDelayMs);
            // A failed request is retired on a budget; a turn guard or cycle cap
            // performed no reload, so re-arm it explicitly.
            self.status = result.failed
              ? noteFailure(battleId, result.failureReason || 'request failed')
              : (rearm(battleId, result.turnGuard ? 'turn-guard'
                : result.stalled || 'no-terminal-outcome') ? 'resuming' : 'stalled');
          }
        } catch (error) {
          // Drop the previous run's result: lastBattleId already points at THIS
          // battle, so leaving it in place reports the last battle's win as this
          // one's to anything reading the state (the hoster does).
          self.result = null;
          self.error = String(error);
          console.error('[Kamihime]', error);
          await sleep(CONFIG.resumeDelayMs);
          self.status = noteFailure(battleId, `error: ${String(error)}`);
        }
      }
    }
    await sleep(CONFIG.pollMs);
  }
})();
