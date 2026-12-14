// ==UserScript==
// @name         Kamihime Quest Loop
// @namespace    local.kamihime.tools
// @version      1.2.2
// @description  Re-runs the same quest until Stop is pressed, walking the real screens (result -> Retry -> supporter -> Go to Quest -> battle). Userscript port of elem.py.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';

  if (window.__khQuestLoopInstalled) return;
  window.__khQuestLoopInstalled = true;

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // One screen action per tick, like elem.py's main loop: look at what is up,
    // press the one thing that moves it along, wait, look again.
    tickMs: 700,
    // Tick while a timed wait (outcome, retryDelayMs) runs out; no presses.
    pollMs: 100,
    // Pause after any press. A widget pressed while its popup is still animating
    // in swallows the touch (same reason as the hoster's stepDelayMs).
    stepDelayMs: 900,
    // Same widget pressed more than this many times without the screen moving on
    // is left alone -- result screens hand back the same node every tick until
    // they finish animating.
    maxPressesPerWidget: 3,
    // Which support-eidolon row to take. 0 is the top row (your own support),
    // which also means no friend-request popup after the battle. elem.py took
    // index 1, the first friend.
    supporterIndex: 0,
    // 0 = run until Stop. Otherwise stop once this many starts have gone through.
    // Set from the panel's "Runs" input (remembered in localStorage) at Start.
    maxRuns: 0,
    // Stop after this many defeats in a row, so a team that cannot clear the
    // quest does not burn AP on it all night. 0 = never.
    maxDefeatStreak: 3,
    // AP refill through the in-game "Not enough AP!" popup: Half Elixir only
    // (item_id 7). Elixir is deliberately not allowed, as in the hoster.
    refillAp: true,
    refillItemIds: [7],
    // Per Start press. Running out stops the loop rather than idling on the popup.
    maxRefills: 1000,
    // After a battle ends, how long the scene-level advance buttons (btn_next,
    // btn_ok, ...) may be pressed outside popups. Outside that window only
    // popups are touched, so an idle menu screen is never pressed blind.
    rewardWindowMs: 60000,
    // Battle scene still up this long after the ability script reported an
    // outcome: press next/OK ourselves.
    exitGraceMs: 20000,
    // How long the result screen waits for the ability script to report the
    // battle's outcome before Retry is pressed anyway. It lands a couple of
    // seconds after the result screen (recorded: Retry 1:11:21, win 1:11:23),
    // and the defeat streak has to see it before another run starts.
    outcomeWaitMs: 10000,
    // Result screen up, with nothing pressed, this long before Retry; then at
    // most one Retry per retryRepressMs. Pressed on sight, and again every 1.6s
    // while a navigation was slow, the loop hit an error every 20-30 runs.
    retryDelayMs: 1000,
    retryRepressMs: 4000,
    // On the result route with no Retry drawn this long: navigate where Retry
    // goes.
    resultFallbackMs: 5000,
    // More resultFallbackMs rounds than this on the result route, no Retry and
    // no run started: reload the game. Recorded: a 500 on /result left the
    // client on the main chapter screen under a stale q_003 fragment.
    maxRetryWaits: 10,
    // Nothing pressable for this long, off battle: go back to the quest's setup
    // screen with the params recorded from the last real navigation there.
    stallMs: 30000,
    // Resume after a page reload if the loop was running when the page went.
    resumeAfterReload: true,
    // Error popup or dead connection held this long: reload, then walk back into
    // the battle that was open.
    errorReloadMs: 30000,
    // More reloads than this inside reloadWindowMs stops the loop: on the Bypass
    // DL tab a dead session comes back with every reload.
    maxReloads: 3,
    reloadWindowMs: 15 * 60000,
    // After a reload, how long the re-entered battle has to show up before the
    // loop takes the setup screen instead.
    reenterWaitMs: 20000
  };

  // Holds the runs done so far while the loop is running, so a resume after a
  // reload keeps counting toward maxRuns instead of starting over.
  const RUN_KEY = 'khQuestLoop.running';
  const MAX_RUNS_KEY = 'khQuestLoop.maxRuns';
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* private mode */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (_) { /* private mode */ } }
  };

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, phase: 'idle',
    runs: 0, wins: 0, defeats: 0, defeatStreak: 0, refillsLeft: 0,
    stopReason: null
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const unwrap = (res) => res?.body ?? res;

  const apiReady = () => {
    try {
      return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
        && !!kh.createInstance('apiAQuests');
    } catch (_) { return false; }
  };
  const questPoints = async () => unwrap(await kh.createInstance('apiABattles')
    ._http.get({ url: '/a_players/me/quest_points' }))?.quest_points || {};

  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
  // The quest result screen (quest/q_003_1, btn_back_top + btn_retry) still
  // answers getBattleId() with the battle it reports on, and the hash stays
  // #!battle/:id (recorded live 2026-10-04 on a daily elemental quest). Taken at
  // face value it reads as "still in battle" and Retry is never pressed, so a
  // scene showing either of those buttons is not a battle.
  const onResultScreen = () => !!(findVisibleWidget('btn_retry') || findVisibleWidget('btn_back_top'));
  // Route first, as the hoster: in a window without focus the buttons were
  // still undrawn 10 min on (recorded).
  const onResultRoute = () => {
    try {
      return /^quest\/q_003/.test(String(kh.createInstance('router').getCurrentFragment?.() || ''));
    } catch (_) { return false; }
  };
  const currentBattleId = () => {
    const s = runningScene();
    const id = s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
    return id != null && (onResultRoute() || onResultScreen()) ? null : id;
  };
  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;
  // Same gate as the hoster: lastBattleId moves to a new battle the moment the
  // ability script engages, but `result` is only replaced when that fight
  // returns, so a busy status means `result` may belong to the previous battle.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding'];

  const battleOutcome = (battleId) => {
    const st = abilityState();
    if (!st || String(st.lastBattleId) !== String(battleId)) return null;
    if (st.status === 'error') return 'error';
    if (!st.status || ABILITY_BUSY.includes(st.status)) return null;
    if (st.status === 'stalled') return 'stalled';
    const res = st.result;
    if (!res) return null;
    if (res.won) return 'win';
    if (res.defeated) return 'defeat';
    if (res.aborted) return 'aborted';
    return st.status === 'complete' ? 'complete' : null;
  };

  // ------------------------------------------------------- start / routing --

  // The client makes the /start call, so this is the only way to see whether a
  // run actually started, and the only place a has_quest_in_progress refusal
  // shows up. apiAQuests is rebuilt on every navigation, which drops the hook,
  // so it is re-armed every tick (cheap: a flag on the instance).
  const lastStart = { seq: 0, seen: 0, questId: null, questType: null, body: null };

  function watchQuestStarts() {
    const http = kh.createInstance('apiAQuests')._http;
    if (http.__khLoopStartWatch) return;
    http.__khLoopStartWatch = true;
    const post = http.post.bind(http);
    http.post = function (req, mode) {
      const url = typeof req === 'string' ? req : req?.url;
      const match = typeof url === 'string' && url.match(/^\/a_quests\/(\d+)\/start$/);
      const out = post(req, mode);
      if (match) {
        const questId = Number(match[1]);
        // Recorded body: { type: 'daily', a_party_id, support_a_summon_id, ... }.
        const questType = typeof req === 'object' ? req?.json?.type ?? null : null;
        Promise.resolve(out).then((res) => {
          lastStart.questId = questId;
          lastStart.questType = questType;
          lastStart.body = unwrap(res);
          lastStart.seq += 1;
        }, () => {});
      }
      return out;
    };
  }

  // Params of the last real navigation to the setup screen (q_002), which is the
  // fallback way back into the quest when the result screen offers no Retry.
  // Hooked on the router's PROTOTYPE: the instance may be rebuilt per
  // navigation like the api singletons, the class is not.
  let setupParams = null;

  function watchRouter() {
    const router = kh.createInstance('router');
    const proto = router && Object.getPrototypeOf(router);
    if (!proto || typeof proto.navigate !== 'function' || proto.__khLoopRouteWatch) return;
    proto.__khLoopRouteWatch = true;
    const navigate = proto.navigate;
    proto.navigate = function (route, params, ...rest) {
      try {
        // Only while running, and only this run's quest: armed at page load, it
        // also saw story chapters and raids, and Start kept that quest.
        if (route === 'quest/q_002' && params?.q_002?.quest_id != null && state.running
            && (lastStart.questId == null || String(params.q_002.quest_id) === String(lastStart.questId))) {
          setupParams = Object.assign({}, params.q_002);
        }
      } catch (_) { /* never break the client's navigation */ }
      return navigate.call(this, route, params, ...rest);
    };
  }

  // The setup screen's own params, for a loop started while already on it.
  // Recorded live: they sit on scene.routerParams, the same object Retry
  // navigates with plus a `bgm` block the scene adds itself, which is dropped
  // so the navigation matches what the client sends.
  const setupParamsFromScene = () => {
    const p = runningScene()?.routerParams;
    if (!p || p.quest_id == null) return null;
    const out = Object.assign({}, p);
    delete out.bgm;
    return out;
  };

  const navigateToSetup = (params) =>
    kh.createInstance('router').navigate('quest/q_002', { q_002: params });

  // ------------------------------------------------------- cocos widgets --

  // Every popup is built into the scene up front and hidden; only a widget whose
  // whole ancestor chain is visible is really on screen.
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

  const enabled = (node) => (node?.isEnabled ? node.isEnabled() !== false : true);

  // Presses are counted per NODE: a screen that has moved on builds new nodes,
  // so the cap resets by itself, while a screen that is stuck stops being
  // hammered after maxPressesPerWidget.
  const pressCounts = new WeakMap();
  const underCap = (node) => (pressCounts.get(node) || 0) < CONFIG.maxPressesPerWidget;

  const pressWidget = (target, root) => {
    const w = typeof target === 'string' ? findVisibleWidget(target, root) : target;
    if (!w || !underCap(w)) return false;
    let ok = false;
    try { w.extractCurrentTouchEvent().emulateTouchEnded(); ok = true; } catch (_) { /* fall through */ }
    if (!ok) {
      try {
        if (typeof w._touchEventCallback === 'function') {
          w._touchEventCallback(w, ccui.Widget.TOUCH_ENDED);
          ok = true;
        }
      } catch (_) { /* fall through */ }
    }
    if (!ok) {
      try {
        if (typeof w._touchEventSelector === 'function') {
          w._touchEventSelector.call(w._touchEventListener, w, ccui.Widget.TOUCH_ENDED);
          ok = true;
        }
      } catch (_) { /* fall through */ }
    }
    if (ok) pressCounts.set(w, (pressCounts.get(w) || 0) + 1);
    return ok;
  };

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
        out.push({ name, node, enabled: enabled(node) });
      }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(root);
    return out;
  };

  const nodeTexts = (root) => {
    const out = [];
    const walk = (node) => {
      if (!node || !visibleChain(node)) return;
      if (typeof node.getString === 'function') {
        const s = String(node.getString() || '').trim();
        if (s) out.push(s);
      }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(root);
    return out;
  };

  // Log each distinct popup once -- how an unknown one gets named.
  const seenPopups = new Set();
  const notePopups = () => {
    for (const popup of visiblePopupNodes()) {
      const buttons = popupButtons(popup).map((b) => b.name).join(', ');
      const key = `${popup._name || '(unnamed)'}|${buttons}`;
      if (seenPopups.has(key)) continue;
      seenPopups.add(key);
      log(`  popup: ${popup._name || '(unnamed)'} [${buttons}] "${nodeTexts(popup).join(' ').slice(0, 80)}"`);
    }
  };

  // ---------------------------------------------------------- screen steps --

  // Start-side confirmations, copied from the hoster's table. elem.py's
  // challenge.png is the "Confirmation of quest start" popup: Cancel / Challenge.
  const CONFIRM_POPUPS = [
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
  ];
  // Allow list, then deny list -- popupLayer also carries the in-battle menu,
  // whose btn_withdrawal / btn_restart would retire the quest.
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip/i;

  const pressStartConfirm = () => {
    // The attribute-resistance caution: found by its element_belt, since its
    // node is called `default` like unrelated popups. Confirms on btn_ok.
    const belt = findVisibleWidget('element_belt');
    const caution = belt?.getParent?.();
    if (caution && pressWidget('btn_ok', caution)) return 'element-resistance-caution/btn_ok';

    for (const entry of CONFIRM_POPUPS) {
      const popup = findVisibleWidget(entry.name);
      if (!popup) continue;
      for (const button of entry.buttons) {
        if (pressWidget(button, popup)) return `${entry.name}/${button}`;
      }
    }
    for (const popup of visiblePopupNodes()) {
      const buttons = popupButtons(popup)
        .filter((b) => b.enabled && GENERIC_CONFIRM_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name))
        .sort((x, y) => GENERIC_CONFIRM_ORDER.indexOf(x.name) - GENERIC_CONFIRM_ORDER.indexOf(y.name));
      for (const button of buttons) {
        if (pressWidget(button.node)) return `${popup._name || '?'}/${button.name}`;
      }
    }
    return null;
  };

  // The "Not enough AP!" popup, recorded live by the hoster: one quantity
  // pulldown per item and a single blue_btn that spends whatever is selected,
  // so the selection is read before pressing. Then "Item used" with a lone
  // blue_btn. This is elem.py's refill.png -> use.png -> OK.png.
  const popupBaseOf = (node) => {
    for (let n = node; n; n = n.getParent?.()) if (n._name === 'popup_base') return n;
    return null;
  };
  const worldPos = (node) => {
    try { return node.convertToWorldSpaceAR(cc.p(0, 0)); } catch (_) { return null; }
  };
  const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null);

  // Which pulldown belongs to which item is not given by the names, so each is
  // paired with the nearest item label. Distance is 2D: pairing on y alone
  // (the hoster's version) tied whenever the two items sit side by side and
  // credited every pulldown to Elixir -- recorded live, text "Elixir 0 1 Half
  // Elixir" read as Elixir x1, Half Elixir x0, and the refill was declined.
  // When the positions cannot tell the two apart, tree order decides: first
  // pulldown Elixir, second Half Elixir, as the text order shows.
  const apPopupAmounts = (popup) => {
    const elixir = findVisibleWidget('comp_recovery_label', popup);
    const half = findVisibleWidget('harf_recovery_label', popup);
    const ep = elixir && worldPos(elixir);
    const hp = half && worldPos(half);
    const panels = [];
    for (let i = 0; i < 4; i += 1) {
      const panel = findVisibleWidget(`group_panel_${i}`, popup);
      if (!panel) continue;
      const label = findVisibleWidget('amount_label', panel);
      const value = Number(String(label?.getString?.() ?? '').trim());
      if (!Number.isFinite(value)) continue;
      const at = worldPos(label || panel);
      const de = dist(at, ep);
      const dh = dist(at, hp);
      let item = null;
      if (de != null && dh != null && de !== dh) item = de < dh ? 'elixir' : 'half';
      else if (!half && elixir) item = 'elixir';
      else if (!elixir && half) item = 'half';
      panels.push({ value, item });
    }
    // Both on one item, or undecided: positions are no help, use tree order.
    const items = panels.map((p) => p.item);
    if (panels.length === 2 && (items.includes(null) || items[0] === items[1])) {
      panels[0].item = 'elixir';
      panels[1].item = 'half';
    }
    const amounts = { elixir: 0, half: 0 };
    for (const p of panels) amounts[p.item ?? 'elixir'] += p.value;
    return amounts;
  };

  const pressApPopup = () => {
    const marker = findVisibleWidget('harf_recovery_label') || findVisibleWidget('comp_recovery_label');
    const popup = marker && popupBaseOf(marker);
    if (popup) {
      const { elixir, half } = apPopupAmounts(popup);
      const picked = `Elixir x${elixir}, Half Elixir x${half}`;
      const why = !CONFIG.refillAp ? 'refill off'
        : elixir > 0 ? `Elixir pre-selected (${picked})`
          : half < 1 || !CONFIG.refillItemIds.includes(7) ? `no Half Elixir selected (${picked})`
            : half > state.refillsLeft ? `refill budget spent (${picked})` : null;
      if (why) {
        pressWidget('black_btn', popup);
        return { action: 'declined', detail: why };
      }
      if (!pressWidget('blue_btn', popup)) return null;
      state.refillsLeft -= half;
      return { action: 'refilled', detail: `${picked}, ${state.refillsLeft} refill(s) left` };
    }
    return null;
  };

  // Single-button acknowledgements: a popup_base whose btn_node holds a lone
  // blue_btn ("Item used", the MVP/result popups). Nothing else to choose, so
  // pressing is safe. elem.py's OK.png.
  const pressAckPopup = () => {
    for (const popup of visiblePopupNodes()) {
      const base = findVisibleWidget('popup_base', popup);
      const row = base && findVisibleWidget('btn_node', base);
      if (!row) continue;
      const buttons = (row.getChildren?.() || []).filter((n) => visibleChain(n));
      if (buttons.length !== 1 || buttons[0]._name !== 'blue_btn') continue;
      const title = String(findVisibleWidget('title_label', base)?.getString?.() ?? '').trim();
      if (pressWidget(buttons[0])) return `${title || 'popup'}/blue_btn`;
    }
    return null;
  };

  // Reward / result advance buttons. Allow list only, same as the ability
  // script: an earlier "press any btn_*" hit btn_attack, btn_stamp and btn_retry.
  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];

  const pressAdvance = (includeScene) => {
    const roots = visiblePopupNodes();
    if (includeScene) roots.push(runningScene());
    for (const root of roots) {
      const buttons = popupButtons(root)
        .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name))
        .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));
      for (const b of buttons) {
        if (pressWidget(b.node)) return `${root?._name || 'scene'}/${b.name}`;
      }
    }
    return null;
  };

  // The one place btn_retry is pressed on purpose. It is the quest result
  // screen's "Retry" (elem.py's retry.png), which re-runs the quest -- exactly
  // what this script is for, and exactly why every other script deny-lists it.
  // Only ever looked for off a battle scene, so the in-battle menu is never
  // involved.
  // Keyed on the node: a new result screen builds a new one.
  let retryWatch = null;   // { node, seenAt, pressedAt }
  // Next sleep is pollMs, not tickMs: set by waits that end on their own
  // clock (outcome, retryDelayMs), so the step lands when they do.
  let quickPoll = false;

  // Also called while the outcome is awaited: retryDelayMs counts from
  // Retry's first sight, not from the outcome (2.9 s per run, 2026-12-05).
  const noteRetry = () => {
    const w = findVisibleWidget('btn_retry');
    if (!w || !enabled(w)) return null;
    if (retryWatch?.node !== w) retryWatch = { node: w, seenAt: Date.now(), pressedAt: 0 };
    return w;
  };

  // 'wait' while the screen settles or a press is still navigating.
  const pressRetry = () => {
    const w = noteRetry();
    if (!w) return null;
    const now = Date.now();
    if (now - Math.max(retryWatch.seenAt, lastActionAt) < CONFIG.retryDelayMs) {
      quickPoll = true;
      return 'wait';
    }
    if (now - retryWatch.pressedAt < CONFIG.retryRepressMs) return 'wait';
    if (!pressWidget(w)) return null;
    retryWatch.pressedAt = now;
    return 'btn_retry';
  };

  // The way back: recorded, else the scene's or the saved one if it is this
  // run's quest.
  const recoverSetupParams = () => {
    if (setupParams?.quest_id != null) return setupParams;
    const questId = lastStart.questId ?? readJson(BATTLE_KEY)?.questId;
    return [setupParamsFromScene(), readJson(SETUP_KEY)].find((p) => p?.quest_id != null
      && (questId == null || String(p.quest_id) === String(questId))) || null;
  };

  // Result route, Retry not drawn: its reveal crawls without focus.
  // retryWaits: fallback rounds since the last Retry / setup screen / battle.
  let resultSince = 0;
  let retryWaits = 0;
  const retryByRoute = () => {
    if (!onResultRoute()) { resultSince = 0; return null; }
    const now = Date.now();
    if (!resultSince) resultSince = now;
    if (now - Math.max(resultSince, lastActionAt) < CONFIG.resultFallbackMs) return 'wait';
    resultSince = now;
    retryWaits += 1;
    const params = recoverSetupParams();
    if (retryWaits > CONFIG.maxRetryWaits) {
      // Kept for the resume: a reload loses lastStart.
      if (params) writeJson(SETUP_KEY, params);
      reloadGame(`waited for Retry ${retryWaits} times`);
      retryWaits = 0;
      return 'wait';
    }
    if (!params) {
      log(`  waiting for Retry (${retryWaits}/${CONFIG.maxRetryWaits}), no recorded quest to go back to`, 'err');
      return 'wait';
    }
    setupParams = params;
    navigateToSetup(params);
    return `no Retry drawn (${retryWaits}/${CONFIG.maxRetryWaits}): navigate to setup`;
  };

  // q_002 / q_009 both expose the supporter list through this delegate method.
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  // Setup screen, one step per tick (elem.py's eido_pick -> eido_choose[1] ->
  // go_to_quest). Touching a supporter row is the client's own sequence:
  //   delegate.supportSummonTabElementType = listController.getSeletedTabIndex()
  //   delegate._touchSupportSummonPanel(row, row.getUserData())
  // which opens party_change with the remembered party; its btn_blue is
  // "Go to Quest". Party and summon element are whatever the game restored.
  const setupTouched = new Set();

  const setupStep = () => {
    const scene = runningScene();
    const delegate = scene?._delegate;
    const party = findVisibleWidget('party_change');
    if (party) return pressWidget('btn_blue', party) ? 'party_change/btn_blue (Go to Quest)' : null;

    const key = scene?.__instanceId ?? scene;
    if (setupTouched.has(key)) return null;
    const { controller, panels } = supporterPanels();
    if (!panels.length) return null;
    const panel = panels[CONFIG.supporterIndex] || panels[0];
    delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
    delegate._touchSupportSummonPanel(panel, panel.getUserData());
    setupTouched.add(key);
    const name = panel.getUserData()?.summon_info?.name;
    return `supporter row ${panels.indexOf(panel)}${name ? ` (${name})` : ''}`;
  };

  // ------------------------------------------------------------------- loop --

  const counted = new Set();
  let battleSeen = null;       // { id, outcomeAt }
  // The last battle left, until its outcome is counted. The ability script only
  // flips to 'complete' once its own walk-out has returned, by which time the
  // battle scene is usually gone, so the outcome is mostly read from here.
  let lastBattleId = null;
  let lastBattleEndAt = 0;
  let lastActionAt = 0;
  let stallLogged = false;

  // A start the client just made: count the run, or report the refusal.
  function noteStart() {
    if (lastStart.seq === lastStart.seen) return;
    lastStart.seen = lastStart.seq;
    const refused = lastStart.body?.cannot_progress_info;
    if (refused) {
      // has_quest_in_progress: the client walks into the open quest's battle
      // instead, which the loop then fights out as usual.
      log(`  start refused: ${refused.data?.reason || refused.type}`, 'err');
      return;
    }
    state.runs += 1;
    if (state.running) store.set(RUN_KEY, String(state.runs));
    if (setupParams && String(setupParams.quest_id) !== String(lastStart.questId)) {
      setupParams = setupParamsFromScene();
    }
    rememberBattle(lastStart.body?.next_info?.id, null);
    log(`run ${state.runs}: quest ${lastStart.questId} -> battle ${lastStart.body?.next_info?.id ?? '?'}`, 'ok');
    renderStats();
  }

  // Count a battle's outcome once, if the ability script has one for it.
  function recordOutcome(battleId) {
    const outcome = battleOutcome(battleId);
    if (!outcome || counted.has(String(battleId))) return outcome;
    counted.add(String(battleId));
    if (String(readJson(BATTLE_KEY)?.battleId) === String(battleId)) store.del(BATTLE_KEY);
    if (outcome === 'win') { state.wins += 1; state.defeatStreak = 0; }
    else if (outcome === 'defeat') { state.defeats += 1; state.defeatStreak += 1; }
    log(`  battle ${battleId}: ${outcome}`, outcome === 'win' ? 'ok' : (outcome === 'defeat' ? 'err' : ''));
    renderStats();
    return outcome;
  }

  // In a battle scene the ability script does the fighting and walks the
  // finished battle out itself; this only records the outcome and, if the
  // scene outstays exitGraceMs, presses next/OK from here.
  function battleStep(battleId) {
    if (battleSeen?.id !== battleId) {
      battleSeen = { id: battleId, outcomeAt: null };
      lastBattleId = battleId;
      if (!counted.has(String(battleId))) rememberBattle(battleId, runningScene()?.getQuestType?.());
      setPhase(`battle ${battleId}${abilityInstalled() ? '' : ' (no ability script - fight it yourself)'}`, true);
    }
    const outcome = recordOutcome(battleId);
    if (!outcome) {
      const st = abilityState();
      if (String(st?.lastBattleId) === String(battleId) && st.status === 'holding') {
        setPhase(`battle ${battleId}: party down, holding for the raid to end`, true);
      }
      return null;
    }
    if (!battleSeen.outcomeAt) {
      battleSeen.outcomeAt = Date.now();
      lastBattleEndAt = Date.now();
      setPhase(`battle ${battleId}: ${outcome}, leaving`, true);
    }
    if (Date.now() - battleSeen.outcomeAt < CONFIG.exitGraceMs) return null;
    // Live raid defeat: the battle is still running server-side, pressing in it
    // would act in the fight. Leave it to the ability script.
    const post = abilityState()?.result?.post;
    if (post?.live) return null;
    return pressAdvance(true);
  }

  // Why the loop must stop before starting another run, or null.
  function shouldStop() {
    if (CONFIG.maxRuns > 0 && state.runs >= CONFIG.maxRuns) return `reached maxRuns (${CONFIG.maxRuns})`;
    if (CONFIG.maxDefeatStreak > 0 && state.defeatStreak >= CONFIG.maxDefeatStreak) {
      return `${state.defeatStreak} defeats in a row`;
    }
    return null;
  }

  // One look at the screen, at most one press. Returns what was done or null.
  async function tick() {
    quickPoll = false;
    try { watchQuestStarts(); } catch (_) { /* not ready on this screen */ }
    try { watchRouter(); } catch (_) { /* not ready on this screen */ }
    noteStart();

    const battleId = currentBattleId();
    if (battleId != null) { retryWaits = 0; return battleStep(battleId); }
    if (battleSeen) {
      // Just left a battle: the reward screens are next, so open the window in
      // which scene-level advance buttons may be pressed.
      battleSeen = null;
      lastBattleEndAt = Date.now();
      setPhase('result screens', true);
    }
    if (lastBattleId != null && recordOutcome(lastBattleId)) lastBattleId = null;

    notePopups();

    const ap = pressApPopup();
    if (ap) {
      log(`  ${ap.action}: ${ap.detail}`, ap.action === 'declined' ? 'err' : '');
      if (ap.action === 'declined') halt(`out of AP (${ap.detail})`);
      // Already logged with its detail; true counts as an action without a
      // second, bare log line.
      return true;
    }
    const ack = pressAckPopup();
    if (ack) return ack;

    // Everything below starts (or leads straight into) another run, so the last
    // battle's outcome has to be counted first.
    if (lastBattleId != null && abilityInstalled()
        && Date.now() - lastBattleEndAt < CONFIG.outcomeWaitMs) {
      noteRetry();
      quickPoll = true;
      setPhase(`waiting for battle ${lastBattleId}'s outcome`, true);
      return null;
    }
    const why = shouldStop();
    if (why) { halt(why); return null; }

    const confirmed = pressStartConfirm();
    if (confirmed) return confirmed;

    if (onSetupScreen()) {
      retryWaits = 0;
      setupParams = setupParamsFromScene() || setupParams;
      setPhase('setup: supporter / party', true);
      return setupStep();
    }

    const retry = pressRetry();
    // Popups only meanwhile: the result screen's own buttons are left alone.
    if (retry === 'wait') { setPhase('result: waiting to retry', true); return pressAdvance(false); }
    if (retry) { retryWaits = 0; setPhase('result: retry', true); return retry; }
    const routed = retryByRoute();
    if (routed === 'wait') { setPhase('result: waiting for Retry', true); return pressAdvance(false); }
    if (routed) { setPhase('result: retry', true); return routed; }

    return pressAdvance(Date.now() - lastBattleEndAt < CONFIG.rewardWindowMs);
  }

  // Nothing pressable for stallMs, off battle. Take the quest's setup screen
  // directly if its params were recorded; otherwise say what is on screen once.
  function onStall() {
    const params = recoverSetupParams();
    if (params) {
      setupParams = params;
      log(`  nothing to press for ${Math.round(CONFIG.stallMs / 1000)}s - back to the quest's setup screen`);
      try { navigateToSetup(params); } catch (err) {
        log(`  setup navigation failed: ${String(err).slice(0, 120)}`, 'err');
      }
      return;
    }
    if (stallLogged) return;
    stallLogged = true;
    const roots = visiblePopupNodes().concat([runningScene()]);
    const names = roots.flatMap((r) => popupButtons(r).map((b) => b.name));
    log(`  stuck: no Retry and no recorded quest. Buttons: ${names.join(', ') || 'none'}`, 'err');
    log('  open the quest once by hand (its supporter screen), or run khQuestLoop.inspect()', 'err');
  }

  async function loop() {
    lastActionAt = Date.now();
    while (!state.abort) {
      let did = null;
      try { did = await tick(); } catch (err) {
        log(`  tick failed: ${String(err).slice(0, 160)}`, 'err');
      }
      if (state.abort) break;
      if (did) {
        if (typeof did === 'string') log(`  ${did}`);
        lastActionAt = Date.now();
        stallLogged = false;
        await sleep(CONFIG.stepDelayMs);
      } else if (currentBattleId() != null) {
        lastActionAt = Date.now();
      } else if (Date.now() - lastActionAt > CONFIG.stallMs) {
        onStall();
        lastActionAt = Date.now();
      }
      await sleep(quickPoll && !did ? CONFIG.pollMs : CONFIG.tickMs);
    }
  }

  // ------------------------------------------------------- error recovery --

  // Kept across a reload: the open battle, the setup params, recent reloads.
  const BATTLE_KEY = 'khQuestLoop.battle';
  const SETUP_KEY = 'khQuestLoop.setup';
  const RELOADS_KEY = 'khQuestLoop.reloads';
  const readJson = (k) => { try { return JSON.parse(store.get(k) || 'null'); } catch (_) { return null; } };
  const writeJson = (k, v) => store.set(k, JSON.stringify(v));

  // What the log's "run N: quest Q -> battle B" line says, kept for a reload.
  function rememberBattle(battleId, questType) {
    if (battleId == null || !state.running) return;
    const prev = readJson(BATTLE_KEY) || {};
    const same = String(prev.battleId) === String(battleId);
    const body = lastStart.body;
    const fromStart = String(body?.next_info?.id) === String(battleId);
    writeJson(BATTLE_KEY, {
      battleId,
      aQuestId: fromStart ? body.a_quest_id : (same ? prev.aQuestId : null),
      questId: fromStart ? lastStart.questId : (same ? prev.questId : null),
      questType: questType ?? (fromStart ? lastStart.questType : null) ?? (same ? prev.questType : null),
      optionId: fromStart ? body.option_id ?? null : (same ? prev.optionId : null),
      at: Date.now()
    });
    if (setupParams) writeJson(SETUP_KEY, setupParams);
  }

  // Same texts as the Leecher. 401/440: "Session error / Connection failed",
  // componentCache aborted_connection set, later requests unanswered. 408: "A
  // server error occured", OK retries.
  const ERROR_TEXT = /session error|connection failed|server error occur/i;
  const errorPopup = () =>
    visiblePopupNodes().find((p) => ERROR_TEXT.test(nodeTexts(p).join(' ')));
  const connectionAborted = () => {
    try { return !!kh.createInstance('componentCache').get('aborted_connection'); } catch (_) { return false; }
  };
  // Bypass DL (new_idea) opens app.html as its own tab, so this is the tab.
  const topLevel = () => { try { return window.top === window; } catch (_) { return false; } };

  let reloading = false;
  function reloadGame(why) {
    const now = Date.now();
    const recent = (readJson(RELOADS_KEY) || []).filter((t) => now - t < CONFIG.reloadWindowMs);
    if (recent.length >= CONFIG.maxReloads) {
      halt(`still failing after ${recent.length} reloads (${why})${topLevel()
        ? ' - session likely dead: reopen the game from Nutaku with Bypass DL' : ''}`);
      return;
    }
    writeJson(RELOADS_KEY, recent.concat(now));
    reloading = true;
    log(`reloading the ${topLevel() ? 'tab' : 'game'}: ${why}`, 'err');
    // Without the #! route: booted on a route, the screen gets none of the params
    // it was opened with and errors (recorded on the quest screens). Bypass DL
    // hands the stored session over again on the fresh load.
    const bare = location.pathname + location.search;
    if (topLevel()) { location.replace(bare); return; }
    // In the Nutaku frame the wrapper's own reload brings a fresh session; a
    // cross-origin frame can't reload the tab.
    try { kh.postMessage('reload'); } catch (_) { location.replace(bare); }
    setTimeout(() => location.replace(bare), 15000);
  }

  // Last successful API response (any script's or the client's), on window so
  // both loop copies share one hook. XHR and fetch both covered: which one the
  // client's HttpConnection uses isn't recorded.
  const API_URL = /\/v1\//;
  function watchNetwork() {
    if (window.__khNetWatch) return;
    window.__khNetWatch = true;
    window.__khNetOkAt = 0;
    const ok = (url, status) => {
      if (status >= 200 && status < 400 && API_URL.test(String(url || ''))) window.__khNetOkAt = Date.now();
    };
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
      try { this.addEventListener('loadend', () => ok(this.responseURL, this.status)); } catch (_) { /* never break a request */ }
      return send.apply(this, args);
    };
    if (typeof window.fetch === 'function') {
      const fetch = window.fetch;
      window.fetch = function (...args) {
        const out = fetch.apply(this, args);
        out.then((res) => ok(res.url, res.status), () => {});
        return out;
      };
    }
  }

  // The popup is modal for real taps only: the scripts press, navigate and fight
  // through the client's API, so play went on under it (recorded, loop and
  // hoster alike). A popup with API responses after it is a single failed
  // request, often a script's own poll: OK (a 408's OK retries it). Only an
  // error with no response for errorReloadMs reloads. Not loop actions: the loop
  // counts every battle tick as one, and may be pressing the popup itself.
  // Session error is left up: its OK posts "reload", which in the Nutaku frame
  // reloads the game mid-battle.
  let errorSince = 0;
  let stalePressedAt = 0;
  function watchErrors() {
    if (!state.running || reloading) { errorSince = 0; return; }
    const popup = errorPopup();
    const aborted = connectionAborted();
    if (!popup && !aborted) {
      if (errorSince) log('  error cleared, carrying on');
      errorSince = 0;
      return;
    }
    const text = popup ? nodeTexts(popup).join(' ') : '';
    const what = popup ? `"${text.slice(0, 90)}"` : 'connection aborted';
    const now = Date.now();
    if (!errorSince) {
      errorSince = now;
      log(`error: ${what} - reloading in ${Math.round(CONFIG.errorReloadMs / 1000)}s if nothing moves under it`, 'err');
      return;
    }
    const aliveAt = aborted ? 0 : window.__khNetOkAt || 0;
    if (now - Math.max(errorSince, aliveAt) >= CONFIG.errorReloadMs) { reloadGame(what); return; }
    if (aliveAt <= errorSince || /session error/i.test(text) || now - stalePressedAt < 5000) return;
    stalePressedAt = now;
    const okBtn = ['blue_btn', 'btn_ok', 'btn_blue'].map((n) => findVisibleWidget(n, popup)).find(Boolean);
    if (okBtn && pressWidget(okBtn)) log(`  game still running under ${what} - pressed its OK`);
  }

  // After a reload: back into the battle the loop was in, as the client does with
  // next_info after /start. If it doesn't come up, the setup screen's start is
  // refused with has_quest_in_progress and the client walks in itself.
  async function reenterBattle() {
    const saved = readJson(BATTLE_KEY);
    if (!saved?.battleId) return;
    if (Date.now() - saved.at > 2 * 3600000) { store.del(BATTLE_KEY); return; }
    const info = kh.createInstance('aQuestInfo');
    await info.get(true);
    const open = info.getInProgressQuest();
    if (!open) {
      log(`  battle ${saved.battleId}: quest closed during the reload`);
      store.del(BATTLE_KEY);
      return;
    }
    if (saved.aQuestId != null && String(open.a_quest_id) !== String(saved.aQuestId)) {
      log(`  open quest ${open.a_quest_id} isn't battle ${saved.battleId}'s, not re-entering`, 'err');
      store.del(BATTLE_KEY);
      return;
    }
    const params = {
      a_battle_id: saved.battleId,
      option_id: saved.optionId ?? null,
      a_quest_id: saved.aQuestId ?? open.a_quest_id,
      quest_id: saved.questId ?? open.quest_id,
      quest_type: saved.questType ?? open.type
    };
    log(`  re-entering battle ${saved.battleId}`);
    setPhase(`re-entering battle ${saved.battleId}`, true);
    kh.createInstance('router').navigate(
      'battle', params, Object.assign({ ignoreImplicitRoute: false }, params));
    const deadline = Date.now() + CONFIG.reenterWaitMs;
    while (Date.now() < deadline && !state.abort) {
      if (String(currentBattleId()) === String(saved.battleId)) return;
      await sleep(500);
    }
    if (state.abort) return;
    setupParams = recoverSetupParams();
    if (!setupParams) return;
    log(`  battle ${saved.battleId} didn't come up - via the setup screen`, 'err');
    navigateToSetup(setupParams);
  }

  function halt(reason) {
    if (state.abort) return;
    state.stopReason = reason;
    state.abort = true;
    store.del(RUN_KEY);
    store.del(BATTLE_KEY);
    store.del(SETUP_KEY);
    log(`stopping: ${reason}`, 'err');
  }

  // Each Start counts its own runs toward the Runs input; a resume after a
  // reload picks up the count stored under RUN_KEY.
  async function start(resume = false) {
    if (state.running) return;
    if (!apiReady()) { log('game not ready in this frame', 'err'); return; }
    if (window.khHost?.state?.running) { log('the raid hoster is running - stop it first', 'err'); return; }
    CONFIG.maxRuns = readMaxRuns();
    state.running = true;
    state.abort = false;
    state.stopReason = null;
    state.runs = resume ? (Number(store.get(RUN_KEY)) || 0) : 0;
    state.wins = 0;
    state.defeats = 0;
    state.defeatStreak = 0;
    state.refillsLeft = CONFIG.refillAp ? CONFIG.maxRefills : 0;
    store.set(RUN_KEY, String(state.runs));
    els.go.textContent = 'Stop';
    els.go.classList.add('stop');
    els.dot.classList.add('on');
    renderStats();
    setupParams = onSetupScreen() ? setupParamsFromScene() : null;
    if (resume && !setupParams) setupParams = readJson(SETUP_KEY);
    retryWaits = 0;
    const target = CONFIG.maxRuns > 0 ? `${CONFIG.maxRuns} run(s)` : 'until Stop';
    log(`loop started (${target})${abilityInstalled() ? '' : ' - no ability script, battles are yours to fight'}`);
    try {
      if (resume) {
        try { await reenterBattle(); } catch (err) {
          log(`  re-entering the battle failed: ${String(err).slice(0, 120)}`, 'err');
        }
      }
      await loop();
    } finally {
      state.running = false;
      els.go.textContent = 'Start loop';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      setPhase(state.stopReason ? `stopped: ${state.stopReason}` : 'idle');
      log(`stopped after ${state.runs} run(s): ${state.wins} won, ${state.defeats} lost`);
      refreshPoints();
    }
  }

  // The current step finishes first; a battle in progress is left to the
  // ability script, which fights it out whether or not this loop is running.
  function stop() {
    if (!state.running) return;
    halt('stopped by you');
  }

  // -------------------------------------------------------------------- UI --

  const css = `
    #kh-loop { position: fixed; top: 12px; left: 12px; z-index: 2147483647;
      width: 250px; font: 12px/1.45 ui-sans-serif, system-ui, sans-serif;
      color: #e8eaf0; background: #14161cf2; border: 1px solid #2c3140;
      border-radius: 10px; box-shadow: 0 8px 28px #0009; user-select: none; }
    #kh-loop * { box-sizing: border-box; }
    #kh-loop .hd { display: flex; align-items: center; gap: 8px; padding: 9px 11px;
      border-bottom: 1px solid #262b38; cursor: move; }
    #kh-loop .hd b { font-size: 12px; font-weight: 650; flex: 1; }
    #kh-loop .dot { width: 7px; height: 7px; border-radius: 50%; background: #4b5263; }
    #kh-loop .dot.on { background: #3ddc91; box-shadow: 0 0 7px #3ddc91aa; }
    #kh-loop .dot.busy { background: #f0b46a; box-shadow: 0 0 7px #f0b46aaa; }
    #kh-loop .min { cursor: pointer; opacity: .55; padding: 0 3px; }
    #kh-loop .min:hover { opacity: 1; }
    #kh-loop .bd { padding: 10px 11px 11px; }
    #kh-loop.collapsed .bd { display: none; }
    #kh-loop .pts { display: flex; gap: 10px; font-variant-numeric: tabular-nums;
      color: #9aa3b5; margin-bottom: 4px; }
    #kh-loop .pts b { color: #e8eaf0; font-weight: 600; }
    #kh-loop .cfg { display: flex; align-items: center; gap: 8px; color: #9aa3b5;
      margin-bottom: 6px; }
    #kh-loop .cfg input { width: 64px; padding: 3px 6px; font: inherit;
      font-variant-numeric: tabular-nums; color: #e8eaf0; background: #0f1116;
      border: 1px solid #2c3140; border-radius: 5px; }
    #kh-loop .cfg input:focus { outline: none; border-color: #3b6df5; }
    #kh-loop .cfg small { color: #646d80; font-size: 10.5px; }
    #kh-loop .phase { color: #79839a; font-size: 11px; margin-bottom: 8px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #kh-loop button { width: 100%; padding: 8px; border: 0; border-radius: 7px;
      font: inherit; font-weight: 650; cursor: pointer; background: #3b6df5; color: #fff; }
    #kh-loop button:hover { filter: brightness(1.1); }
    #kh-loop button.stop { background: #d3455b; }
    #kh-loop button.copy { margin-top: 6px; background: #2b3242; font-weight: 550; }
    #kh-loop .log { margin-top: 9px; max-height: 96px; overflow-y: auto; user-select: text;
      font: 11px/1.5 ui-monospace, monospace; color: #8b94a8;
      background: #0f1116; border: 1px solid #21262f; border-radius: 6px; padding: 6px 7px; }
    #kh-loop .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-loop .log .err { color: #e8879a; }
    #kh-loop .log .ok { color: #6fd39a; }
  `;

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'kh-loop';
    root.innerHTML = `
      <div class="hd">
        <span class="dot"></span><b>Quest Loop</b><span class="min" title="Collapse">-</span>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> &nbsp; Runs <b class="runs">0</b></div>
        <label class="cfg">Runs to do
          <input class="max" type="number" min="0" step="1" value="0">
          <small>0 = until Stop</small></label>
        <div class="phase">idle</div>
        <button class="go">Start loop</button>
        <button class="copy">Copy log</button>
        <div class="log"></div>
      </div>`;
    document.body.appendChild(root);

    Object.assign(els, {
      root,
      dot: root.querySelector('.dot'),
      ap: root.querySelector('.ap'),
      runs: root.querySelector('.runs'),
      max: root.querySelector('.max'),
      phase: root.querySelector('.phase'),
      go: root.querySelector('.go'),
      copy: root.querySelector('.copy'),
      log: root.querySelector('.log')
    });

    root.querySelector('.min').onclick = () => root.classList.toggle('collapsed');
    els.go.onclick = () => (state.running ? stop() : start());
    els.copy.onclick = copyLog;

    // Editable mid-run: shouldStop() reads CONFIG.maxRuns every tick.
    const savedMax = Number(store.get(MAX_RUNS_KEY));
    els.max.value = String(Number.isInteger(savedMax) && savedMax > 0 ? savedMax : 0);
    els.max.addEventListener('change', () => {
      const n = readMaxRuns();
      els.max.value = String(n);
      store.set(MAX_RUNS_KEY, String(n));
      if (state.running) {
        CONFIG.maxRuns = n;
        renderStats();
      }
    });
    // The game canvas listens for keys on the page; keep typing in the box.
    els.max.addEventListener('keydown', (e) => e.stopPropagation());

    // Touching the bottom edge pins the panel there, so expanding it opens
    // upwards instead of running off the frame.
    let pinned = false;
    const place = (left, top) => {
      const x = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - root.offsetWidth));
      pinned = top >= window.innerHeight - root.offsetHeight;
      Object.assign(root.style, pinned
        ? { left: `${x}px`, top: 'auto', bottom: '0px' }
        : { left: `${x}px`, top: `${Math.max(0, top)}px`, bottom: 'auto' });
    };
    const refit = () => {
      const box = root.getBoundingClientRect();
      place(box.left, pinned ? Infinity : box.top);
    };
    window.addEventListener('resize', refit);
    new ResizeObserver(refit).observe(root);

    const hd = root.querySelector('.hd');
    let dx = 0, dy = 0, dragging = false;
    hd.addEventListener('mousedown', (e) => {
      const box = root.getBoundingClientRect();
      dragging = true; dx = e.clientX - box.left; dy = e.clientY - box.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (dragging) place(e.clientX - dx, e.clientY - dy);
    });
    window.addEventListener('mouseup', () => { dragging = false; });
  }

  function setPhase(text, busy = false) {
    state.phase = text;
    els.phase.textContent = text;
    els.dot.classList.toggle('busy', busy);
  }

  // Whole number >= 0 from the Runs input; anything else reads as 0 (until Stop).
  function readMaxRuns() {
    const n = Math.floor(Number(els.max?.value));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function renderStats() {
    els.runs.textContent = CONFIG.maxRuns > 0 ? `${state.runs}/${CONFIG.maxRuns}` : String(state.runs);
  }

  async function refreshPoints() {
    try {
      const pts = await questPoints();
      els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    } catch (_) { /* cosmetic */ }
  }

  function log(msg, cls = '') {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
    els.log.appendChild(line);
    els.log.scrollTop = els.log.scrollHeight;
    while (els.log.children.length > 200) els.log.removeChild(els.log.firstChild);
  }

  // Same fallbacks as the hoster: the nested cross-origin frame often refuses
  // navigator.clipboard, execCommand still works from a click.
  async function copyLog() {
    const text = [...els.log.children].map((line) => line.textContent).join('\n');
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (_) { /* fall back */ }
    if (!ok) {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
      document.body.appendChild(area);
      area.select();
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      area.remove();
    }
    els.copy.textContent = ok ? `Copied ${els.log.children.length} lines` : 'Copy failed';
    setTimeout(() => { els.copy.textContent = 'Copy log'; }, 2000);
  }

  // Debug aid: what the current screen exposes, hidden templates marked.
  const inspect = () => {
    const scene = runningScene();
    const names = [];
    const walk = (node, depth) => {
      if (!node || depth > 6) return;
      if (node._name) names.push(`${'  '.repeat(depth)}${node._name}${visibleChain(node) ? '' : '  (hidden)'}`);
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(scene, 0);
    return {
      battleId: currentBattleId(),
      onSetupScreen: onSetupScreen(),
      setupParams,
      popups: visiblePopupNodes().map((p) => ({
        name: p._name ?? null,
        buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`)
      })),
      widgets: names
    };
  };

  // --------------------------------------------------------------- startup --

  (async function init() {
    for (let i = 0; i < 120; i += 1) {
      if (typeof kh !== 'undefined' && typeof kh.createInstance === 'function'
          && typeof cc !== 'undefined' && document.body) break;
      await sleep(1000);
    }
    if (!document.body) return;
    buildUI();
    setPhase('waiting for the game to load');
    while (!apiReady()) await sleep(2000);
    setPhase('idle');
    try { watchQuestStarts(); } catch (_) { /* re-armed every tick */ }
    try { watchRouter(); } catch (_) { /* re-armed every tick */ }
    watchNetwork();
    setInterval(watchErrors, 1000);
    window.khQuestLoop = {
      start, stop, CONFIG, state, inspect, tick,
      get setupParams() { return setupParams; },
      set setupParams(p) { setupParams = p; }
    };
    log(`ready${abilityInstalled() ? ' (ability script detected)' : ''}`);
    refreshPoints();
    if (CONFIG.resumeAfterReload && store.get(RUN_KEY)) {
      log('resuming the loop that was running before the reload');
      start(true);
    }
  })();
})();
