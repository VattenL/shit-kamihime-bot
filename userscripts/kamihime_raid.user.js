// ==UserScript==
// @name         Kamihime Raid Runner
// @namespace    local.kamihime.tools
// @version      1.0.0
// @description  API-driven port of bots/screen/raid.py -- keeps three raid requests in flight, joins from the regular tab, supervises the fight, confirms the results.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

/*
 * What this is
 * ------------
 * raid.py drove the raid loop by matching PNGs against the screen and moving the
 * mouse. Every one of those matches is a question the game can be asked directly,
 * and every click is a call the game already makes itself, so this script asks and
 * calls instead. No pixels, no cursor, no window focus, no calibration.
 *
 * Two ways to join, CONFIG.useScreens:
 *   true  (default) -- walk the real screens. The row on the raid-request list is
 *                      pressed, the support summon picked, Go to Quest pressed,
 *                      and every confirmation the client raises answered. The
 *                      game keeps making its own calls, so nothing can be
 *                      refused for a precondition this script skipped. Same path
 *                      raid.py clicked through, minus the mouse.
 *   false           -- POST the join directly. Fewer moving parts, but the
 *                      client's own checks never run.
 *
 * raid.py                                   here
 * ------------------------------------------------------------------------------
 * server_error.png -> click, F5, enter      API throws N times -> location.reload()
 * start_game.png / logo.png -> click x5     init() waits for kh + cc
 * unconfirmed.png + batch_check.png         confirmAllBattleResults()
 * battle_count.png occurrence count         entries.filter(is_joined).length
 * bp.png occurrence index = count           row #inFlight on screen (positional)
 * eido_pick.png / eido_choose.png #1        supporter panel #1, touched
 * go_to_quest.png                           party_change/btn_blue
 * refill.png -> use.png -> OK.png           CONFIG.refillBp (off; see below)
 * no_raid.png -> event_reload + regular     just re-fetch the list
 * result.png -> return.png                  leaveBattleToRaidList()
 * in_battle.png supervise loop              waitForBattle(), same ability script
 * cancel.png / quest_list.png latches       gone -- there is no popup to dismiss
 *
 * Division of labour is unchanged: this script joins, leaves and confirms. The
 * fighting is kamihime_ability_priority.user.js, exactly as it was for raid.py.
 *
 * Two deliberate departures from raid.py:
 *   - raid.py tracked `count` with latches (+1 on leaving a battle, -1 on a
 *     result, recount from icons on the list screen), and its `while count <= 3`
 *     dead-ends into a hot spin once count reaches 4. In-flight is recomputed from
 *     the list every tick here, so it cannot drift and cannot wedge.
 *   - raid.py pressed Use on every refill popup it saw. Spending items unattended
 *     against a guessed item id is not something a port should start doing, so
 *     CONFIG.refillBp is off until the ids are confirmed on your account.
 */

