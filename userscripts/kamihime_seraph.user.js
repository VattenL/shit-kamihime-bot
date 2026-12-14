// ==UserScript==
// @name         Kamihime Seraph Event
// @namespace    local.kamihime.tools
// @version      1.2.0
// @description  Union raid event loop: fights one of the six seraph slots on unionraid/uniraid_002 over and over (list row -> q_009 -> battle -> back), Energy Seed refills, reload on errors. Userscript port of bots/screen/tower_event.py.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/top/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/top/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';

  if (window.__khSeraphInstalled) return;
  window.__khSeraphInstalled = true;

  const RUN_KEY = 'khSeraph.running';

  // A reload in the Nutaku frame lands on top/app.html. When a run is to
  // resume, press Start Game there (same as the Leecher) and nothing else.
  if (location.pathname.includes('/components-pc/top/')) {
    let resume = null;
    try { resume = localStorage.getItem(RUN_KEY); } catch (_) { resume = null; }
    if (!resume) return;
    const gameStart = () => {
      let hit = null;
      const walk = (n) => {
        if (!n || hit) return;
        if (n._name === 'top_btn_gamestart_mouse_over') { hit = n; return; }
        (n.getChildren?.() || []).forEach(walk);
      };
      walk(typeof cc !== 'undefined' ? cc.director?.getRunningScene?.() : null);
      return hit && hit.isVisible?.() !== false && hit.isTouchEnabled?.() !== false ? hit : null;
    };
    const press = (w) => {
      try { w.extractCurrentTouchEvent().emulateTouchEnded(); return true; } catch (_) { /* fall through */ }
      try {
        if (typeof w._touchEventSelector === 'function') {
          w._touchEventSelector.call(w._touchEventListener, w, ccui.Widget.TOUCH_ENDED);
          return true;
        }
      } catch (_) { /* fall through */ }
      return false;
    };
    const since = Date.now();
    let pressedAt = 0;
    const timer = setInterval(() => {
      if (Date.now() - since > 3 * 60 * 1000) { clearInterval(timer); return; }
      const w = gameStart();
      if (!w || Date.now() - pressedAt < 10000 || !press(w)) return;
      pressedAt = Date.now();
      console.info('[seraph] resuming: pressed Start Game');
    }, 2000);
    return;
  }

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // null = the running union raid event, from /a_banners/event_on_period
    // (event_type union_raid_event). 3143 on 2026-11-24.
    eventId: null,
    // 0-based row of the six on uniraid_002 (server order, lowest level first).
    // Set from the panel; 5 = the highest. Clearing it puts the next level at
    // the end, so 5 keeps climbing.
    slot: 5,
    // 0 = own support (first row), as the quest loop.
    supporterIndex: 0,
    // Party by the seraph's level: partyLow up to partySplitLevel, partyHigh
    // above. Labels as in the party popup, group A-G + slot 1-12 ('A9'). ''
    // = whatever the popup opens on (the last party used). Set from the panel.
    partySplitLevel: 100,
    partyLow: '',
    partyHigh: '',
    // 0 = until Stop. Set from the panel's Runs input.
    maxRuns: 0,
    maxDefeatStreak: 3,
    // Battles in a row that never finished (not engaged, timeout, ...).
    maxStuckInARow: 2,
    // Energy Seed (item 9, +1 BP) only, as the Leecher; Energy Leaf (8, +10)
    // is scarce and left alone.
    refillBp: true,
    refillItemIds: [9],
    maxRefills: 1000,
    // Out of BP and seeds: look again this often (1 BP per ~20 min).
    bpWaitMs: 60000,
    // _touchRaidPanel refuses past this many joined battles (hard-coded 3 in
    // the client); lost seraph battles stay joined until their 2 h run out.
    maxJoined: 3,
    stepDelayMs: 900,
    walkStepDelayMs: 1200,
    settleMs: 2000,
    repressMs: 10000,
    maxPressesPerButton: 3,
    maxCanvasTaps: 2,
    pollMs: 1500,
    listWaitMs: 20000,
    setupWaitMs: 20000,
    confirmWaitMs: 15000,
    battleAppearMs: 45000,
    battleTimeoutMs: 20 * 60 * 1000,
    engageWaitMs: 45000,
    abortedGraceMs: 8000,
    leftGraceMs: 4000,
    fightNoteMs: 15000,
    // The ability script walks out of a finished battle itself; pressing
    // alongside it doubled the navigations.
    exitGraceMs: 20000,
    leaveBattleMs: 90000,
    resultScreenWaitMs: 20000,
    apiTimeoutMs: 30000,
    // Failed ticks in a row before a reload.
    errorsBeforeReload: 5,
    // Error popup / dead connection with no API response under it this long:
    // reload, then resume (quest loop's watchdog).
    errorReloadMs: 30000,
    maxReloads: 3,
    reloadWindowMs: 15 * 60000,
    resumeAfterReload: true
  };

  const SLOT_KEY = 'khSeraph.slot';
  const PARTY_KEY = 'khSeraph.parties';
  const MAX_RUNS_KEY = 'khSeraph.maxRuns';
  const BATTLE_KEY = 'khSeraph.battle';
  const RELOADS_KEY = 'khSeraph.reloads';
  const COUNTS_KEY = 'khSeraph.counts';
  const POS_KEY = 'khSeraph.panelPos';
  const FAST_KEY = 'khSeraph.fast';

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };
  const readJson = (k) => { try { return JSON.parse(store.get(k) || 'null'); } catch (_) { return null; } };
  const writeJson = (k, v) => store.set(k, JSON.stringify(v));

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, phase: 'idle', stopReason: null,
    runs: 0, wins: 0, defeats: 0, defeatStreak: 0, stuck: 0, errors: 0,
    refillsLeft: 0, inBattle: false, battleId: null,
    fast: store.get(FAST_KEY) === '1'
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (pred, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (state.abort) return pred();
      if (pred()) return true;
      await sleep(250);
    }
    return pred();
  };
  const unwrap = (res) => res?.body ?? res;
  const timed = (promise, what) => Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(
      new Error(`${what}: no answer in ${CONFIG.apiTimeoutMs / 1000}s`)), CONFIG.apiTimeoutMs))
  ]);

  const api = () => kh.createInstance('apiABattles');
  const apiReady = () => {
    try {
      return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
        && !!kh.createInstance('apiAItems');
    } catch (_) { return false; }
  };
  const httpGet = async (url, json) =>
    unwrap(await timed(api()._http.get(json ? { url, json } : { url }), url));

  const questPoints = async () =>
    (await httpGet('/a_players/me/quest_points'))?.quest_points || {};

  // The client's own list call (uniraid_002 fills its rows from it):
  // { data: [6 rows], max_record_count, unverified_battle_exist, ... }.
  const seraphList = async (eventId) =>
    unwrap(await timed(api().getUnionRaidRequestList(eventId), 'seraph list'));

  async function detectEventId() {
    const scene = runningScene();
    const fromScene = scene?.temporaryRouterParams?.event_id ?? scene?.routerParams?.event_id;
    if (fromScene != null && onEventList()) return Number(fromScene);
    const banners = (await httpGet('/a_banners/event_on_period'))?.data || [];
    const hit = banners.find((b) => b.event_type === 'union_raid_event');
    return hit?.event_id ?? null;
  }

  const claimPendingResults = async () => {
    let pending = [];
    try { pending = unwrap(await timed(api().getUnverifiedList(), 'unverified list'))?.data || []; } catch (_) { return 0; }
    if (!pending.length) return 0;
    try {
      const inst = api();
      if (typeof inst.confirmAllBattleResults === 'function') {
        await timed(inst.confirmAllBattleResults(), 'claim results');
      } else await timed(inst._http.post({ url: '/a_battles/results' }), 'claim results');
    } catch (err) {
      log(`  claiming ${pending.length} result(s) failed: ${String(err).slice(0, 100)}`, 'err');
      return 0;
    }
    log(`  claimed ${pending.length} pending result(s)`, 'ok');
    return pending.length;
  };

  // ---------------------------------------------------------------- party --

  // /a_parties/list: a_party_ids is the popup's grid, 12 per group in tab
  // order (null = empty slot), selected_order_number the index it opens on.
  // Recorded 2026-11-24: opened on index 12 and loaded group B first; A9
  // (index 8) went out as a_party_id 112680520.
  const parseParty = (label) => {
    const m = String(label || '').trim().toUpperCase().match(/^([A-G])(\d{1,2})$/);
    const slot = m ? Number(m[2]) : 0;
    return m && slot >= 1 && slot <= 12 ? { label: `${m[1]}${slot}`, index: (m[1].charCodeAt(0) - 65) * 12 + slot - 1 } : null;
  };
  const partyLabelFor = (level) =>
    (level != null && level > CONFIG.partySplitLevel ? CONFIG.partyHigh : CONFIG.partyLow) || '';

  // Party id for this level, or null for "whatever the popup opens on".
  // Go to Quest selects it itself (changeDeck).
  async function selectPartyFor(level) {
    const want = parseParty(partyLabelFor(level));
    if (!want) return null;
    const list = await httpGet('/a_parties/list');
    const id = list?.a_party_ids?.[want.index];
    if (id == null) throw new Error(`party ${want.label} is empty`);
    return { id, label: want.label };
  }

  // ------------------------------------------------------------- BP refill --

  const bpGainItems = async () =>
    unwrap(await timed(kh.createInstance('apiAItems').getBpGain(), 'BP items'))?.data || [];
  const useItem = async (aItemId, num) =>
    unwrap(await timed(kh.createInstance('apiAItems').useItem(aItemId, num), 'use item'));
  const clearBpCache = () => {
    try { kh.createInstance('myselfInfoRepository').clearQuestPointCache(); } catch (_) {}
  };

  // The Leecher's ensureBp: just enough seeds for this fight, through the API.
  async function ensureBp(cost) {
    let pts = await questPoints();
    if ((pts.bp ?? 0) >= cost || !CONFIG.refillBp || !CONFIG.refillItemIds.length) return pts.bp ?? 0;
    const owned = await bpGainItems();
    const items = CONFIG.refillItemIds.map((id) => owned.find((i) => i.item_id === id)).filter(Boolean);
    while ((pts.bp ?? 0) < cost && state.refillsLeft > 0) {
      const item = items.find((i) => i.num > 0);
      if (!item) { log('  no Energy Seeds left'); break; }
      // recovered_amount is BP after use, not the gain.
      const per = Number(String(item.description ?? '').match(/recovers (\d+) BP/i)?.[1]) || null;
      const num = per
        ? Math.min(Math.ceil((cost - (pts.bp ?? 0)) / per), item.num, state.refillsLeft) : 1;
      try {
        await useItem(item.a_item_id, num);
      } catch (err) {
        log(`  refill failed: ${String(err).slice(0, 100)}`, 'err');
        break;
      }
      item.num -= num;
      state.refillsLeft -= num;
      await sleep(CONFIG.stepDelayMs);
      const before = pts.bp ?? 0;
      pts = await questPoints();
      log(`  refill: ${item.name} x${num}, BP ${before} -> ${pts.bp ?? '?'}, ${item.num} left`);
      clearBpCache();
    }
    return pts.bp ?? 0;
  }

  // ----------------------------------------------------------- cocos scene --

  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
  const fragment = () => {
    try { return String(kh.createInstance('router').getCurrentFragment?.() || ''); } catch (_) { return ''; }
  };
  // q_003_1 still answers getBattleId() and keeps #!battle/:id: not a battle.
  const onResultScreen = () => /^quest\/q_003/.test(fragment())
    || !!(findVisibleWidget('btn_retry') || findVisibleWidget('btn_back_top'));
  const currentBattleId = () => {
    const s = runningScene();
    const id = s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
    return id != null && onResultScreen() ? null : id;
  };
  const sameBattle = (a, b) => a != null && b != null && String(a) === String(b);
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

  // q_006 has a _touchRaidPanel too; the route tells them apart.
  const onEventList = () => /^unionraid\/uniraid_002/.test(fragment())
    && typeof runningScene()?._delegate?._touchRaidPanel === 'function';
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  let lastActionAt = 0;
  const noteAction = () => { lastActionAt = Date.now(); };
  const settled = () => Date.now() - lastActionAt >= CONFIG.settleMs;
  const settle = () => waitFor(settled, CONFIG.settleMs + 1000);

  function watchRouter() {
    const router = kh.createInstance('router');
    const proto = router && Object.getPrototypeOf(router);
    if (!proto || typeof proto.navigate !== 'function' || proto.__khSeraphRouteWatch) return;
    proto.__khSeraphRouteWatch = true;
    const navigate = proto.navigate;
    proto.navigate = function (...args) {
      noteAction();
      return navigate.apply(this, args);
    };
  }

  // As the scene's own _navigateToUniRaid002.
  async function navigateToList() {
    if (onEventList()) return true;
    await settle();
    kh.createInstance('router').navigate('unionraid/uniraid_002', {}, { event_id: CONFIG.eventId });
    noteAction();
    return waitFor(onEventList, CONFIG.listWaitMs);
  }

  // --------------------------------------------------------- cocos widgets --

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

  const rawPress = (w) => {
    try { w.extractCurrentTouchEvent().emulateTouchEnded(); return true; } catch (_) { /* fall through */ }
    try {
      if (typeof w._touchEventCallback === 'function') {
        w._touchEventCallback(w, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) { /* fall through */ }
    try {
      if (typeof w._touchEventSelector === 'function') {
        w._touchEventSelector.call(w._touchEventListener, w, ccui.Widget.TOUCH_ENDED);
        return true;
      }
    } catch (_) { /* fall through */ }
    return false;
  };

  const pressedAt = new WeakMap();
  const recentlyPressed = (node) => Date.now() - (pressedAt.get(node) || 0) < CONFIG.repressMs;
  const pressWidget = (target, root) => {
    const w = typeof target === 'string' ? findVisibleWidget(target, root) : target;
    if (!w || !settled() || recentlyPressed(w)) return false;
    if (!rawPress(w)) return false;
    pressedAt.set(w, Date.now());
    noteAction();
    return true;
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
        out.push({ name, node, enabled: node.isEnabled ? node.isEnabled() !== false : true });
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

  const notePopups = (seen) => {
    for (const popup of visiblePopupNodes()) {
      const buttons = popupButtons(popup).map((b) => b.name).join(', ');
      const key = `${popup._name || '(unnamed)'}|${buttons}`;
      if (seen.has(key)) continue;
      seen.add(key);
      log(`  popup: ${popup._name || '(unnamed)'} [${buttons}] "${nodeTexts(popup).join(' ').slice(0, 80)}"`);
    }
  };

  // Start-side confirmations, the Leecher's table.
  const CONFIRM_POPUPS = [
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
  ];
  const CONFIRM_BUTTONS = ['btn_challenge', 'btn_red', 'btn_blue', 'btn_ok'];
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  // popupLayer also holds the battle menu (btn_withdrawal / btn_restart).
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip|retry/i;

  const pressStartConfirm = () => {
    // Attribute-resistance caution mounts as `default`; element_belt is unique to it.
    const belt = findVisibleWidget('element_belt');
    const caution = belt?.getParent?.();
    if (caution && pressWidget('btn_ok', caution)) return 'element-resistance-caution/btn_ok';
    for (const entry of CONFIRM_POPUPS) {
      const popup = findVisibleWidget(entry.name);
      if (!popup) continue;
      const order = entry.buttons.concat(CONFIRM_BUTTONS.filter((b) => !entry.buttons.includes(b)));
      for (const button of order) {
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

  // Lone blue_btn in a popup_base (MVP, "Item used", refusal cautions).
  function pressAckPopup() {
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
  }

  // The client's "Not enough BP" popup (seeds/leaves pulldowns, blue_btn uses
  // them). Never used from here: BP is topped up through the API first, so
  // this only shows when that failed. Closed with its black_btn.
  const bpPopup = () => {
    for (const popup of visiblePopupNodes()) {
      if (/not enough bp|energy (seed|leaf)/i.test(nodeTexts(popup).join(' '))) return popup;
    }
    return null;
  };
  const DISMISS_BUTTONS = ['black_btn', 'btn_close', 'btn_cancel', 'btn_black', 'btn_no'];
  const dismissPopup = (popup) => {
    for (const name of DISMISS_BUTTONS) {
      const w = findVisibleWidget(name, popup);
      if (w && pressWidget(w)) return name;
    }
    return null;
  };

  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];
  const advanceButtons = (root, accept) => popupButtons(root)
    .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name)
      && (!accept || accept(b.name)))
    .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));
  const screenButtonPending = () => visiblePopupNodes().concat([runningScene()])
    .some((root) => popupButtons(root).some((b) => recentlyPressed(b.node)));
  const pressAdvance = (accept) => {
    for (const root of visiblePopupNodes().concat([runningScene()])) {
      for (const button of advanceButtons(root, accept)) {
        if (pressWidget(button.node)) return `${root?._name || 'scene'}/${button.name}`;
      }
    }
    return null;
  };

  // Last resort for screens that advance on a tap anywhere. The PC client
  // registers mouse handlers only.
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

  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  // ------------------------------------------------------------ ability --

  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding',
    'paused', 'stopped'];
  const abilityBusy = (st) => !st.status || ABILITY_BUSY.includes(st.status);
  const abilityManual = (st, battleId) => {
    if (!st) return null;
    if (st.mode === 'off') return 'Off';
    if (!sameBattle(st.lastBattleId, battleId)) return null;
    if (st.status === 'paused') return 'paused on a script line';
    if (st.status === 'stopped') return 'stopped';
    return null;
  };
  const battleOutcome = (battleId) => {
    const st = abilityState();
    if (!st || !sameBattle(st.lastBattleId, battleId)) return null;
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

  // Fast, as the quest loop's: no wait between abilities while the run goes.
  // Set on the ability script's live CONFIG and put back on stop; the
  // descriptor is kept, so a Leecher getter survives. Off by default: 0 ms
  // fights got the account banned.
  let abilityDelaySaved = null;   // { cfg, desc }
  const setFastAbility = (on) => {
    const cfg = abilityState()?.config;
    if (on && cfg && !abilityDelaySaved) {
      abilityDelaySaved = { cfg, desc: Object.getOwnPropertyDescriptor(cfg, 'abilityDelayMs') };
      Object.defineProperty(cfg, 'abilityDelayMs', {
        configurable: true, enumerable: true, writable: true, value: 0
      });
      log('  ability delay: 0 (fast)');
    } else if (!on && abilityDelaySaved) {
      Object.defineProperty(abilityDelaySaved.cfg, 'abilityDelayMs', abilityDelaySaved.desc);
      abilityDelaySaved = null;
      log('  ability delay restored');
    }
  };

  // ------------------------------------------------------------ join --

  // The client's join request (POST /a_battles/:id, JSON body with
  // a_party_id); only its response shows a refusal. Read off the XHR: a hook
  // on one apiABattles instance's _http missed it.
  const lastJoin = { battleId: null, body: null, partyId: null };
  const JOIN_URL = /\/v1\/a_battles\/(\d+)(?:\?|$)/;
  function watchJoins() {
    if (XMLHttpRequest.prototype.__khSeraphJoinWatch) return;
    XMLHttpRequest.prototype.__khSeraphJoinWatch = true;
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__khSeraphReq = { method: String(method).toUpperCase(), url: String(url) };
      return open.call(this, method, url, ...rest);
    };
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body, ...rest) {
      try {
        const req = this.__khSeraphReq;
        const match = req?.method === 'POST' && req.url.match(JOIN_URL);
        if (match) {
          lastJoin.battleId = Number(match[1]);
          lastJoin.body = null;
          let json = null;
          try { json = typeof body === 'string' ? JSON.parse(body) : null; } catch (_) { json = null; }
          lastJoin.partyId = json?.a_party_id ?? null;
          this.addEventListener('loadend', () => {
            try { lastJoin.body = JSON.parse(this.responseText); } catch (_) { lastJoin.body = {}; }
          });
        }
      } catch (_) { /* never break a request */ }
      return send.call(this, body, ...rest);
    };
  }

  // Joined rows are lost fights still running out their 2 h (or the one a
  // reload left): touching one walks back into it. The picked slot, else the
  // nearest free one below it, else above.
  function pickSlot(entries) {
    const want = Math.min(CONFIG.slot, entries.length - 1);
    const order = [];
    for (let i = want; i >= 0; i -= 1) order.push(i);
    for (let i = want + 1; i < entries.length; i += 1) order.push(i);
    const index = order.find((i) => !entries[i].is_joined);
    return index == null ? null : { index, entry: entries[index] };
  }

  // q_009 for a seraph is q_009 for a raid join (_startRaid).
  async function joinFromSetupScreen(partyId) {
    const delegate = runningScene()?._delegate;
    if (typeof delegate?._touchSupportSummonPanel !== 'function') return 'not-on-setup';
    let panels = [];
    let controller = null;
    for (let i = 0; i < 20; i += 1) {
      ({ controller, panels } = supporterPanels());
      if (panels.length) break;
      await sleep(500);
    }
    if (!panels.length) return 'no-supporters';
    await sleep(CONFIG.stepDelayMs);
    const panel = panels[CONFIG.supporterIndex] || panels[0];
    await settle();
    try { delegate.supportSummonTabElementType = controller.getSeletedTabIndex(); } catch (_) { /* keep */ }
    // q_009's own touch is selectSupporter + showPartySelectPopup(), which
    // opens on the quest's previous_a_party_id (a_quests episode), not the
    // server's selected party. showPartySelectPopup takes a party id (q_002
    // passes one), so the wanted party goes in there.
    if (partyId != null && typeof delegate.showPartySelectPopup === 'function') {
      delegate._getSupporterSelectionController().selectSupporter(panel.getUserData());
      delegate.showPartySelectPopup(partyId);
    } else {
      delegate._touchSupportSummonPanel(panel, panel.getUserData());
    }
    noteAction();
    const info = panel.getUserData()?.summon_info;
    log(`  supporter row ${panels.indexOf(panel)}${info?.name ? ` (${info.name})` : ''}`);
    await sleep(CONFIG.walkStepDelayMs);

    watchJoins();
    lastJoin.battleId = null;
    lastJoin.body = null;
    lastJoin.partyId = null;
    let pressedGo = false;
    for (let i = 0; i < 20 && !state.abort; i += 1) {
      await sleep(500);
      const popup = findVisibleWidget('party_change');
      if (!popup) continue;
      // It animates in; a press during the animation is swallowed.
      await sleep(CONFIG.stepDelayMs);
      if (pressWidget('btn_blue', popup)) { pressedGo = true; break; }
    }
    if (state.abort) return 'aborted';
    if (!pressedGo) return 'no-party-popup';
    await sleep(CONFIG.walkStepDelayMs);

    const deadline = Date.now() + CONFIG.confirmWaitMs;
    const seen = new Set();
    while (Date.now() < deadline && !state.abort) {
      await sleep(250);
      if (syncBattleFlag()) break;
      notePopups(seen);
      if (lastJoin.battleId != null && !lastJoin.body) continue;
      if (lastJoin.body?.cannot_progress_info) {
        // already_finished's blue_btn goes back to uniraid_002.
        await settle();
        const ack = pressAckPopup() || pressStartConfirm();
        if (ack) log(`  ok: ${ack}`);
        break;
      }
      const confirmed = pressStartConfirm();
      if (confirmed) {
        log(`  confirmed via ${confirmed}`);
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
        continue;
      }
      if (lastJoin.body && !visiblePopupNodes().length) break;
    }
    if (state.abort) return 'aborted';
    const refusal = lastJoin.body?.cannot_progress_info;
    if (refusal) return `refused: ${refusal.type || JSON.stringify(refusal).slice(0, 80)}`;
    if (syncBattleFlag()) return 'joined';
    if (!lastJoin.body) return seen.size ? `stuck on popup: ${[...seen].join(', ')}` : 'no join response';
    return 'joined';
  }

  // ---------------------------------------------------------- battle --

  async function leaveResultScreen() {
    const used = new Map();
    const deadline = Date.now() + CONFIG.resultScreenWaitMs;
    while (!state.abort && Date.now() < deadline) {
      if (onEventList() || onSetupScreen()) return onEventList();
      const ack = pressAckPopup();
      if (ack) { log(`  ok: ${ack}`); await sleep(CONFIG.stepDelayMs); continue; }
      // "Return to raid quest": _navigateByQuestType sends seraph back to uniraid_002.
      if (!syncBattleFlag() && pressWidget('btn_back_top')) {
        log('  ok: btn_back_top');
        if (await waitFor(onEventList, CONFIG.listWaitMs)) return true;
        continue;
      }
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        const name = hit.split('/').pop();
        used.set(name, (used.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      }
      await sleep(CONFIG.stepDelayMs);
    }
    return onEventList();
  }

  // A battle still live server-side (lost) is only navigated away from:
  // pressing would act in it.
  async function leaveBattle(battleId, live) {
    setPhase(`leaving battle ${battleId}`, true);
    const graceBy = Date.now() + CONFIG.exitGraceMs;
    while (!live && !state.abort && Date.now() < graceBy && syncBattleFlag()) await sleep(500);
    if (!live && syncBattleFlag()) log(`  battle ${battleId} still up after ${CONFIG.exitGraceMs / 1000}s - pressing next/OK`);
    const deadline = Date.now() + CONFIG.leaveBattleMs;
    const used = new Map();
    let taps = 0;
    while (!live && Date.now() < deadline && !state.abort) {
      if (!syncBattleFlag()) break;
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        const name = hit.split('/').pop();
        used.set(name, (used.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      } else if (settled() && !screenButtonPending()) {
        if (taps >= CONFIG.maxCanvasTaps) break;
        taps += 1;
        clickCanvas();
      }
      await sleep(CONFIG.stepDelayMs);
    }
    if (!live && !state.abort) await leaveResultScreen();
    if (!state.abort && !onEventList()) await navigateToList();
  }

  // The ability script engages any battle scene it hasn't claimed; this
  // waits on its state object, as the hoster and Leecher do.
  async function fightBattle(battleId) {
    const startedAt = Date.now();
    let deadline = startedAt + CONFIG.battleTimeoutMs;
    writeJson(BATTLE_KEY, { battleId, at: Date.now() });
    if (!abilityInstalled()) {
      setPhase('no ability script in this frame', true);
      return 'unattended';
    }
    setPhase(`fighting battle ${battleId}`, true);
    setFastAbility(state.fast);
    let engageBy = Date.now() + CONFIG.engageWaitMs;
    let engaged = false;
    let lastNote = 0;
    let goneSince = null;
    let manualNoted = null;
    let abortedSince = null;
    while (Date.now() < deadline) {
      if (state.abort) return 'aborted';
      const st = abilityState();
      const manual = abilityManual(st, battleId);
      if (manual) {
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (manualNoted !== manual) log(`  ability script ${manual} on battle ${battleId} - waiting for you`);
      } else if (manualNoted) {
        log(`  ability script has battle ${battleId} again`);
      }
      manualNoted = manual;

      const mine = st && sameBattle(st.lastBattleId, battleId);
      if (!engaged && mine) { engaged = true; log(`  ability script engaged battle ${battleId}`); }
      if (!engaged && st?.status === 'holding' && !mine) engageBy = Math.max(engageBy, Date.now() + CONFIG.engageWaitMs);
      if (!engaged && !manual && Date.now() > engageBy) {
        log(`  ability script never engaged battle ${battleId} (status ${st?.status ?? 'none'})`, 'err');
        return 'not-engaged';
      }

      // Wiped: the seraph stays joined until its timer runs out. Leave it.
      if (mine && st.status === 'holding') {
        log(`  party down in battle ${battleId} - leaving it, back to the list`, 'err');
        await leaveBattle(battleId, true);
        return 'defeat';
      }

      let outcome = manual ? null : battleOutcome(battleId);
      if (outcome === 'aborted') {
        abortedSince = abortedSince ?? Date.now();
        if (Date.now() - abortedSince < CONFIG.abortedGraceMs) outcome = null;
      } else {
        abortedSince = null;
      }
      if (outcome) {
        const post = st?.result?.post;
        await leaveBattle(battleId, !!(post?.live ?? post?.reloaded === true));
        return outcome;
      }
      if (!syncBattleFlag() || !sameBattle(state.battleId, battleId)) {
        goneSince = goneSince ?? Date.now();
        if (Date.now() - goneSince >= CONFIG.leftGraceMs) {
          // Walked out before the outcome was read.
          return battleOutcome(battleId) || 'left';
        }
      } else {
        goneSince = null;
      }
      if (Date.now() - lastNote > CONFIG.fightNoteMs) {
        lastNote = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        setPhase(manual ? `battle ${battleId}: ability script ${manual} (${secs}s)`
          : `fighting battle ${battleId} (${secs}s)`, true);
      }
      await sleep(1000);
    }
    return 'timeout';
  }

  const STUCK = ['unattended', 'timeout', 'never-entered', 'not-engaged', 'stalled', 'error', 'left'];

  function afterBattle(battleId, outcome) {
    store.del(BATTLE_KEY);
    if (outcome === 'aborted' && state.abort) return;
    const stuck = STUCK.includes(outcome);
    log(`  battle ${battleId}: ${outcome}`, outcome === 'win' ? 'ok' : (stuck || outcome === 'defeat' ? 'err' : ''));
    if (outcome === 'win') { state.wins += 1; state.defeatStreak = 0; }
    if (outcome === 'defeat') { state.defeats += 1; state.defeatStreak += 1; }
    state.stuck = stuck ? state.stuck + 1 : 0;
    saveCounts();
    renderStats();
    if (outcome === 'unattended') halt('no ability script in this frame - nothing would fight');
    else if (state.stuck >= CONFIG.maxStuckInARow) halt(`${state.stuck} battles in a row never finished (last: ${outcome})`);
  }

  function shouldStop() {
    if (CONFIG.maxRuns > 0 && state.runs >= CONFIG.maxRuns) return `reached ${CONFIG.maxRuns} run(s)`;
    if (CONFIG.maxDefeatStreak > 0 && state.defeatStreak >= CONFIG.maxDefeatStreak) {
      return `${state.defeatStreak} defeats in a row`;
    }
    return null;
  }

  // ---------------------------------------------------------- driver --

  // One step; returns the wait before the next.
  async function tick() {
    try { watchRouter(); } catch (_) { /* next tick */ }
    if (syncBattleFlag()) {
      const id = state.battleId;
      log(`in battle ${id}`);
      afterBattle(id, await fightBattle(id));
      return CONFIG.stepDelayMs;
    }
    if (onResultScreen()) {
      setPhase('leaving the result screen', true);
      if (!await leaveResultScreen()) await navigateToList();
      return CONFIG.stepDelayMs;
    }
    const why = shouldStop();
    if (why) { halt(why); return 0; }

    if (!onEventList()) {
      setPhase('to the seraph list', true);
      if (!await navigateToList()) log('  uniraid_002 did not come up', 'err');
      return CONFIG.stepDelayMs;
    }
    const delegate = runningScene()._delegate;
    try { await timed(delegate._initializePromise, 'list screen'); } catch (_) { /* questPoint check below */ }

    const list = await seraphList(CONFIG.eventId);
    const entries = Array.isArray(list?.data) ? list.data : [];
    if (list?.unverified_battle_exist || delegate.unverifyExists) {
      if (await claimPendingResults()) {
        kh.createInstance('router').navigate('unionraid/uniraid_002', {}, { event_id: CONFIG.eventId });
        return CONFIG.walkStepDelayMs;
      }
    }

    // After a reload: back into the battle that was open.
    const saved = readJson(BATTLE_KEY);
    const reentry = saved && entries.find((e) => e.is_joined && sameBattle(e.a_battle_id, saved.battleId));
    if (saved && !reentry) store.del(BATTLE_KEY);

    const pick = reentry ? { index: entries.indexOf(reentry), entry: reentry } : pickSlot(entries);
    renderRows(entries, pick?.entry);
    if (!pick) {
      setPhase('every slot joined - waiting for one to free up');
      return CONFIG.bpWaitMs;
    }
    const target = pick.entry;
    if (!reentry && (delegate.joinCount ?? 0) >= CONFIG.maxJoined) {
      halt(`${delegate.joinCount} battles already joined (lost fights still running) - the client won't join more`);
      return 0;
    }

    if (!reentry) {
      const bp = await ensureBp(target.battle_bp ?? 0);
      els.bp.textContent = String(bp);
      if (target.battle_bp != null && bp < target.battle_bp) {
        setPhase(`BP ${bp} < ${target.battle_bp}, no seeds left - waiting`);
        return CONFIG.bpWaitMs;
      }
      // _touchRaidPanel checks its own cached questPoint, not the server.
      try { await timed(delegate.updateQuestPoints(), 'quest points'); } catch (_) { /* popup path handles it */ }
    }

    let party = null;
    if (!reentry) {
      try { party = await selectPartyFor(target.enemy_level); } catch (err) {
        halt(`party: ${String(err.message || err).slice(0, 100)}`);
        return 0;
      }
    }

    log(`${reentry ? 're-entering' : 'slot'} #${pick.index + 1}: Lv${target.enemy_level} ${target.enemy_name}`
      + ` (battle ${target.a_battle_id}, ${target.battle_bp} BP${party ? `, party ${party.label}` : ''})`);
    setPhase(`slot #${pick.index + 1}: Lv${target.enemy_level}`, true);
    await settle();
    // The row's own touch handler: join cap, unconfirmed results, BP, then q_009
    // (or straight into the battle for a joined row).
    delegate._touchRaidPanel(null, target);
    noteAction();

    const landed = await waitFor(() => onSetupScreen() || syncBattleFlag() || !!bpPopup()
      || visiblePopupNodes().length > 0, CONFIG.setupWaitMs);
    if (!landed) { log('  the row touch went nowhere', 'err'); return CONFIG.stepDelayMs; }
    if (bpPopup()) {
      const closed = dismissPopup(bpPopup());
      log(`  client says not enough BP - closed its popup${closed ? ` (${closed})` : ''}`, 'err');
      return CONFIG.bpWaitMs;
    }
    if (!onSetupScreen() && !syncBattleFlag()) {
      await sleep(CONFIG.walkStepDelayMs);
      if (!onSetupScreen() && !syncBattleFlag()) {
        notePopups(new Set());
        const ack = pressAckPopup();
        log(`  refused on the list${ack ? ` (${ack})` : ''}`, 'err');
        return CONFIG.bpWaitMs;
      }
    }

    if (onSetupScreen()) {
      const outcome = await joinFromSetupScreen(party?.id ?? null);
      const ok = outcome === 'joined';
      log(`  join: ${outcome}`, ok ? 'ok' : 'err');
      if (!ok) {
        if (!syncBattleFlag() && !onEventList()) await navigateToList();
        return outcome === 'aborted' ? 0 : CONFIG.stepDelayMs;
      }
      state.runs += 1;
      saveCounts();
      renderStats();
      // Already joined; the ability script fights it either way.
      if (party && lastJoin.partyId != null && String(lastJoin.partyId) !== String(party.id)) {
        halt(`joined with party ${lastJoin.partyId}, not ${party.label} (${party.id}) - check the party fields`);
      }
    }

    const want = lastJoin.battleId ?? target.a_battle_id;
    if (!await waitFor(() => syncBattleFlag(), CONFIG.battleAppearMs)) {
      afterBattle(want, 'never-entered');
      return CONFIG.stepDelayMs;
    }
    const id = state.battleId;
    afterBattle(id, await fightBattle(id));
    return CONFIG.stepDelayMs;
  }

  async function runLoop() {
    while (state.running && !state.abort) {
      let wait = CONFIG.pollMs;
      try {
        wait = (await tick()) ?? CONFIG.pollMs;
        state.errors = 0;
      } catch (err) {
        state.errors += 1;
        log(`${String(err).slice(0, 160)} (${state.errors})`, 'err');
        if (state.errors >= CONFIG.errorsBeforeReload) {
          reloadGame(`${state.errors} failures in a row`);
          return;
        }
        wait = CONFIG.listWaitMs;
      }
      if (!state.running || state.abort) break;
      await sleep(wait);
    }
  }

  // ------------------------------------------------------- error recovery --

  // 401/440: "Session error / Connection failed", aborted_connection set,
  // later requests unanswered. 408: "A server error occured", OK retries.
  const ERROR_TEXT = /session error|connection failed|server error occur/i;
  const errorPopup = () =>
    visiblePopupNodes().find((p) => ERROR_TEXT.test(nodeTexts(p).join(' ')));
  const connectionAborted = () => {
    try { return !!kh.createInstance('componentCache').get('aborted_connection'); } catch (_) { return false; }
  };
  // Bypass DL opens app.html as its own tab.
  const topLevel = () => { try { return window.top === window; } catch (_) { return false; } };

  let reloading = false;
  function reloadGame(why) {
    const now = Date.now();
    const recent = (readJson(RELOADS_KEY) || []).filter((t) => now - t < CONFIG.reloadWindowMs);
    if (recent.length >= CONFIG.maxReloads) {
      halt(`still failing after ${recent.length} reloads (${why})${topLevel()
        ? ' - session likely dead: reopen the game from Nutaku' : ''}`);
      return;
    }
    writeJson(RELOADS_KEY, recent.concat(now));
    reloading = true;
    state.abort = true;
    log(`reloading the ${topLevel() ? 'tab' : 'game'}: ${why}`, 'err');
    // Without the #! route: booted on a route, the screen gets none of its params.
    const bare = location.pathname + location.search;
    if (topLevel()) { location.replace(bare); return; }
    try { kh.postMessage('reload'); } catch (_) { location.replace(bare); }
    setTimeout(() => location.replace(bare), 15000);
  }

  // Last good API response (any script's or the client's), shared on window
  // with the quest loop's hook.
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

  // The quest loop's rule: play goes on under the popup (scripts act through
  // the API), so a popup with responses after it is one failed request: OK.
  // No response for errorReloadMs reloads. Session error is left up: its OK
  // posts "reload" mid-battle.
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
    if (okBtn && rawPress(okBtn)) log(`  game still running under ${what} - pressed its OK`);
  }

  // ---------------------------------------------------------- start / stop --

  function halt(reason) {
    if (state.abort && state.stopReason) return;
    state.stopReason = reason;
    state.abort = true;
    store.del(RUN_KEY);
    store.del(BATTLE_KEY);
    store.del(COUNTS_KEY);
    log(`stopping: ${reason}`, 'err');
  }

  function saveCounts() {
    if (!state.running) return;
    const { runs, wins, defeats, defeatStreak, refillsLeft } = state;
    writeJson(COUNTS_KEY, { runs, wins, defeats, defeatStreak, refillsLeft });
  }

  const OTHERS = [['khHost', 'the raid hoster'], ['khRaid', 'the Leecher'], ['khQuestLoop', 'the quest loop']];

  async function start(resume = false) {
    if (state.running) return;
    if (!apiReady()) { log('game not ready in this frame', 'err'); return; }
    const busy = OTHERS.find(([key]) => window[key]?.state?.running);
    if (busy) { log(`${busy[1]} is running - stop it first`, 'err'); return; }
    CONFIG.maxRuns = readMaxRuns();
    state.running = true;
    state.abort = false;
    state.stopReason = null;
    const counts = resume ? readJson(COUNTS_KEY) : null;
    state.runs = counts?.runs || 0;
    state.wins = counts?.wins || 0;
    state.defeats = counts?.defeats || 0;
    state.defeatStreak = counts?.defeatStreak || 0;
    state.refillsLeft = counts?.refillsLeft ?? (CONFIG.refillBp ? CONFIG.maxRefills : 0);
    state.stuck = 0;
    state.errors = 0;
    store.set(RUN_KEY, '1');
    saveCounts();
    els.go.textContent = 'Stop';
    els.go.classList.add('stop');
    els.dot.classList.add('on');
    renderStats();
    try {
      if (CONFIG.eventId == null) CONFIG.eventId = await detectEventId();
      if (CONFIG.eventId == null) {
        halt('no union raid event running (none in /a_banners/event_on_period)');
      } else {
        const target = CONFIG.maxRuns > 0 ? `${CONFIG.maxRuns} run(s)` : 'until Stop';
        log(`${resume ? 'resumed' : 'started'}: event ${CONFIG.eventId}, slot #${CONFIG.slot + 1}, ${target}`
          + `${abilityInstalled() ? '' : ' - no ability script, battles are yours to fight'}`);
        await runLoop();
      }
    } catch (err) {
      log(String(err).slice(0, 200), 'err');
    } finally {
      // Kept only for a reload the watchdog started.
      if (!reloading && !state.stopReason && !errorPopup() && !connectionAborted()) {
        store.del(RUN_KEY);
        store.del(COUNTS_KEY);
      }
      setFastAbility(false);
      state.running = false;
      els.go.textContent = 'Start';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      setPhase(state.stopReason ? `stopped: ${state.stopReason}` : 'idle');
      log(`stopped after ${state.runs} run(s): ${state.wins} won, ${state.defeats} lost`);
      refreshPoints();
    }
  }

  // A battle in progress is left to the ability script.
  function stop() {
    if (!state.running) return;
    halt('stopped by you');
  }

  // -------------------------------------------------------------------- UI --

  // Same look as the ability script's panel, the hoster and the Leecher.
  const css = `
    #kh-seraph { position: fixed; top: 8px; right: 8px; z-index: 2147483647; width: 340px;
      max-height: 92vh; display: flex; flex-direction: column; background: rgba(0,0,0,.88);
      color: #ddd; font: 11px/1.35 Consolas, monospace; border: 1px solid #555;
      border-radius: 4px; }
    #kh-seraph * { box-sizing: border-box; }
    #kh-seraph button { background: #444; color: #ddd; border: 1px solid #666;
      border-radius: 3px; padding: 1px 7px; cursor: pointer; font: inherit; }
    #kh-seraph button:hover { filter: brightness(1.2); }
    #kh-seraph input, #kh-seraph select { background: #111; color: #eee; border: 1px solid #555;
      font: inherit; }
    #kh-seraph .hd { display: flex; gap: 4px; align-items: center; padding: 3px 6px;
      background: #222; user-select: none; cursor: move; touch-action: none; }
    #kh-seraph .hd .title { flex: 1; }
    #kh-seraph .dot { width: 7px; height: 7px; border-radius: 50%; background: #555; }
    #kh-seraph .dot.on { background: #2a6; }
    #kh-seraph .dot.busy { background: #e93; }
    #kh-seraph .bd { display: flex; flex-direction: column; gap: 4px; padding: 4px 6px;
      min-height: 0; overflow: auto; }
    #kh-seraph.collapsed .bd { display: none; }
    #kh-seraph .pts, #kh-seraph .stats { display: flex; gap: 10px; align-items: center; color: #aaa; }
    #kh-seraph .pts b, #kh-seraph .stats b { color: #eee; font-weight: normal; }
    #kh-seraph .battle { margin-left: auto; padding: 0 5px; border: 1px solid #555;
      border-radius: 3px; color: #888; }
    #kh-seraph .battle.on { color: #9f9; border-color: #2a6; }
    #kh-seraph .phase { color: #9f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #kh-seraph .rows { border-top: 1px solid #333; border-bottom: 1px solid #333; }
    #kh-seraph .row { display: flex; align-items: center; gap: 7px; padding: 1px 0; }
    #kh-seraph .nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ddd; }
    #kh-seraph .meta { white-space: nowrap; color: #888; }
    #kh-seraph .tag { color: #aaa; }
    #kh-seraph .tag.pick { color: #9cf; }
    #kh-seraph .tag.in { color: #f77; }
    #kh-seraph label.opt { display: flex; align-items: center; gap: 6px; color: #aaa; }
    #kh-seraph .btns { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    #kh-seraph button.go { background: #2a6; }
    #kh-seraph button.go.stop { background: #a33; }
    #kh-seraph button.fast.on { background: #2a6; }
    #kh-seraph .warn { color: #f77; }
    #kh-seraph .log { min-height: 60px; max-height: 25vh; overflow: auto; color: #9cf;
      border-top: 1px solid #444; padding-top: 4px; user-select: text; }
    #kh-seraph .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-seraph .log .err { color: #f77; }
    #kh-seraph .log .ok { color: #9f9; }
  `;

  // The Leecher's: drag by the header, double-click back to the corner, kept
  // across loads; touching the bottom edge pins the panel there.
  function makePlaceable(root, head) {
    const HOME = { left: 'auto', top: '8px', right: '8px', bottom: 'auto' };
    let placed = false;
    let pinned = false;
    const place = (left, top) => {
      const x = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - root.offsetWidth));
      placed = true;
      pinned = top >= window.innerHeight - root.offsetHeight;
      Object.assign(root.style, pinned
        ? { left: `${x}px`, top: 'auto', right: 'auto', bottom: '0px' }
        : { left: `${x}px`, top: `${Math.max(0, top)}px`, right: 'auto', bottom: 'auto' });
    };
    const savePlace = () => {
      if (!placed) return;
      const box = root.getBoundingClientRect();
      store.set(POS_KEY, JSON.stringify(pinned ? { left: box.left, bottom: true } : { left: box.left, top: box.top }));
    };
    const resetPlace = () => {
      placed = false;
      pinned = false;
      Object.assign(root.style, HOME);
      store.del(POS_KEY);
    };
    const refit = () => {
      const box = root.getBoundingClientRect();
      if (placed || box.bottom > window.innerHeight) place(box.left, pinned ? Infinity : box.top);
    };
    head.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      event.preventDefault();
      event.stopPropagation();
      const box = root.getBoundingClientRect();
      const dx = event.clientX - box.left;
      const dy = event.clientY - box.top;
      head.setPointerCapture(event.pointerId);
      const move = (e) => place(e.clientX - dx, e.clientY - dy);
      const up = () => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', up);
        head.removeEventListener('pointercancel', up);
        savePlace();
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
      head.addEventListener('pointercancel', up);
    });
    head.addEventListener('dblclick', (event) => {
      if (!event.target.closest('button')) resetPlace();
    });
    window.addEventListener('resize', refit);
    new ResizeObserver(refit).observe(root);
    let saved = null;
    try { saved = JSON.parse(store.get(POS_KEY) || 'null'); } catch (_) { saved = null; }
    if (Number.isFinite(saved?.left) && (saved.bottom || Number.isFinite(saved.top))) {
      place(saved.left, saved.bottom ? Infinity : saved.top);
    }
  }

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'kh-seraph';
    const slots = [1, 2, 3, 4, 5, 6]
      .map((n) => `<option value="${n - 1}">#${n}${n === 6 ? ' (highest)' : ''}</option>`).join('');
    root.innerHTML = `
      <div class="hd" title="Drag to move, double-click for the corner">
        <span class="dot"></span><span class="title">Seraph Event</span><button class="min">–</button>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> BP <b class="bp">--</b>
          <span class="battle">not in battle</span></div>
        <div class="stats">runs <b class="runs">0</b> won <b class="wins">0</b>
          lost <b class="losses">0</b></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt">Slot <select class="slot">${slots}</select>
          Runs <input type="number" class="max" min="0" step="1" style="width:52px">
          <span>0 = until Stop</span></label>
        <label class="opt" title="Group A-G + slot 1-12, e.g. A9. Empty = the last party used.">
          Party Lv &le; <input type="number" class="split" min="1" step="1" style="width:52px">
          <input type="text" class="plow" placeholder="A9" style="width:40px">
          above <input type="text" class="phigh" placeholder="B1" style="width:40px"></label>
        <div class="btns"><button class="go">Start</button>
          <button class="list">Refresh list</button>
          <button class="fast" title="No delay between abilities (0 s) while the run goes">Fast</button>
          <span style="flex:1"></span><button class="copy">Copy log</button></div>
        <div class="warn" style="display:none"></div>
        <div class="log"></div>
      </div>`;
    document.body.appendChild(root);

    Object.assign(els, {
      root,
      dot: root.querySelector('.dot'),
      ap: root.querySelector('.ap'),
      bp: root.querySelector('.bp'),
      battle: root.querySelector('.battle'),
      runs: root.querySelector('.runs'),
      wins: root.querySelector('.wins'),
      losses: root.querySelector('.losses'),
      phase: root.querySelector('.phase'),
      rows: root.querySelector('.rows'),
      slot: root.querySelector('.slot'),
      max: root.querySelector('.max'),
      split: root.querySelector('.split'),
      plow: root.querySelector('.plow'),
      phigh: root.querySelector('.phigh'),
      go: root.querySelector('.go'),
      list: root.querySelector('.list'),
      fast: root.querySelector('.fast'),
      copy: root.querySelector('.copy'),
      warn: root.querySelector('.warn'),
      log: root.querySelector('.log')
    });

    const toggle = root.querySelector('.min');
    toggle.onclick = () => {
      toggle.textContent = root.classList.toggle('collapsed') ? '+' : '–';
    };
    ['keydown', 'keyup', 'keypress'].forEach((type) =>
      root.addEventListener(type, (event) => event.stopPropagation()));
    makePlaceable(root, root.querySelector('.hd'));
    els.go.onclick = () => (state.running ? stop() : start());
    els.list.onclick = () => refreshList().catch((e) => log(String(e).slice(0, 160), 'err'));
    els.copy.onclick = copyLog;
    // abilityDelayMs is read at every wait, so a mid-run toggle applies at once.
    els.fast.classList.toggle('on', state.fast);
    els.fast.onclick = () => {
      state.fast = !state.fast;
      store.set(FAST_KEY, state.fast ? '1' : '0');
      els.fast.classList.toggle('on', state.fast);
      if (state.running) setFastAbility(state.fast);
    };

    // Both read live: the next pick / shouldStop() sees a change.
    const rawSlot = store.get(SLOT_KEY);
    const savedSlot = rawSlot == null ? NaN : Number(rawSlot);
    CONFIG.slot = Number.isInteger(savedSlot) && savedSlot >= 0 && savedSlot <= 5 ? savedSlot : CONFIG.slot;
    els.slot.value = String(CONFIG.slot);
    els.slot.onchange = () => {
      CONFIG.slot = Number(els.slot.value);
      store.set(SLOT_KEY, String(CONFIG.slot));
      log(`slot: #${CONFIG.slot + 1}`);
    };
    // Read at each join.
    const savedParties = readJson(PARTY_KEY);
    if (savedParties) {
      if (Number.isInteger(savedParties.split) && savedParties.split > 0) CONFIG.partySplitLevel = savedParties.split;
      CONFIG.partyLow = parseParty(savedParties.low)?.label || '';
      CONFIG.partyHigh = parseParty(savedParties.high)?.label || '';
    }
    els.split.value = String(CONFIG.partySplitLevel);
    els.plow.value = CONFIG.partyLow;
    els.phigh.value = CONFIG.partyHigh;
    const saveParties = () => {
      const split = Math.floor(Number(els.split.value));
      if (Number.isFinite(split) && split > 0) CONFIG.partySplitLevel = split;
      els.split.value = String(CONFIG.partySplitLevel);
      for (const [input, key] of [[els.plow, 'partyLow'], [els.phigh, 'partyHigh']]) {
        const raw = input.value.trim();
        const parsed = parseParty(raw);
        if (raw && !parsed) log(`party "${raw}": use A-G + 1-12, e.g. A9`, 'err');
        else CONFIG[key] = parsed?.label || '';
        input.value = CONFIG[key];
      }
      writeJson(PARTY_KEY, { split: CONFIG.partySplitLevel, low: CONFIG.partyLow, high: CONFIG.partyHigh });
      log(`party: Lv<=${CONFIG.partySplitLevel} ${CONFIG.partyLow || 'last used'}, above ${CONFIG.partyHigh || 'last used'}`);
    };
    els.split.onchange = els.plow.onchange = els.phigh.onchange = saveParties;
    const savedMax = Number(store.get(MAX_RUNS_KEY));
    els.max.value = String(Number.isInteger(savedMax) && savedMax > 0 ? savedMax : 0);
    els.max.onchange = () => {
      const n = readMaxRuns();
      els.max.value = String(n);
      store.set(MAX_RUNS_KEY, String(n));
      if (state.running) { CONFIG.maxRuns = n; renderStats(); }
    };
  }

  function checkWarning() {
    if (!els.warn) return;
    const text = !abilityInstalled()
      ? 'Ability script not detected - a run stops at the first battle, since nothing would fight it.'
      : abilityState()?.mode === 'off' ? 'Ability script is Off - each battle waits for you to play it.' : '';
    els.warn.textContent = text;
    els.warn.style.display = text ? '' : 'none';
  }

  function readMaxRuns() {
    const n = Math.floor(Number(els.max?.value));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function renderStats() {
    els.runs.textContent = CONFIG.maxRuns > 0 ? `${state.runs}/${CONFIG.maxRuns}` : String(state.runs);
    els.wins.textContent = String(state.wins);
    els.losses.textContent = String(state.defeats);
  }

  const shortHp = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : String(n ?? '--'));

  function renderRows(entries, target) {
    els.rows.innerHTML = '';
    entries.forEach((e, i) => {
      const isTarget = target && sameBattle(e.a_battle_id, target.a_battle_id);
      const cls = isTarget ? 'pick' : (e.is_joined ? 'in' : '');
      const label = isTarget ? 'next' : (e.is_joined ? 'joined' : (i === CONFIG.slot ? 'slot' : ''));
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = `
        <span class="nm"></span>
        <span class="meta">${shortHp(e.enemy_hp)} &middot; ${e.battle_bp ?? '?'}BP</span>
        <span class="tag ${cls}">${label}</span>`;
      div.querySelector('.nm').textContent = `#${i + 1} Lv${e.enemy_level ?? '?'} ${e.enemy_name ?? e.a_battle_id}`;
      els.rows.appendChild(div);
    });
    if (!entries.length) els.rows.innerHTML = '<div class="row"><span class="nm">no seraph listed</span></div>';
  }

  async function refreshList() {
    if (CONFIG.eventId == null) CONFIG.eventId = await detectEventId();
    if (CONFIG.eventId == null) { log('no union raid event running', 'err'); return; }
    const list = await seraphList(CONFIG.eventId);
    const entries = Array.isArray(list?.data) ? list.data : [];
    const pick = pickSlot(entries);
    renderRows(entries, pick?.entry);
    refreshPoints();
  }

  async function refreshPoints() {
    try {
      const pts = await questPoints();
      els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
      els.bp.textContent = `${pts.bp ?? '--'}/${pts.max_bp ?? '--'}`;
    } catch (_) { /* cosmetic */ }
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
    try { watchRouter(); } catch (_) { /* re-armed every tick */ }
    watchNetwork();
    watchJoins();
    setInterval(watchErrors, 1000);
    setInterval(checkWarning, 5000);
    checkWarning();
    window.khSeraph = { start, stop, CONFIG, state, tick, refreshList };
    log(`ready${abilityInstalled() ? ' (ability script detected)' : ''}`);
    refreshList().catch(() => refreshPoints());
    if (CONFIG.resumeAfterReload && store.get(RUN_KEY)) {
      log('resuming the run that was going before the reload');
      start(true);
    }
  })();
})();