(() => {
  'use strict';

  if (window.__khRaidInstalled) return;
  window.__khRaidInstalled = true;

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // raid.py's hardcoded 3: how many raid requests to keep alive at once.
    maxConcurrentRaids: 3,

    // Which raid to join, out of the ones the list offers. 'positional' is
    // raid.py's rule verbatim -- it clicked the bp.png icon at index `count`,
    // i.e. the (in-flight + 1)th joinable row, in the order the server listed
    // them. Nothing about the enemy was read. 'weakest' joins the raid closest
    // to death instead (more kill credit, different behaviour).
    pick: 'positional',

    // raid.py clicked eido_choose.png occurrence 1, the second support summon in
    // the list. Kept as-is. Falls back to the first if the list is shorter.
    summonIndex: 1,

    // How a raid is actually joined.
    //   true  -- walk the real screens: press the row on the raid-request list,
    //            pick the support summon, press Go to Quest, confirm whatever
    //            the client raises. This is raid.py's own path, just driven
    //            through the widgets instead of the mouse, and it is the default
    //            because the client refuses a raw joinBattle whose preconditions
    //            it has not run itself (the same wall the hoster hit).
    //   false -- POST the join directly (PUT /a_parties then POST /a_battles).
    useScreens: true,

    // Screen walking is slower than an API call by design: every press has to
    // land after the widget it targets has finished animating in.
    walkStepDelayMs: 1200,
    setupWaitMs: 25 * 1000,    // row press -> support-summon screen
    confirmWaitMs: 25 * 1000,  // Go to Quest -> join response / battle scene

    // Regular tab only. raid.py's event_reload.png/regular.png pair existed to
    // re-draw the list, not to host event raids, and no event path is ported.
    raidKind: 'raid_request',

    // BP refill. raid.py always pressed Use; the item ids are account-specific
    // (a_item_id) and only item_id is stable, so this stays off until the list
    // below is confirmed. Leave the list empty to allow any bp_gain item.
    refillBp: false,
    refillItemIds: [],
    maxRefillsPerRun: 4,

    // Pacing. Flat sleeps are their own fingerprint, so every wait is jittered by
    // up to 100% the way the API bots do it.
    pollMs: 3000,          // idle tick
    stepDelayMs: 700,      // between two presses/calls in one step
    screenDwellMs: 1500,   // after a navigate, before reading the scene
    listIdleMs: 8000,      // nothing joinable / all slots full
    battleTimeoutMs: 12 * 60 * 1000,
    engageWaitMs: 45 * 1000,   // ability script has this long to claim a battle
    fightNoteMs: 30 * 1000,    // how often a long fight says it is still going
    unattendedGraceMs: 20 * 1000,
    leaveBattleMs: 60 * 1000,
    leaveBattlePresses: 6,
    maxPressesPerButton: 4,
    maxCanvasTaps: 6,

    // raid.py's server_error.png branch: click, F5, enter. Same idea, minus the
    // one-shot latch -- the counter resets on any successful tick.
    reloadOnError: true,
    errorsBeforeReload: 5
  };

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, phase: 'idle',
    joined: 0, confirmed: 0, fought: 0,
    inFlight: 0, listed: 0,
    inBattle: false, battleId: null,
    // null until the raid-request list has been asked for once; false once it
    // has answered with something this script cannot read.
    apiList: null,
    errors: 0
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base) => base + Math.random() * base;
  const nap = (base) => sleep(jitter(base));

  const api = () => kh.createInstance('apiABattles');
  const unwrap = (res) => res?.body ?? res;
  const httpGet = async (url, json) =>
    unwrap(await api()._http.get(json ? { url, json } : { url }));
  const httpPost = async (url, json) =>
    unwrap(await api()._http.post(json ? { url, json } : { url }));

  // The client's own method if this bundle has it, the raw endpoint if not. The
  // raid-request and unverified lists were never captured in a sniffer session,
  // so both routes are kept: whichever the bundle answers on is the right one.
  const callApi = async (method, args, url, json) => {
    const inst = api();
    if (typeof inst[method] === 'function') return unwrap(await inst[method](...args));
    return json === undefined ? await httpGet(url) : await httpGet(url, json);
  };

  // ------------------------------------------------------------------ data --

  const questPoints = async () =>
    (await httpGet('/a_players/me/quest_points'))?.quest_points || {};
  const me = async () => await httpGet('/a_players/me');
  const partyList = async () => (await httpGet('/a_parties/list'))?.a_party_ids || [];
  const supporters = async (elementType) =>
    (await httpGet('/a_summons/supporters', { element_type: elementType }))?.data || [];

  // raid.py: raid_list.png / no_raid.png -- the joinable list behind the regular tab.
  const raidRequests = async () =>
    await callApi('getRaidRequestList', [], '/a_battles', { kind: CONFIG.raidKind });

  // raid.py: unconfirmed.png -- finished raids whose result was never claimed.
  const unverified = async () =>
    await callApi('getUnverifiedList', [], '/a_battles', { kind: 'unverified' });

  // raid.py: batch_check.png -- claim every pending result in one call.
  const confirmAllResults = async () => {
    const inst = api();
    if (typeof inst.confirmAllBattleResults === 'function') {
      return unwrap(await inst.confirmAllBattleResults());
    }
    return await httpPost('/a_battles/results');
  };

  // The game's own pre-join BP check (GET /a_battles/{id}).
  const checkBattlePoint = async (battleId) =>
    await callApi('getCheckUserBattlePoint', [battleId], `/a_battles/${battleId}`);

  // POST /a_battles/{id} -- the join itself.
  const joinBattle = async (battleId, summonId, partyId, questType, elementType) => {
    const inst = api();
    if (typeof inst.joinBattle === 'function') {
      return unwrap(await inst.joinBattle(battleId, summonId, partyId, questType, elementType));
    }
    return await httpPost(`/a_battles/${battleId}`, {
      support_a_summon_id: summonId,
      a_party_id: partyId,
      quest_type: questType,
      support_summon_tab_element_type: elementType
    });
  };

  const selectParty = async (partyId) =>
    unwrap(await kh.createInstance('apiAParties').changeDeck(partyId));

  /**
   * When the screens drive the flow, the CLIENT makes the join call, so this
   * script never sees its response -- and that response is the only place a
   * refusal shows up. The server answers 200 with a cannot_progress_info body
   * when the join cannot happen, and the client then simply does not navigate.
   * By "am I in a battle" alone a refusal is indistinguishable from a slow
   * start, so the post is observed instead.
   */
  const lastJoin = { battleId: null, body: null, at: 0 };
  const resetLastJoin = () => { lastJoin.battleId = null; lastJoin.body = null; lastJoin.at = 0; };

  function watchJoins() {
    const http = api()._http;
    if (http.__khRaidWatch) return;
    http.__khRaidWatch = true;
    const post = http.post.bind(http);
    http.post = function (req, mode) {
      const url = typeof req === 'string' ? req : req?.url;
      // POST /a_battles/{id} is the join; anything deeper (/ability, /attack,
      // /result) belongs to the ability script and is not one.
      const match = typeof url === 'string' && url.match(/^\/a_battles\/(\d+)$/);
      const out = post(req, mode);
      if (match) {
        resetLastJoin();
        lastJoin.battleId = Number(match[1]);
        lastJoin.at = Date.now();
        // A Q promise is thenable, so this works without pulling in Q itself.
        Promise.resolve(out).then((res) => { lastJoin.body = unwrap(res); }, () => {});
      }
      return out;
    };
  }

  // GET /a_battles?json={"kind":...} answers
  // { data, max_record_count, unverified_battle_exist, history_battle_exist }.
  const entriesOf = (payload) => {
    if (Array.isArray(payload?.data)) return payload.data.filter((e) => e && typeof e === 'object');
    if (Array.isArray(payload)) return payload.filter((e) => e && typeof e === 'object');
    return [];
  };

  // ------------------------------------------------------------- BP refill --

  const bpGainItems = async () => {
    const inst = kh.createInstance('apiAItems');
    if (typeof inst.getBpGain === 'function') return unwrap(await inst.getBpGain())?.data || [];
    return unwrap(await httpGet('/a_items', { type: 'bp_gain' }))?.data || [];
  };

  const useItem = async (aItemId, num = 1) =>
    unwrap(await kh.createInstance('apiAItems').useItem(aItemId, num));

  // raid.py: refill.png -> use.png -> OK.png. Returns the BP actually on hand.
  async function ensureBp(cost, budget) {
    let pts = await questPoints();
    if ((pts.bp ?? 0) >= cost || !CONFIG.refillBp) return pts.bp ?? 0;

    const items = (await bpGainItems()).filter((i) =>
      !CONFIG.refillItemIds.length || CONFIG.refillItemIds.includes(i.item_id));

    while ((pts.bp ?? 0) < cost && budget.left > 0) {
      const item = items.find((i) => i.num > 0);
      if (!item) { log('  no BP refill items of the allowed kind left'); break; }
      log(`  refill: ${item.name} (+${item.recovered_amount ?? '?'} BP), ${item.num - 1} left`);
      try {
        await useItem(item.a_item_id);
      } catch (err) {
        log(`  refill failed: ${String(err).slice(0, 100)}`, 'err');
        break;
      }
      item.num -= 1;
      budget.left -= 1;
      await nap(CONFIG.stepDelayMs);
      pts = await questPoints();
    }
    return pts.bp ?? 0;
  }

  // ------------------------------------------------------------- selection --

  // Rows this account could actually join right now. raid.py had no way to read
  // any of this -- it counted bp.png icons, which is the same question asked of
  // pixels: a row with a BP icon was a row it could pay for.
  const joinableEntries = (entries, myRank, myBp) => entries.filter((e) => {
    if (e.is_joined || e.is_own_raid) return false;
    const rank = e.require_rank;
    if (myRank != null && rank != null && rank > myRank) return false;
    const bp = e.battle_bp;
    if (!CONFIG.refillBp && myBp != null && bp != null && bp > myBp) return false;
    if (!e.time_left) return false;
    if (typeof e.enemy_hp === 'number' && e.enemy_hp <= 0) return false;
    return true;
  });

  const hpFraction = (e) => ((e.enemy_hp && e.enemy_max) ? (e.enemy_hp / e.enemy_max) : 1);

  /**
   * raid.py: click_specific_occurrence(bp.png, index_to_click=count).
   *
   * The index WAS the policy: with `count` raids already running, take the
   * (count+1)th row that shows a BP icon, in the order the server listed them.
   * Arbitrary, but it is what has been running, so it stays the default. Clamped,
   * because the list is shorter than the index far more often than a pixel bot
   * could notice.
   */
  const pickTarget = (list, inFlight) => {
    if (!list.length) return null;
    if (CONFIG.pick === 'weakest') {
      return list.slice().sort((a, b) => hpFraction(a) - hpFraction(b))[0];
    }
    return list[Math.min(inFlight, list.length - 1)];
  };

  /**
   * joinBattle's five arguments, assembled the way the client does.
   *
   * The entry carries what this account last brought to this quest, which is the
   * closest thing there is to "what the player would have picked":
   *   episodes[0].previous_a_party_id
   *   episodes[0].previous_support_summon_element_type
   * The summon is NOT chosen on merit -- raid.py took the second row of the
   * support list and so does this (CONFIG.summonIndex).
   */
  const joinParams = (entry, supporterList, partyIds) => {
    const episode = (entry.episodes || [{}])[0];
    const element = episode?.previous_support_summon_element_type
      ?? entry.recommended_element_type;
    let partyId = episode?.previous_a_party_id;
    if (partyId == null) partyId = (partyIds || []).find((p) => p) ?? null;

    const chosen = supporterList[CONFIG.summonIndex] || supporterList[0] || null;
    const summonId = chosen?.summon_info?.a_summon_id ?? null;

    return {
      battleId: entry.a_battle_id,
      summonId,
      partyId,
      questType: entry.quest_type || 'raid',
      elementType: element
    };
  };

  // ----------------------------------------------------------- cocos scene --

  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
  const currentBattleId = () => {
    const s = runningScene();
    return s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
  };
  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;

  // Statuses that mean the ability script is still working on the battle it has
  // claimed. It points lastBattleId at a NEW battle the moment it engages but
  // only overwrites `result` when that fight returns, so without this gate the
  // previous raid's `won` reads as this one's and the battle is walked out of the
  // second it starts.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle'];
  const abilityBusy = (st) => !st.status || ABILITY_BUSY.includes(st.status);

  const abilityResultFor = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId || abilityBusy(st)) return null;
    return st.result || null;
  };

  // Terminal outcome per the ability script, or null while it is still fighting.
  // `status` alone is not enough: it settles to 'complete' for a wipe exactly as
  // for a clear.
  const battleOutcome = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId) return null;
    if (st.status === 'error') return 'error';
    if (abilityBusy(st)) return null;
    if (st.status === 'stalled') return 'stalled';
    const res = st.result;
    if (!res) return null;
    if (res.won) return 'win';
    if (res.defeated) return 'defeat';
    if (res.aborted) return 'aborted';
    return st.status === 'complete' ? 'complete' : null;
  };

  // raid.py: image_exists_in_region(in_battle.png).
  function syncBattleFlag() {
    const id = currentBattleId();
    state.battleId = id;
    state.inBattle = id != null;
    if (els.battle) {
      els.battle.textContent = state.inBattle ? `battle ${id}` : 'not in battle';
      els.battle.classList.toggle('on', state.inBattle);
    }
    return state.inBattle;
  }

  // quest/q_006 is the raid-request list -- raid.py's raid_list.png screen.
  // (quest/q_011 is the hosting list, which this script never visits.)
  const RAID_LIST = 'quest/q_006';
  const onRaidList = () => location.hash.includes('q_006');
  const navigateToRaidList = () => kh.createInstance('router').navigate(RAID_LIST);

  // What the client does after a join: fill the battle params and navigate.
  // is_own_raid is false here -- this is somebody else's raid, which is the whole
  // difference between this script and the hoster.
  const navigateToBattle = (entry, joinRes, battleId) => {
    const params = {
      a_battle_id: battleId,
      option_id: joinRes?.option_id ?? null,
      a_quest_id: entry.a_quest_id ?? joinRes?.a_quest_id ?? null,
      quest_id: entry.quest_id ?? null,
      quest_type: entry.quest_type || 'raid',
      is_own_raid: false
    };
    kh.createInstance('router').navigate(
      'battle', params, Object.assign({ ignoreImplicitRoute: false }, params));
    return params;
  };

  // --------------------------------------------------------- cocos widgets --

  // A scene carries every popup it can ever show, built and hidden, so only a
  // widget whose whole ancestor chain is visible is really on screen.
  const visibleChain = (node) => {
    for (let n = node; n; n = n.getParent?.()) {
      if (n.isVisible && !n.isVisible()) return false;
    }
    return true;
  };

  const findVisibleWidget = (name, root) => {
    let hit = null;
    const walk = (node) => {
      if (!node || hit) return;
      if (node._name === name && visibleChain(node)) { hit = node; return; }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(root || runningScene());
    return hit;
  };

  // extractCurrentTouchEvent is the game's own helper; the buttons that matter
  // use the selector+listener pair and leave _touchEventCallback null, so all
  // three routes are needed.
  const pressWidget = (target, root) => {
    const w = typeof target === 'string' ? findVisibleWidget(target, root) : target;
    if (!w) return false;
    try { w.extractCurrentTouchEvent().emulateTouchEnded(); return true; } catch (_) { /* next */ }
    try {
      if (typeof w._touchEventCallback === 'function') {
        w._touchEventCallback(w, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) { /* next */ }
    try {
      if (typeof w._touchEventSelector === 'function') {
        w._touchEventSelector.call(w._touchEventListener, w, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) { /* next */ }
    return false;
  };

  // BaseScene builds its popups into a dedicated popupLayer, so scanning that
  // node instead of the whole scene is what keeps the name-agnostic fallback
  // below safe: nothing outside a popup can be pressed by accident.
  const popupLayerNode = () => {
    const scene = runningScene();
    if (!scene) return null;
    if (scene.popupLayer) return scene.popupLayer;
    if (scene._popupLayer) return scene._popupLayer;
    let hit = null;
    const walk = (node, depth) => {
      if (!node || hit || depth > 4) return;
      if (node._name === 'popupLayer') { hit = node; return; }
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(scene, 0);
    return hit;
  };

  const visiblePopupNodes = () =>
    (popupLayerNode()?.getChildren?.() || []).filter((n) => visibleChain(n));

  const popupButtons = (root) => {
    const out = [];
    const walk = (node) => {
      if (!node) return;
      const name = node._name;
      if (typeof name === 'string' && name.startsWith('btn_') && visibleChain(node)) {
        out.push({ name, node, enabled: node.isEnabled ? node.isEnabled() !== false : true });
      }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(root);
    return out;
  };

  // ------------------------------------------------- start-side confirms --

  // The confirmations a join can raise. Each lives in the scene permanently and
  // hidden, which is why lookups go through findVisibleWidget; which one appears
  // depends on the raid, so pressing is best-effort. Buttons are listed per popup
  // because they differ.
  const CONFIRM_POPUPS = [
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] },
    { name: 'party_change', buttons: ['btn_blue'] }
  ];

  // Tried after a popup's own list. Confirm-side only: btn_cancel and btn_black
  // are absent, so a miss does nothing rather than backing out.
  const CONFIRM_BUTTONS = ['btn_challenge', 'btn_red', 'btn_blue', 'btn_ok'];

  // ONLY these are ever pressed by the name-agnostic fallback: popupLayer also
  // carries the in-battle menu, whose btn_withdrawal would retire the quest, so
  // the allow list matters as much as NEVER_PRESS below it.
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];

  // Which confirmation the last join went through, or null if it needed none.
  let lastConfirmPopup = null;

  /**
   * Press whichever start-side confirmation is on screen, or return null. One
   * popup at a time, so the caller loops: a high-tier raid chains the start check
   * into the attribute-resistance caution.
   */
  const pressStartConfirm = () => {
    for (const entry of CONFIRM_POPUPS) {
      const popup = findVisibleWidget(entry.name);
      if (!popup) continue;
      const order = entry.buttons.concat(
        CONFIRM_BUTTONS.filter((b) => !entry.buttons.includes(b)));
      for (const button of order) {
        if (pressWidget(button, popup)) return `${entry.name}/${button}`;
      }
    }

    for (const popup of visiblePopupNodes()) {
      // Allow list first, deny list second. A button in neither is left alone --
      // an unrecognised popup is skipped rather than guessed at.
      const buttons = popupButtons(popup).filter((b) =>
        GENERIC_CONFIRM_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name));
      if (!buttons.length) continue;
      buttons.sort((x, y) =>
        GENERIC_CONFIRM_ORDER.indexOf(x.name) - GENERIC_CONFIRM_ORDER.indexOf(y.name));
      for (const button of buttons) {
        if (!button.enabled) continue;
        if (pressWidget(button.node)) return `${popup._name || '?'}/${button.name}`;
      }
    }
    return null;
  };

  // Buttons that advance a FINISHED battle: the result OK, the reward screens and
  // the quest-result screen behind them. Allow list first, deny list second --
  // the in-battle menu lives under popupLayer too and its btn_withdrawal would
  // retire the quest, while btn_retry would re-run it.
  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip|retry/i;

  const advanceButtons = (root, accept) => popupButtons(root)
    .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name)
      && (!accept || accept(b.name)))
    .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));

  // Popups first (they sit above everything), then the scene: the battle-result
  // "tap to continue" widget is part of the battle UI, not a popup.
  const pressAdvance = (accept) => {
    for (const root of visiblePopupNodes().concat([runningScene()])) {
      for (const button of advanceButtons(root, accept)) {
        if (pressWidget(button.node)) return `${root?._name || 'scene'}/${button.name}`;
      }
    }
    return null;
  };

  // For a screen that advances on a tap anywhere rather than a named button. The
  // PC client registers mouse handlers only, so a synthetic mousedown/up/click is
  // what a real tap looks like to it.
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

  // ------------------------------------------------------- screen widgets --

  // The support-eidolon list, raid.py's eido_pick.png screen. Both the host and
  // the join setup expose it through the same delegate method, so the check keys
  // off that rather than a scene name.
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  // The rows of that list. Each is a plain Layer whose getUserData() is the raw
  // supporter record the delegate wants -- raid.py's eido_choose.png occurrences.
  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  /**
   * The rows of the raid-request list, in the order the screen draws them --
   * raid.py's bp.png occurrences.
   *
   * The scene name and the controller field for q_006 are not documented
   * anywhere in this repo, so the rows are found by what they CARRY rather than
   * by what they are called: a row panel's user data is the raid-request record,
   * and that record is the only thing in the scene graph holding an a_battle_id.
   * Recursion stops at a match, so a row's children cannot be mistaken for more
   * rows.
   */
  const raidRowPanels = (root) => {
    const out = [];
    const walk = (node, depth) => {
      if (!node || depth > 14) return;
      let data = null;
      try { data = node.getUserData?.(); } catch (_) { data = null; }
      const id = data && (data.a_battle_id ?? data.battle_id);
      if (id) { out.push({ node, data, battleId: id }); return; }
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(root || runningScene(), 0);
    return out;
  };

  const onRaidListScene = () => onRaidList() || raidRowPanels().length > 0;

  // Press one raid row the way a touch would. Rows are Layers with a touch
  // listener; if that fails, a row that carries its own button is pressed there.
  const pressRaidRow = (row) => {
    if (pressWidget(row.node)) return 'panel';
    const inner = popupButtons(row.node).filter((b) =>
      b.enabled && !NEVER_PRESS.test(b.name));
    for (const button of inner) {
      if (pressWidget(button.node)) return `panel/${button.name}`;
    }
    // Some lists route the touch through the delegate rather than the row.
    const delegate = runningScene()?._delegate;
    for (const name of ['_touchRaidRequestPanel', '_touchBattlePanel',
      '_touchQuestPanel', 'onTouchQuestPanel']) {
      if (typeof delegate?.[name] === 'function') {
        try { delegate[name](row.node, row.data); return `delegate.${name}`; } catch (_) { /* next */ }
      }
    }
    return null;
  };

  // Debug aid: the rows this script can see, for checking the discovery above
  // against what is actually on screen. khRaid.listRows() in the console.
  const listRows = () => raidRowPanels().map((r, i) => ({
    index: i,
    battleId: r.battleId,
    name: r.data?.enemy_name ?? null,
    bp: r.data?.battle_bp ?? null,
    joined: r.data?.is_joined ?? null,
    own: r.data?.is_own_raid ?? null
  }));

  // Debug aid: what the current screen exposes, so a wrong assumption above can
  // be corrected without guessing. khRaid.inspectScene() in the console.
  const inspectScene = () => {
    const scene = runningScene();
    const names = [];
    const walk = (node, depth) => {
      if (!node || depth > 6) return;
      if (node._name) {
        names.push(`${'  '.repeat(depth)}${node._name}${visibleChain(node) ? '' : '  (hidden)'}`);
      }
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(scene, 0);
    return {
      hash: location.hash,
      sceneName: kh.createInstance('router').getCurrentSceneName?.(),
      fragment: kh.createInstance('router').getCurrentFragment?.(),
      delegateKeys: scene?._delegate ? Object.keys(scene._delegate) : null,
      rows: listRows(),
      supporterRows: supporterPanels().panels.length,
      onSetupScreen: onSetupScreen(),
      widgets: names
    };
  };

  // Debug aid: what is on screen right now, for pinning an unknown popup.
  const dumpPopups = () => ({
    popupLayer: popupLayerNode()?._name ?? null,
    visible: visiblePopupNodes().map((p) => ({
      name: p._name ?? null,
      buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`)
    }))
  });

  // ------------------------------------------------------------ raid flows --

  /**
   * Join a raid the way a player does, one screen at a time. This is raid.py's
   * exact path with the mouse taken out:
   *
   *   raid list (q_006)      raid.py: click bp.png occurrence #count
   *     -> support summons   raid.py: eido_pick.png -> eido_choose.png #1
   *     -> Go to Quest       raid.py: go_to_quest.png
   *     -> confirmations     raid.py: OK.png / cancel.png pile
   *     -> battle
   *
   * Nothing here computes a party or a summon element: landing on the setup
   * screen makes the game restore what it remembers for this raid, which is the
   * whole point of walking the screens instead of posting the join.
   *
   * `entry` is the API row picked for this tick, or null when the list could not
   * be read -- in which case the row index alone decides, exactly as raid.py did.
   */
  async function joinViaScreens(entry, rowIndex) {
    // ------------------------------------------------ 1. the raid list --
    if (!onRaidListScene()) {
      setPhase('opening the raid list', true);
      navigateToRaidList();
      await nap(CONFIG.screenDwellMs);
    }

    let rows = [];
    for (let i = 0; i < 20; i += 1) {
      rows = raidRowPanels();
      if (rows.length) break;
      await sleep(500);
    }
    if (!rows.length) {
      log('  no raid rows on screen (khRaid.inspectScene() to see what is there)', 'err');
      return 'no-rows';
    }

    // Prefer the row that matches the raid the list picked; fall back to the
    // position, which is all raid.py ever had.
    let row = entry ? rows.find((r) => r.battleId === entry.a_battle_id) : null;
    if (!row) {
      const idx = Math.min(Math.max(rowIndex, 0), rows.length - 1);
      row = rows[idx];
      if (entry) log(`  row for battle ${entry.a_battle_id} not drawn, using row #${idx}`);
    }
    if (row.data?.is_joined || row.data?.is_own_raid) {
      log('  picked row is already joined, skipping this pass');
      return 'already-joined';
    }

    resetLastJoin();
    lastConfirmPopup = null;
    const pressed = pressRaidRow(row);
    if (!pressed) {
      log(`  could not press row for battle ${row.battleId}`, 'err');
      return 'row-not-pressed';
    }
    log(`  pressed raid row ${row.battleId} (${pressed})`);
    await sleep(CONFIG.walkStepDelayMs);

    // ------------------------------- 2. confirmations, then the setup screen --
    // A raid can raise its start check before the setup screen is built, so
    // confirming and waiting are the same loop.
    const setupBy = Date.now() + CONFIG.setupWaitMs;
    while (Date.now() < setupBy && !state.abort) {
      if (onSetupScreen()) break;
      if (syncBattleFlag()) return 'in-battle';   // some raids skip the setup
      const confirmed = pressStartConfirm();
      if (confirmed) {
        lastConfirmPopup = confirmed;
        log(`  confirmed via ${confirmed}`);
        await sleep(CONFIG.walkStepDelayMs);
        continue;
      }
      await sleep(250);
    }
    if (state.abort) return 'aborted';
    if (!onSetupScreen()) {
      if (syncBattleFlag()) return 'in-battle';
      log('  never reached the support-summon screen', 'err');
      return 'no-setup-screen';
    }

    // --------------------------------------------- 3. the support summon --
    const delegate = runningScene()._delegate;
    let panels = [];
    let controller = null;
    for (let i = 0; i < 20; i += 1) {
      ({ controller, panels } = supporterPanels());
      if (panels.length) break;
      await sleep(500);
    }
    if (!panels.length) {
      log('  support summon list never filled', 'err');
      return 'no-supporters';
    }
    await sleep(CONFIG.stepDelayMs);

    // raid.py: eido_choose.png occurrence 1, the second row.
    const panel = panels[CONFIG.summonIndex] || panels[0];
    try {
      delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
    } catch (_) { /* tab already right */ }
    delegate._touchSupportSummonPanel(panel, panel.getUserData());
    log(`  picked support summon #${panels.indexOf(panel)} of ${panels.length}`);
    await sleep(CONFIG.walkStepDelayMs);

    // ------------------------------------------------- 4. Go to Quest --
    // The party popup is what carries it (btn_blue). It animates in, and a press
    // into the animation is swallowed, so the wait is per-attempt.
    let pressedGo = false;
    for (let i = 0; i < 20 && !state.abort; i += 1) {
      await sleep(500);
      const popup = findVisibleWidget('party_change');
      if (popup) {
        await sleep(CONFIG.stepDelayMs);
        if (pressWidget('btn_blue', popup)) { pressedGo = true; break; }
      }
      // Not every raid routes through the popup; a plain Go to Quest button on
      // the scene is the other shape raid.py clicked (go_to_quest.png).
      for (const name of ['btn_to_quest', 'btn_blue', 'btn_challenge']) {
        if (pressWidget(name)) { pressedGo = true; break; }
      }
      if (pressedGo) break;
    }
    if (state.abort) return 'aborted';
    if (!pressedGo) {
      log('  no Go to Quest button appeared', 'err');
      return 'no-go-button';
    }
    await sleep(CONFIG.walkStepDelayMs);

    // ------------------------------- 5. the confirm chain, then the battle --
    // From here the client either goes straight to the battle or raises one or
    // more confirmations. Only the join RESPONSE or the battle scene proves the
    // chain got through, so both are watched and every popup seen is named --
    // that is the fastest way to pin one this table does not know.
    const deadline = Date.now() + CONFIG.confirmWaitMs;
    const seen = new Set();
    while (Date.now() < deadline && !state.abort) {
      if (syncBattleFlag()) return 'in-battle';
      if (lastJoin.body && !visiblePopupNodes().length) break;

      for (const popup of visiblePopupNodes()) {
        const name = popup._name || '(unnamed)';
        if (seen.has(name)) continue;
        seen.add(name);
        log(`  popup: ${name} [${popupButtons(popup).map((b) => b.name).join(', ')}]`);
      }
      const confirmed = pressStartConfirm();
      if (confirmed) {
        lastConfirmPopup = confirmed;
        log(`  confirmed via ${confirmed}`);
        await sleep(CONFIG.walkStepDelayMs);
        continue;
      }
      await sleep(250);
    }
    if (state.abort) return 'aborted';
    if (syncBattleFlag()) return 'in-battle';

    if (!lastJoin.body) {
      return seen.size ? `stuck on popup: ${[...seen].join(', ')}` : 'no join response';
    }
    // The join landed but the scene has not caught up; the caller waits for it.
    const refusal = lastJoin.body?.cannot_progress_info;
    if (refusal) {
      log(`  server refused the join: ${JSON.stringify(refusal).slice(0, 160)}`, 'err');
      return 'refused';
    }
    return 'joined';
  }

  /**
   * raid.py: result.png -> return.png, and the resus/continue branch that bailed
   * out of a battle it could not win.
   *
   * Press OK/next while the battle scene is up, a few more for the reward screens,
   * then navigate to the raid list outright. A raid DEFEAT leaves the battle ALIVE
   * (the ability script rebuilds the scene for the rescue flow and says so with
   * post.reloaded); pressing next inside a live battle would act in it, so that
   * case only navigates away -- which is what raid.py did when it clicked cancel
   * and went back to the quest list.
   */
  async function leaveBattleToRaidList(battleId) {
    setPhase(`leaving battle ${battleId}`, true);
    const deadline = Date.now() + CONFIG.leaveBattleMs;
    const live = abilityResultFor(battleId)?.post?.reloaded === true;
    const used = new Map();
    let reported = false;
    let taps = 0;

    while (!live && Date.now() < deadline && !state.abort && used.size <= ADVANCE_ORDER.length) {
      if (!syncBattleFlag()) break;
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        const name = hit.split('/').pop();
        used.set(name, (used.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      } else {
        // Nothing left to press. Name what IS on screen once -- that is how the
        // allow list gets corrected -- then tap, for a screen that advances on a
        // touch rather than a button.
        if (!reported) {
          reported = true;
          for (const popup of visiblePopupNodes().concat([runningScene()])) {
            const names = popupButtons(popup).map((b) => b.name);
            if (names.length) log(`  screen ${popup?._name || 'scene'}: ${names.join(', ')}`);
          }
        }
        if (taps >= CONFIG.maxCanvasTaps) break;
        taps += 1;
        clickCanvas();
      }
      await nap(CONFIG.stepDelayMs);
    }

    const rewardUsed = new Map();
    for (let i = 0; i < CONFIG.leaveBattlePresses && !live && !state.abort; i += 1) {
      if (onRaidList()) break;
      const hit = pressAdvance((name) => (rewardUsed.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (!hit) break;
      const name = hit.split('/').pop();
      rewardUsed.set(name, (rewardUsed.get(name) || 0) + 1);
      log(`  ok: ${hit}`);
      await nap(CONFIG.stepDelayMs);
    }

    if (state.abort) return false;
    setPhase('returning to raid list', true);
    try { navigateToRaidList(); } catch (err) {
      log(`  back to ${RAID_LIST} failed: ${String(err).slice(0, 120)}`, 'err');
    }
    await nap(CONFIG.screenDwellMs);
    return !syncBattleFlag();
  }

  /**
   * raid.py's in_battle.png loop: wait for the fight to be entered, let the
   * ability script run it, walk out when it is over.
   *
   * Coordination is unchanged -- the ability script polls every second and claims
   * any battle scene it has not seen, so navigating is the whole handover.
   */
  async function waitForBattle(battleId) {
    const started = Date.now();
    const deadline = started + CONFIG.battleTimeoutMs;

    setPhase(`entering battle ${battleId}`, true);
    while (Date.now() < deadline && !state.abort) {
      if (syncBattleFlag() && state.battleId === battleId) break;
      await sleep(500);
    }
    if (state.abort) return 'aborted';
    if (state.battleId !== battleId) return 'never-entered';

    if (!abilityInstalled()) {
      // Nothing will fight this. Leave the raid joined and move on, the way
      // raid.py's bail-out branch left a raid running.
      setPhase('no fighter; leaving raid open', true);
      await sleep(CONFIG.unattendedGraceMs);
      navigateToRaidList();
      await nap(CONFIG.screenDwellMs);
      syncBattleFlag();
      return 'unattended';
    }

    setPhase(`fighting battle ${battleId}`, true);
    const engageBy = Date.now() + CONFIG.engageWaitMs;
    let engaged = false;
    let lastNote = 0;

    while (Date.now() < deadline) {
      if (state.abort) return 'aborted';

      const st = abilityState();
      if (!engaged && st && st.lastBattleId === battleId) {
        engaged = true;
        log(`  ability script engaged battle ${battleId}`);
      }
      if (!engaged && Date.now() > engageBy) {
        log(`  ability script never engaged battle ${battleId}`
          + ` (status ${st?.status ?? 'none'}, on ${st?.lastBattleId ?? 'nothing'})`, 'err');
        return 'not-engaged';
      }

      const outcome = battleOutcome(battleId);
      if (outcome) {
        log(`  battle ${battleId} finished: ${outcome}`);
        state.fought += 1;
        await leaveBattleToRaidList(battleId);
        return outcome;
      }
      if (!syncBattleFlag() || state.battleId !== battleId) return 'left';

      // A raid can run for minutes. Say so periodically, or a working run is
      // indistinguishable from a hung one.
      if (Date.now() - lastNote > CONFIG.fightNoteMs) {
        lastNote = Date.now();
        setPhase(`fighting battle ${battleId} (${Math.round((Date.now() - started) / 1000)}s)`, true);
      }
      await sleep(1000);
    }
    syncBattleFlag();
    return 'timeout';
  }

  // raid.py: unconfirmed.png -> click -> batch_check.png, looping until clear.
  async function confirmResults() {
    const pending = entriesOf(await unverified());
    if (!pending.length) return 0;
    setPhase(`confirming ${pending.length} result(s)`, true);
    await confirmAllResults();
    state.confirmed += pending.length;
    log(`confirmed ${pending.length} result(s)`, 'ok');
    await nap(CONFIG.stepDelayMs);
    return pending.length;
  }

  // ---------------------------------------------------------------- driver --

  const account = { rank: null, partyIds: [] };

  // Rank and parties are used to filter the API list and to fill a direct join.
  // Screen mode needs neither, so a failure here is logged and shrugged off.
  async function loadAccount() {
    try {
      const [acct, parties] = await Promise.all([me(), partyList()]);
      account.rank = acct?.rank ?? acct?.player_info?.rank ?? null;
      account.partyIds = parties || [];
    } catch (err) {
      log(`could not read account info (${String(err).slice(0, 100)})`, 'err');
    }
    els.rank.textContent = account.rank ?? '--';
  }

  async function refresh() {
    syncBattleFlag();
    // The ability script may install after this one did; re-evaluate rather than
    // leaving a warning up that stopped being true.
    checkWarning();
    const pts = await questPoints();
    els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    els.bp.textContent = `${pts.bp ?? '--'}/${pts.max_bp ?? '--'}`;

    // The list read is allowed to fail. Screen mode does not need it -- the rows
    // on screen are the list -- so a bundle that answers the raid-request call
    // differently must not take the whole loop down with it.
    let entries = [];
    try {
      entries = entriesOf(await raidRequests());
      state.apiList = true;
    } catch (err) {
      if (state.apiList !== false) {
        log(`raid list API unavailable (${String(err).slice(0, 100)});`
          + ' reading the rows off the screen instead', 'err');
      }
      state.apiList = false;
    }
    // raid.py counted battle_count.png icons for this; the list says it outright,
    // so in-flight is recomputed every tick rather than carried in a counter.
    state.inFlight = entries.filter((e) => e.is_joined).length;
    state.listed = entries.length;
    const joinable = joinableEntries(entries, account.rank, pts.bp);
    const target = state.inFlight < CONFIG.maxConcurrentRaids
      ? pickTarget(joinable, state.inFlight) : null;

    // Without the API list, in-flight comes off the screen: the rows say which
    // raids this account has already joined.
    if (!entries.length && state.apiList === false) {
      const rows = raidRowPanels();
      state.listed = rows.length;
      state.inFlight = rows.filter((r) => r.data?.is_joined).length;
    }

    els.flight.textContent = `${state.inFlight}/${CONFIG.maxConcurrentRaids}`;
    renderRows(entries, joinable, target);
    return { points: pts, entries, joinable, target };
  }

  /**
   * One pass of raid.py's priority chain. Same order, same precedence; each branch
   * returns the wait before the next pass.
   */
  async function tick(budget) {
    // raid.py: in_battle.png -- the fight outranks everything else on screen.
    if (syncBattleFlag()) {
      const id = state.battleId;
      log(`already in battle ${id}`);
      await waitForBattle(id);
      return CONFIG.stepDelayMs;
    }

    // raid.py: unconfirmed.png + batch_check.png. Confirming is what frees a slot,
    // so it runs before anything looks at how many raids are in flight.
    try {
      if (await confirmResults()) return CONFIG.stepDelayMs;
    } catch (err) {
      log(`  could not confirm results: ${String(err).slice(0, 120)}`, 'err');
    }

    const { target } = await refresh();

    // raid.py: `count == 3` -- every slot busy, nothing to do but wait for one of
    // them to finish and turn into an unconfirmed result.
    if (state.inFlight >= CONFIG.maxConcurrentRaids) {
      setPhase(`${state.inFlight} raids in flight, waiting for a result`);
      return CONFIG.listIdleMs;
    }

    // raid.py: no_raid.png -> event_reload + regular. The list is just re-read.
    // In screen mode a missing target is not a reason to stop: the row index is
    // the policy, and the rows are on screen whether the API answered or not.
    if (!target && !CONFIG.useScreens) {
      setPhase(`${state.listed} listed, none joinable`);
      return CONFIG.listIdleMs;
    }

    // ------------------------------------------------------- screen mode --
    if (CONFIG.useScreens) {
      if (!target && state.apiList !== false) {
        setPhase(`${state.listed} listed, none joinable`);
        return CONFIG.listIdleMs;
      }
      setPhase(target
        ? `joining ${target.enemy_name ?? target.a_battle_id} by screen`
        : `joining row #${state.inFlight} by screen`, true);

      const outcome = await joinViaScreens(target, state.inFlight);
      log(`  join walk: ${outcome}`, outcome === 'joined' || outcome === 'in-battle' ? 'ok' : 'err');

      if (outcome === 'joined' || outcome === 'in-battle') {
        state.joined += 1;
        els.joined.textContent = state.joined;
        // The client navigates into the battle itself; wait for whichever battle
        // it lands in rather than assuming the one that was picked.
        for (let i = 0; i < 20 && !syncBattleFlag() && !state.abort; i += 1) await sleep(500);
        if (syncBattleFlag()) await waitForBattle(state.battleId);
        return CONFIG.stepDelayMs;
      }
      if (outcome === 'already-joined') return CONFIG.stepDelayMs;
      // Anything else leaves the screen somewhere unknown. Go back to the list
      // and let the next pass start clean, the way raid.py's `continue` did.
      navigateToRaidList();
      await nap(CONFIG.screenDwellMs);
      return CONFIG.listIdleMs;
    }

    // ---------------------------------------------------------- API mode --
    const hp = target.enemy_max ? (100 * target.enemy_hp / target.enemy_max).toFixed(1) : '?';
    log(`target: ${target.enemy_name ?? '?'} Lv${target.enemy_level ?? '?'} `
      + `battle=${target.a_battle_id} bp=${target.battle_bp ?? '?'} hp=${hp}% `
      + `left=${target.time_left ?? '?'}`);

    // raid.py: refill.png -> use.png -> OK.png (off by default, see CONFIG).
    const bp = await ensureBp(target.battle_bp ?? 0, budget);
    if (target.battle_bp != null && bp < target.battle_bp) {
      setPhase(`BP ${bp} < ${target.battle_bp}, waiting`);
      return CONFIG.listIdleMs;
    }

    // raid.py: eido_pick.png -> eido_choose.png occurrence 1.
    setPhase(`joining ${target.enemy_name ?? target.a_battle_id}`, true);
    const episode = (target.episodes || [{}])[0];
    const element = episode?.previous_support_summon_element_type
      ?? target.recommended_element_type;
    const params = joinParams(target, await supporters(element), account.partyIds);

    if (!params.battleId || params.summonId == null || params.partyId == null) {
      log(`  incomplete join params ${JSON.stringify(params)}, skipping`, 'err');
      return CONFIG.listIdleMs;
    }

    // The game's own pre-join check, non-fatal: raid.py never had it, and a bundle
    // without the method must not block the join.
    try {
      const check = await checkBattlePoint(params.battleId);
      if (check && check.is_enough_battle_point === false) {
        log('  server says not enough BP for this raid', 'err');
        return CONFIG.listIdleMs;
      }
    } catch (_) { /* optional */ }

    // Observed client order: PUT /a_parties/{id} then POST /a_battles/{id}.
    await selectParty(params.partyId);
    await nap(CONFIG.stepDelayMs);
    const res = await joinBattle(params.battleId, params.summonId, params.partyId,
      params.questType, params.elementType);
    state.joined += 1;
    els.joined.textContent = state.joined;
    const battleId = res?.next_info?.id ?? res?.a_battle_id ?? params.battleId;
    log(`joined battle ${battleId} (party ${params.partyId}, summon ${params.summonId})`, 'ok');

    // raid.py: go_to_quest.png -- into the fight.
    await nap(CONFIG.stepDelayMs);
    navigateToBattle(target, res, battleId);
    await nap(CONFIG.screenDwellMs);
    await waitForBattle(battleId);
    return CONFIG.stepDelayMs;
  }

  async function runLoop() {
    await loadAccount();
    const budget = { left: CONFIG.refillBp ? CONFIG.maxRefillsPerRun : 0 };

    while (state.running && !state.abort) {
      let wait = CONFIG.pollMs;
      try {
        wait = (await tick(budget)) ?? CONFIG.pollMs;
        state.errors = 0;
      } catch (err) {
        state.errors += 1;
        log(`${String(err).slice(0, 160)} (${state.errors})`, 'err');
        // raid.py: server_error.png -> click, F5, enter.
        if (CONFIG.reloadOnError && state.errors >= CONFIG.errorsBeforeReload) {
          log('too many failures in a row, reloading the page', 'err');
          location.reload();
          return;
        }
        wait = CONFIG.listIdleMs;
      }
      if (!state.running || state.abort) break;
      await nap(wait);
    }
  }

  async function start() {
    if (state.running) return;
    if (typeof kh === 'undefined' || typeof kh.createInstance !== 'function') {
      log('game not ready in this frame', 'err');
      return;
    }
    state.running = true;
    state.abort = false;
    state.errors = 0;
    els.go.textContent = 'Stop';
    els.go.classList.add('stop');
    els.dot.classList.add('on');
    try {
      await runLoop();
    } catch (err) {
      log(String(err).slice(0, 200), 'err');
    } finally {
      state.running = false;
      state.abort = false;
      els.go.textContent = 'Start Running';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      setPhase('idle');
    }
  }

  // raid.py's esc killswitch, minus the process kill: stop after the current step
  // rather than mid-call.
  function stop() {
    if (!state.running) return;
    state.abort = true;
    log('stopping after the current step...');
  }

  // -------------------------------------------------------------------- UI --

  const css = `
    #kh-raid { position: fixed; top: 12px; right: 12px; z-index: 2147483647;
      width: 274px; font: 12px/1.45 ui-sans-serif, system-ui, sans-serif;
      color: #e8eaf0; background: #14161cf2; border: 1px solid #2c3140;
      border-radius: 10px; box-shadow: 0 8px 28px #0009; user-select: none; }
    #kh-raid * { box-sizing: border-box; }
    #kh-raid .hd { display: flex; align-items: center; gap: 8px; padding: 9px 11px;
      border-bottom: 1px solid #262b38; cursor: move; }
    #kh-raid .hd b { font-size: 12px; font-weight: 650; letter-spacing: .2px; flex: 1; }
    #kh-raid .dot { width: 7px; height: 7px; border-radius: 50%; background: #4b5263; }
    #kh-raid .dot.on { background: #3ddc91; box-shadow: 0 0 7px #3ddc91aa; }
    #kh-raid .dot.busy { background: #f0b46a; box-shadow: 0 0 7px #f0b46aaa; }
    #kh-raid .min { cursor: pointer; opacity: .55; padding: 0 3px; }
    #kh-raid .min:hover { opacity: 1; }
    #kh-raid .bd { padding: 10px 11px 11px; }
    #kh-raid.collapsed .bd { display: none; }
    #kh-raid .pts { display: flex; gap: 10px; font-variant-numeric: tabular-nums;
      color: #9aa3b5; margin-bottom: 4px; }
    #kh-raid .pts b { color: #e8eaf0; font-weight: 600; }
    #kh-raid .battle { font-size: 10px; padding: 1px 6px; border-radius: 4px;
      background: #232836; color: #79839a; margin-left: auto; }
    #kh-raid .battle.on { background: #1d3327; color: #6fd39a; }
    #kh-raid .stats { display: flex; gap: 10px; color: #79839a; font-size: 11px;
      margin-bottom: 6px; font-variant-numeric: tabular-nums; }
    #kh-raid .stats b { color: #c3cad8; font-weight: 600; }
    #kh-raid .phase { color: #79839a; font-size: 11px; margin-bottom: 8px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #kh-raid .rows { max-height: 150px; overflow-y: auto; margin-bottom: 8px; }
    #kh-raid .row { display: flex; align-items: center; gap: 7px; padding: 3px 0;
      border-bottom: 1px solid #1e222c; }
    #kh-raid .row:last-child { border-bottom: 0; }
    #kh-raid .nm { flex: 1; color: #c3cad8; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    #kh-raid .meta { color: #79839a; font-size: 11px; font-variant-numeric: tabular-nums; }
    #kh-raid .tag { font-size: 10px; padding: 1px 5px; border-radius: 4px;
      background: #232836; color: #9aa3b5; }
    #kh-raid .tag.pick { background: #1c2b4a; color: #86aaf5; }
    #kh-raid .tag.in { background: #1d3327; color: #6fd39a; }
    #kh-raid .tag.skip { background: #2a1e22; color: #d3808f; }
    #kh-raid label.opt { display: flex; align-items: center; gap: 6px;
      color: #9aa3b5; font-size: 11px; margin-bottom: 8px; cursor: pointer; }
    #kh-raid button { width: 100%; padding: 8px; border: 0; border-radius: 7px;
      font: inherit; font-weight: 650; cursor: pointer; background: #3b6df5; color: #fff; }
    #kh-raid button:hover { filter: brightness(1.1); }
    #kh-raid button.stop { background: #d3455b; }
    #kh-raid button.sub { margin-top: 6px; background: #2b3242; font-weight: 550; }
    #kh-raid .warn { margin-top: 8px; padding: 6px 7px; border-radius: 6px;
      background: #2a1e22; color: #e8879a; font-size: 11px; }
    #kh-raid .log { margin-top: 9px; max-height: 96px; overflow-y: auto;
      font: 11px/1.5 ui-monospace, monospace; color: #8b94a8;
      background: #0f1116; border: 1px solid #21262f; border-radius: 6px; padding: 6px 7px; }
    #kh-raid .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-raid .log .err { color: #e8879a; }
    #kh-raid .log .ok { color: #6fd39a; }
  `;

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'kh-raid';
    root.innerHTML = `
      <div class="hd">
        <span class="dot"></span><b>Raid Runner</b><span class="min" title="Collapse">-</span>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> &nbsp; BP <b class="bp">--</b>
          &nbsp; Rank <b class="rank">--</b><span class="battle">not in battle</span></div>
        <div class="stats">in flight <b class="flight">0/3</b>
          &nbsp; joined <b class="joined">0</b>
          &nbsp; confirmed <b class="conf">0</b></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt"><input type="checkbox" class="screens" checked>
          Walk the real screens (game picks party &amp; summon)</label>
        <label class="opt"><input type="checkbox" class="weakest">
          Join the weakest raid instead of row #(in flight)</label>
        <button class="go">Start Running</button>
        <button class="sub confirm">Confirm pending results</button>
        <button class="sub leave">Leave battle -&gt; raid list</button>
        <div class="warn" style="display:none"></div>
        <div class="log"></div>
      </div>`;
    document.body.appendChild(root);

    Object.assign(els, {
      root,
      dot: root.querySelector('.dot'),
      ap: root.querySelector('.ap'),
      bp: root.querySelector('.bp'),
      rank: root.querySelector('.rank'),
      battle: root.querySelector('.battle'),
      flight: root.querySelector('.flight'),
      joined: root.querySelector('.joined'),
      conf: root.querySelector('.conf'),
      phase: root.querySelector('.phase'),
      rows: root.querySelector('.rows'),
      screens: root.querySelector('.screens'),
      weakest: root.querySelector('.weakest'),
      go: root.querySelector('.go'),
      confirm: root.querySelector('.confirm'),
      leave: root.querySelector('.leave'),
      warn: root.querySelector('.warn'),
      log: root.querySelector('.log')
    });

    els.flight.textContent = `0/${CONFIG.maxConcurrentRaids}`;
    root.querySelector('.min').onclick = () => root.classList.toggle('collapsed');
    els.go.onclick = () => (state.running ? stop() : start());
    els.confirm.onclick = () => confirmResults().catch((e) => log(String(e).slice(0, 160), 'err'));
    // Manual walk-out, for a battle that finished while nothing was running.
    els.leave.onclick = () => leaveBattleToRaidList(currentBattleId());
    els.screens.checked = CONFIG.useScreens;
    els.screens.onchange = () => { CONFIG.useScreens = els.screens.checked; };
    els.weakest.checked = CONFIG.pick === 'weakest';
    els.weakest.onchange = () => { CONFIG.pick = els.weakest.checked ? 'weakest' : 'positional'; };

    // drag by header
    const hd = root.querySelector('.hd');
    let dx = 0, dy = 0, dragging = false;
    hd.addEventListener('mousedown', (e) => {
      dragging = true; dx = e.clientX - root.offsetLeft; dy = e.clientY - root.offsetTop;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      root.style.left = `${e.clientX - dx}px`;
      root.style.top = `${e.clientY - dy}px`;
      root.style.right = 'auto';
    });
    window.addEventListener('mouseup', () => { dragging = false; });

    // raid.py bound space (pause) and esc (kill). Both belong to the game in a
    // browser, so the bindings move up a modifier.
    window.addEventListener('keydown', (e) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      if (e.code === 'KeyX') { e.preventDefault(); stop(); }
      if (e.code === 'Space') { e.preventDefault(); if (state.running) stop(); else start(); }
    }, true);
  }

  function checkWarning() {
    if (!els.warn) return;
    if (!abilityInstalled()) {
      els.warn.textContent = 'Ability script not detected - raids will be joined '
        + 'and entered, but nothing will fight them.';
      els.warn.style.display = '';
    } else {
      els.warn.style.display = 'none';
    }
  }

  function setPhase(text, busy = false) {
    state.phase = text;
    if (els.phase) els.phase.textContent = text;
    if (els.dot) els.dot.classList.toggle('busy', busy);
  }

  function log(msg, cls = '') {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
    els.log.appendChild(line);
    els.log.scrollTop = els.log.scrollHeight;
    while (els.log.children.length > 200) els.log.removeChild(els.log.firstChild);
  }

  function renderRows(entries, joinable, target) {
    els.conf.textContent = state.confirmed;
    els.joined.textContent = state.joined;
    els.rows.innerHTML = '';
    const joinableIds = new Set(joinable.map((e) => e.a_battle_id));
    for (const e of entries.slice(0, 12)) {
      const hp = e.enemy_max ? `${(100 * e.enemy_hp / e.enemy_max).toFixed(0)}%` : '--';
      const isTarget = target && e.a_battle_id === target.a_battle_id;
      const open = joinableIds.has(e.a_battle_id);
      const cls = e.is_joined ? 'in' : (isTarget ? 'pick' : (open ? '' : 'skip'));
      const label = e.is_joined ? 'joined' : (isTarget ? 'next' : (open ? 'open' : 'skip'));
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = `
        <span class="nm">${e.enemy_name ?? e.a_battle_id}</span>
        <span class="meta">${hp} &middot; ${e.battle_bp ?? '?'}BP</span>
        <span class="tag ${cls}">${label}</span>`;
      els.rows.appendChild(div);
    }
    if (!entries.length) {
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = '<span class="nm">no raid requests listed</span>';
      els.rows.appendChild(div);
    }
  }

  // --------------------------------------------------------------- startup --

  (async function init() {
    // raid.py: start_game.png / logo.png -- wait for the game to boot.
    for (let i = 0; i < 120; i += 1) {
      if (typeof kh !== 'undefined' && typeof kh.createInstance === 'function'
          && typeof cc !== 'undefined' && document.body) break;
      await sleep(1000);
    }
    if (!document.body) return;
    buildUI();
    checkWarning();
    try { watchJoins(); } catch (err) {
      log(`could not watch joins: ${String(err).slice(0, 120)}`, 'err');
    }

    window.khRaid = {
      start, stop, refresh, CONFIG, state,
      raidRequests, unverified, confirmResults, checkBattlePoint, joinBattle,
      questPoints, supporters, partyList, me, entriesOf, joinableEntries,
      pickTarget, joinParams, ensureBp,
      joinViaScreens, raidRowPanels, listRows, pressRaidRow, supporterPanels,
      onSetupScreen, onRaidListScene, pressStartConfirm, inspectScene,
      waitForBattle, leaveBattleToRaidList, navigateToRaidList, navigateToBattle,
      syncBattleFlag, battleOutcome, abilityState, pressAdvance, pressWidget,
      findVisibleWidget, dumpPopups, visiblePopupNodes, popupButtons, clickCanvas,
      get lastJoin() { return lastJoin; },
      get lastConfirmPopup() { return lastConfirmPopup; }
    };

    log(`ready${abilityInstalled() ? ' (ability script detected)' : ''}`
      + ` - ${CONFIG.useScreens ? 'screen mode' : 'API mode'}`);
    log('ctrl+shift+space start/stop, ctrl+shift+x stop');
    try {
      await loadAccount();
      await refresh();
    } catch (err) {
      log(`could not read account data: ${String(err).slice(0, 120)}`, 'err');
    }
  })();
})();
