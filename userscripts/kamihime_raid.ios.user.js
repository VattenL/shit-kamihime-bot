// ==UserScript==
// @name         Kamihime Leecher (iOS)
// @namespace    local.kamihime.tools
// @version      2.8.0
// @description  Joins raid requests from the regular tab by driving the real screens (q_006 -> q_009 -> battle), keeps up to the server limit (5) in flight and claims their results. Userscript port of bots/screen/raid.py.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/top/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/top/app.html*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

// Built from kamihime_raid.user.js 2.8.0 by
// tools/build_userscripts_ios.py for Safari + Userscripts on the SP client.
// Edit the source and rebuild; changes made here are overwritten.

(() => {
  'use strict';

  if (window.__khRaidInstalled) return;
  window.__khRaidInstalled = true;

  // A reload lands on components-sp/top/app.html, its own page. When a run is
  // to resume, press Start Game there (touch-enabled once the intro has
  // played; it goes on to game/app.html) and do nothing else.
  if (location.pathname.includes('/components-sp/top/')) {
    let resume = null;
    try { resume = localStorage.getItem('khRaid.running'); } catch (_) { resume = null; }
    if (!resume) return;
    const gameStart = () => {
      let hit = null;
      const walk = (n) => {
        if (!n || hit) return;
        if (/^top_btn_gamestart/.test(n._name || '')) { hit = n; return; }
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
      console.info('[raid runner] resuming: pressed Start Game');
    }, 2000);
    return;
  }

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // null = the server's max_battle_count (5 on 2026-10-17; raid.py had 3).
    // A number caps it lower. The fallback is used when the server won't say.
    maxConcurrentRaids: null,
    fallbackMaxRaids: 3,
    // 'positional' (raid.py: the (in-flight + 1)th joinable row, server order)
    // or 'weakest' (lowest boss HP).
    pick: 'positional',
    // 0 = own support, 1 = first friend (raid.py's eido_choose occurrence 1).
    supporterIndex: 1,
    // Tried in order; the first matching row on the shown tab wins, else the
    // first row of fallbackElement, else supporterIndex. Uncap only shows in
    // effect_description's numbers.
    wantedSupports: [
      { summonId: 5065, level: 100, effect: /ATK↑?\s*100\s*[%％]/ }, // Shuten-Doji (plain), 4 uncaps
      { summonId: 5032, level: 150, effect: /ATK↑?\s*100\s*[%％]/ } // Heavenly Light Catastrophe, full
    ],
    // summon_info.element_type: 0 fire, 1 water, 2 wind, 3 thunder, 4 dark, 5 light. null = off.
    fallbackElement: 5,
    // Real screens (q_006 row -> q_009 -> Go to Quest) rather than the join API,
    // so the client runs its own checks and restores the last party/summon.
    useScreens: true,
    // Wiped party: true leaves the raid joined and goes on joining (raid.py
    // bailed out the same way); false sits in the ability script's hold until
    // the raid ends.
    leaveOnHold: true,
    // BP refill through /a_items (bp_gain), before each join, just enough for
    // that raid. Off: rows that cost more BP than is on hand are skipped. Only
    // the listed item_ids are used, in this order: 9 Energy Seed (+1 BP each).
    // 8 Energy Leaf is left out (scarce).
    refillBp: true,
    refillItemIds: [9],
    maxRefillsPerRun: 1000,
    screenDwellMs: 1400,
    // A widget pressed while its popup animates in swallows the touch.
    stepDelayMs: 900,
    walkStepDelayMs: 1200,
    // Row touch -> q_009 built.
    setupWaitMs: 20000,
    // Go to Quest -> join response and every confirm after it.
    confirmWaitMs: 15000,
    battleAppearMs: 45000,
    battleTimeoutMs: 12 * 60 * 1000,
    // In battle, the raid timer is read this often; under raidLeaveBelowS left
    // the run navigates back to the raid list and joins the next.
    raidTimerCheckMs: 60 * 1000,
    raidLeaveBelowS: 60,
    // A reload swaps the scene out, so one miss isn't a departure.
    leftGraceMs: 4000,
    // The ability script polls every second; past this it isn't coming.
    engageWaitMs: 45000,
    // A Script/Auto switch or a reload aborts and the next poll re-enters.
    abortedGraceMs: 8000,
    fightNoteMs: 15000,
    leaveBattleMs: 90000,
    leaveBattlePresses: 10,
    resultScreenWaitMs: 20000,
    maxPressesPerButton: 3,
    maxCanvasTaps: 2,
    pollMs: 3000,
    // Nothing joinable or every slot busy.
    listIdleMs: 8000,
    // raid.py's server_error branch (F5). Reset by any good tick.
    reloadOnError: true,
    errorsBeforeReload: 5,
    // Battles in a row that never finished (not-engaged, timeout, ...) before
    // the run stops rather than burning BP on raids nothing fights.
    maxStuckInARow: 2,
    // The Quest loop's fix (ability script 1.15.2): presses during a slow
    // navigation hit the server's lock-wait error every 20-30 runs. Nothing is
    // pressed until the screen (navigations included) has been still this
    // long, and the same button not again within repressMs.
    settleMs: 2000,
    repressMs: 10000,
    // The ability script walks out of a finished battle itself; pressing
    // alongside it doubled the navigations. Pressed for only past this.
    exitGraceMs: 20000,
    // After a session error the client leaves every request unanswered.
    apiTimeoutMs: 30000,
    // While running, the ability script's abilityDelayMs / afterAttackDelayMs
    // become a fresh random value in this range at every read. Set from the
    // panel (kept in localStorage).
    abilityDelayMinMs: 3000,
    abilityDelayMaxMs: 6700,
    // Start again after a reload (error popup OK, errorsBeforeReload). A Stop
    // by hand or a stop with a reason doesn't resume.
    resumeAfterReload: true
  };

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, phase: 'idle',
    joined: 0, confirmed: 0, fought: 0,
    inFlight: 0, unclaimed: 0, maxJoin: null, listed: 0,
    inBattle: false, battleId: null,
    // null until the list was asked for; false once it failed.
    apiList: null,
    errors: 0, stuck: 0,
    // byHost: started by the hoster (never resumed after a reload). drain:
    // stop once out of battle.
    byHost: false, drain: false
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base) => base + Math.random() * base;
  const nap = (base) => sleep(jitter(base));
  const waitFor = async (pred, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (pred()) return true;
      await sleep(250);
    }
    return pred();
  };

  const api = () => kh.createInstance('apiABattles');
  const apiReady = () => {
    try {
      return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
        && !!kh.createInstance('aQuestInfo');
    } catch (_) { return false; }
  };
  const unwrap = (res) => res?.body ?? res;
  // A hang becomes an error, so errorsBeforeReload can act on it.
  const timed = (promise, what) => Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(
      new Error(`${what}: no answer in ${CONFIG.apiTimeoutMs / 1000}s`)), CONFIG.apiTimeoutMs))
  ]);
  const httpGet = async (url, json) =>
    unwrap(await timed(api()._http.get(json ? { url, json } : { url }), url));
  const httpPost = async (url, json) =>
    unwrap(await timed(api()._http.post(json ? { url, json } : { url }), url));

  // ------------------------------------------------------------------ data --

  const questPoints = async () =>
    (await httpGet('/a_players/me/quest_points'))?.quest_points || {};
  const me = async () => await httpGet('/a_players/me');
  const partyList = async () => (await httpGet('/a_parties/list'))?.a_party_ids || [];
  const supporters = async (elementType) =>
    (await httpGet('/a_summons/supporters', { element_type: elementType }))?.data || [];
  // Only for the priority picker's raid names.
  const raidQuests = async () => await httpGet('/a_quests', { type: 'raid' });

  // The client's methods also call Monitor.checkPath(n); a raw GET skips it.
  // -> { data, max_record_count, unverified_battle_exist, history_battle_exist,
  //      can_challenge_rescue_release }
  const raidRequests = async () =>
    unwrap(await timed(api().getRaidRequestList(), 'raid request list'));

  const entriesOf = (payload) =>
    (Array.isArray(payload?.data) ? payload.data : []).filter((e) => e && typeof e === 'object');

  // What _touchRaidPanel checks: getJoinCount() (help_raid_ids plus own raids
  // and highraids) >= max_battle_count raises popupReachedRaidMax;
  // help_unverified_count + that >= max raises the unconfirmed list, so an
  // unclaimed result holds a slot. A raid others finish moves from
  // help_raid_ids to help_unverified_count. force: aQuestInfo caches its fetch.
  const joinInfo = async () => {
    const info = kh.createInstance('aQuestInfo');
    await timed(info.get(true), 'quest info');
    const raw = info.getRawData?.() || {};
    return {
      count: info.getJoinCount?.() ?? null,
      max: info.getMaxJoinCount?.() ?? raw.max_battle_count ?? null,
      unclaimed: Number(raw.help_unverified_count) || 0
    };
  };

  // raid.py: unconfirmed.png -> batch_check.png.
  const unverifiedResults = async () =>
    entriesOf(unwrap(await timed(api().getUnverifiedList(), 'unverified list')));

  const claimPendingResults = async () => {
    let pending = [];
    try { pending = await unverifiedResults(); } catch (_) { return 0; }
    if (!pending.length) return 0;
    try {
      const inst = api();
      if (typeof inst.confirmAllBattleResults === 'function') {
        await timed(inst.confirmAllBattleResults(), 'claim results');
      } else await httpPost('/a_battles/results');
    } catch (err) {
      log(`  claiming ${pending.length} result(s) failed: ${String(err).slice(0, 100)}`, 'err');
      return 0;
    }
    state.confirmed += pending.length;
    log(`  claimed ${pending.length} pending result(s)`, 'ok');
    return pending.length;
  };

  // q_009's _startRaid: joinBattle(a_battle_id, a_summon_id, a_party_id,
  // quest_type, support_summon_tab_element_type).
  const joinBattle = async (battleId, summonId, partyId, questType, elementType) =>
    unwrap(await timed(api().joinBattle(battleId, summonId, partyId, questType, elementType),
      'join'));

  const selectParty = async (partyId) =>
    unwrap(await timed(kh.createInstance('apiAParties').changeDeck(partyId), 'party'));

  // With screens, the client makes the join; only its response shows a refusal
  // (200 + cannot_progress_info: already_participants_max, already_finished,
  // has_unconfirmed_battle, does_not_have_enough_bp, challenge_limit_reached*).
  const lastJoin = { battleId: null, body: null };
  const resetLastJoin = () => { lastJoin.battleId = null; lastJoin.body = null; };

  // ------------------------------------------------------- battle scripts --

  // Per-raid picks for leeched battles, by quest_id: 'auto' or a saved
  // recording's id (khAbility.recordings). Set in the hoster's "Scripts per
  // raid" Leech column. The battle state carries no quest_id, so the request
  // list's a_battle_id -> quest_id is remembered as it is read.
  const PLANS_KEY = 'khRaid.scriptPlans';
  const readMap = (key) => {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) { return {}; }
  };
  const questOfBattle = new Map();
  const noteQuests = (entries) => entries.forEach((e) => {
    if (e.a_battle_id != null && e.quest_id != null) questOfBattle.set(String(e.a_battle_id), e.quest_id);
  });

  // Party per boss, from the ability script's Map (khAbility.bossScripts[key]
  // .party). The key (enemy name + level) only exists in battle, so it is
  // learned per quest as the ability script engages (noteBoss) into
  // khAbility.questBosses, shared with the hoster. Until then the request
  // row's enemy_name / enemy_level are tried.
  const QUEST_BOSSES_KEY = 'khAbility.questBosses';
  const bossGuess = (entry) =>
    (entry?.enemy_name ? `${entry.enemy_name} Lv${entry.enemy_level ?? '?'}` : null);
  const guesses = new Map();
  const noteBoss = (battleId, key) => {
    const questId = questOfBattle.get(String(battleId));
    if (!key || questId == null) return;
    const all = readMap(QUEST_BOSSES_KEY);
    if (all[questId] === key) return;
    all[questId] = key;
    store.set(QUEST_BOSSES_KEY, JSON.stringify(all));
    const guess = guesses.get(questId);
    log(`  quest ${questId} is ${key}${guess && guess !== key ? ` (raid list said ${guess})` : ''}`);
  };
  // Grid index in /a_parties/list's a_party_ids: 12 per group A-G.
  const parseParty = (label) => {
    const m = String(label || '').trim().toUpperCase().match(/^([A-G])(\d{1,2})$/);
    const slot = m ? Number(m[2]) : 0;
    return m && slot >= 1 && slot <= 12
      ? { label: `${m[1]}${slot}`, index: (m[1].charCodeAt(0) - 65) * 12 + slot - 1 } : null;
  };
  // -> { id, label, key }, or null to keep the party the client opens on.
  const partyForEntry = async (entry) => {
    if (entry?.quest_id == null) return null;
    const guess = bossGuess(entry);
    if (guess) guesses.set(entry.quest_id, guess);
    const key = readMap(QUEST_BOSSES_KEY)[entry.quest_id] || guess;
    const want = parseParty(key ? readMap('khAbility.bossScripts')[key]?.party : null);
    if (!want) return null;
    const id = (await partyList())[want.index];
    if (id == null) {
      log(`  party ${want.label} for ${key} is empty - keeping the default`, 'err');
      return null;
    }
    return { id, label: want.label, key };
  };

  // Asked by the ability script as it engages a battle (window.khRaid.planFor):
  // { mode: 'auto' } | { mode: 'script', recId, name } | null.
  const planned = new Map();
  const planFor = (battleId) => {
    if (battleId == null || !state.running) return null;
    const id = String(battleId);
    if (planned.has(id)) return planned.get(id);
    const questId = questOfBattle.get(id);
    if (questId == null) return null;
    const choice = readMap(PLANS_KEY)[questId];
    let plan = null;
    if (choice === 'auto') {
      plan = { mode: 'auto' };
    } else if (choice) {
      const rec = readMap('khAbility.recordings')[choice];
      if (rec?.text) plan = { mode: 'script', recId: choice, name: rec.name || choice };
      else log(`  quest ${questId}: its script is no longer saved - default`, 'err');
    }
    planned.set(id, plan);
    if (plan) log(`  battle ${id}: ${plan.mode === 'script' ? `script "${plan.name}"` : 'Auto'}`);
    return plan;
  };

  // Singletons are rebuilt on navigation: re-arm before every join.
  function watchJoins() {
    const http = api()._http;
    if (http.__khRaidWatch) return;
    http.__khRaidWatch = true;
    const post = http.post.bind(http);
    http.post = function (req, mode) {
      const url = typeof req === 'string' ? req : req?.url;
      // Deeper paths (/ability, /attack, /stamp) are the ability script's.
      const match = typeof url === 'string' && url.match(/^\/a_battles\/(\d+)$/);
      const out = post(req, mode);
      if (match) {
        resetLastJoin();
        lastJoin.battleId = Number(match[1]);
        // Q promises are thenable.
        Promise.resolve(out).then((res) => { lastJoin.body = unwrap(res); }, () => {});
      }
      return out;
    };
  }

  // ------------------------------------------------------------- BP refill --

  const bpGainItems = async () =>
    unwrap(await timed(kh.createInstance('apiAItems').getBpGain(), 'BP items'))?.data || [];

  const useItem = async (aItemId, num = 1) =>
    unwrap(await timed(kh.createInstance('apiAItems').useItem(aItemId, num), 'use item'));

  // The client caches quest points; after an item used through the API its own
  // checks still see the old BP. Its scenes clear the cache this way on enter.
  const clearBpCache = () => {
    try { kh.createInstance('myselfInfoRepository').clearQuestPointCache(); } catch (_) {}
  };

  // Returns BP on hand afterwards. `budget` is per run.
  async function ensureBp(cost, budget) {
    let pts = await questPoints();
    if ((pts.bp ?? 0) >= cost || !CONFIG.refillBp || !CONFIG.refillItemIds.length) {
      return pts.bp ?? 0;
    }
    const owned = await bpGainItems();
    const items = CONFIG.refillItemIds
      .map((id) => owned.find((i) => i.item_id === id)).filter(Boolean);
    while ((pts.bp ?? 0) < cost && budget.left > 0) {
      const item = items.find((i) => i.num > 0);
      if (!item) { log('  no BP refill items of the allowed kind left'); break; }
      // "Recovers 1 BP" (Energy Seed): use exactly what this raid needs in one
      // call. recovered_amount is BP after use, not the gain.
      const per = Number(String(item.description ?? '').match(/recovers (\d+) BP/i)?.[1]) || null;
      const num = per
        ? Math.min(Math.ceil((cost - (pts.bp ?? 0)) / per), item.num, budget.left) : 1;
      try {
        await useItem(item.a_item_id, num);
      } catch (err) {
        log(`  refill failed: ${String(err).slice(0, 100)}`, 'err');
        break;
      }
      item.num -= num;
      budget.left -= num;
      await sleep(CONFIG.stepDelayMs);
      const before = pts.bp ?? 0;
      pts = await questPoints();
      log(`  refill: ${item.name} x${num}, BP ${before} -> ${pts.bp ?? '?'}, ${item.num} left`);
      clearBpCache();
    }
    return pts.bp ?? 0;
  }

  // ------------------------------------------------------------- selection --

  const canPayBp = (e, myBp) => CONFIG.refillBp || myBp == null || e.battle_bp == null
    || e.battle_bp <= myBp;

  const joinableEntries = (entries, myRank, myBp) => entries.filter((e) => {
    if (e.is_joined || e.is_own_raid) return false;
    if (myRank != null && e.require_rank != null && e.require_rank > myRank) return false;
    if (!canPayBp(e, myBp)) return false;
    if (!e.time_left) return false;
    if (typeof e.enemy_hp === 'number' && e.enemy_hp <= 0) return false;
    return true;
  });

  const hpFraction = (e) => ((e.enemy_hp && e.enemy_max) ? (e.enemy_hp / e.enemy_max) : 1);

  // Up to 3 quest_ids, highest first, set in the panel's Raid priority box.
  // A joinable row of one beats CONFIG.pick.
  const PRIORITY_KEY = 'khRaid.priority';
  const PRIORITY_SLOTS = 3;
  const readPriority = () => {
    try {
      const list = JSON.parse(localStorage.getItem(PRIORITY_KEY) || '[]');
      return Array.isArray(list) ? list.filter((q) => q != null && q !== '').map(String) : [];
    } catch (_) { return []; }
  };
  const priorityOf = (e) => {
    const i = readPriority().indexOf(String(e?.quest_id));
    return i < 0 ? null : i + 1;
  };

  // raid.py: click_specific_occurrence(bp.png, index_to_click=count). Clamped:
  // the list is often shorter than the index.
  const pickTarget = (list, inFlight) => {
    if (!list.length) return null;
    const byHp = (rows) => rows.slice().sort((a, b) => hpFraction(a) - hpFraction(b))[0];
    for (const questId of readPriority()) {
      const rows = list.filter((e) => String(e.quest_id) === questId);
      if (rows.length) return CONFIG.pick === 'weakest' ? byHp(rows) : rows[0];
    }
    if (CONFIG.pick === 'weakest') return byHp(list);
    return list[Math.min(inFlight, list.length - 1)];
  };

  // Row index to take from a supporter list (records as /a_summons/supporters
  // returns them, or each q_002/q_009 row's getUserData()).
  const pickSupporter = (records) => {
    for (const want of CONFIG.wantedSupports || []) {
      const i = records.findIndex((r) => {
        const s = r?.summon_info;
        return s?.summon_id === want.summonId && s.level >= want.level
          && (!want.effect || want.effect.test(s.effect_description || ''));
      });
      if (i >= 0) return i;
    }
    if (CONFIG.fallbackElement != null) {
      const i = records.findIndex((r) => r?.summon_info?.element_type === CONFIG.fallbackElement);
      if (i >= 0) return i;
    }
    return records[CONFIG.supporterIndex] ? CONFIG.supporterIndex : 0;
  };
  const supporterLabel = (record) => {
    const s = record?.summon_info;
    return s ? `${s.name} lv${s.level}${record.is_friend ? ' (friend)' : ''}` : '?';
  };

  // API mode only. episodes[0] carries what this account last brought.
  const joinParams = (entry, supporterList, partyIds) => {
    const episode = (entry.episodes || [{}])[0];
    let partyId = episode?.previous_a_party_id;
    if (partyId == null) partyId = (partyIds || []).find((p) => p) ?? null;
    const chosen = supporterList[pickSupporter(supporterList)] || null;
    return {
      battleId: entry.a_battle_id,
      summonId: chosen?.summon_info?.a_summon_id ?? null,
      partyId,
      questType: entry.quest_type || 'raid',
      elementType: episode?.previous_support_summon_element_type ?? entry.recommended_element_type
    };
  };

  // ----------------------------------------------------------- cocos scene --

  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);

  // q_003_1 (btn_back_top + btn_retry) still answers getBattleId() and keeps
  // #!battle/:id: not a battle.
  const onResultScreen = () =>
    !!(findVisibleWidget('btn_retry') || findVisibleWidget('btn_back_top'));
  const currentBattleId = () => {
    const s = runningScene();
    const id = s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
    return id != null && onResultScreen() ? null : id;
  };
  const sameBattle = (a, b) => a != null && b != null && String(a) === String(b);

  // The getStart the hoster and the ability script's hold read time_left from.
  // null when the scene isn't this battle or the answer has no timer.
  const raidSecondsLeft = async (battleId) => {
    const scene = runningScene();
    if (!sameBattle(scene?.getBattleId?.(), battleId) || typeof scene.getQuestType !== 'function') {
      return null;
    }
    const fresh = unwrap(await timed(new kh.Api.InABattles().getStart(scene.getQuestType()), 'getStart'));
    const secs = Number(fresh?.raid_info?.time_left?.seconds ?? fresh?.time_left?.seconds);
    return Number.isFinite(secs) ? secs : null;
  };

  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;

  // state.config is the ability script's live CONFIG, read at every sleep; a
  // getter there redraws the delay each time. Restored on stop.
  const ABILITY_DELAY_KEYS = ['abilityDelayMs', 'afterAttackDelayMs'];
  let abilityDelaySaved = null;
  const slowAbility = () => {
    const cfg = abilityState()?.config;
    if (!cfg || abilityDelaySaved?.cfg === cfg) return;
    const values = {};
    for (const key of ABILITY_DELAY_KEYS) {
      values[key] = cfg[key];
      Object.defineProperty(cfg, key, {
        configurable: true, enumerable: true,
        get: () => CONFIG.abilityDelayMinMs
          + Math.random() * (CONFIG.abilityDelayMaxMs - CONFIG.abilityDelayMinMs)
      });
    }
    abilityDelaySaved = { cfg, values };
    log(`ability delay: random ${CONFIG.abilityDelayMinMs / 1000}-${CONFIG.abilityDelayMaxMs / 1000}s`);
  };
  const restoreAbility = () => {
    if (!abilityDelaySaved) return;
    const { cfg, values } = abilityDelaySaved;
    for (const key of ABILITY_DELAY_KEYS) {
      Object.defineProperty(cfg, key, {
        configurable: true, enumerable: true, writable: true, value: values[key]
      });
    }
    abilityDelaySaved = null;
    log('ability delay restored');
  };

  // lastBattleId moves at engage but `result` only when the fight returns:
  // without this gate the previous raid's `won` reads as this one's.
  // 'holding': wiped raid party waiting out the raid. 'paused' / 'stopped'
  // (ability_script): waiting on the player.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding',
    'paused', 'stopped'];
  const abilityBusy = (st) => !st.status || ABILITY_BUSY.includes(st.status);

  // ability_script's Off mode or a paused/stopped run: a person has it.
  const abilityManual = (st, battleId) => {
    if (!st) return null;
    if (st.mode === 'off') return 'Off';
    if (!sameBattle(st.lastBattleId, battleId)) return null;
    if (st.status === 'paused') return 'paused on a script line';
    if (st.status === 'stopped') return 'stopped';
    return null;
  };

  const abilityResultFor = (battleId) => {
    const st = abilityState();
    if (!st || !sameBattle(st.lastBattleId, battleId) || abilityBusy(st)) return null;
    return st.result || null;
  };

  // `status` settles to 'complete' for a win and a wipe alike.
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

  // q_009 (and q_002) share this delegate method.
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  // q_006 regular tab = raid_request; tab_1 event, tab_2 rescue id. q_011 is the
  // host list, never visited here.
  const RAID_LIST = 'quest/q_006';
  const onRaidList = () =>
    typeof runningScene()?._delegate?._touchRaidPanel === 'function';

  // Any press, delegate call or navigation (the client's own too, via the
  // router hook). pressWidget waits for settleMs past it.
  let lastActionAt = 0;
  const noteAction = () => { lastActionAt = Date.now(); };
  const settled = () => Date.now() - lastActionAt >= CONFIG.settleMs;
  const settle = () => waitFor(settled, CONFIG.settleMs + 1000);

  // On the prototype: the router instance may be rebuilt.
  function watchRouter() {
    const router = kh.createInstance('router');
    const proto = router && Object.getPrototypeOf(router);
    if (!proto || typeof proto.navigate !== 'function' || proto.__khRaidRouteWatch) return;
    proto.__khRaidRouteWatch = true;
    const navigate = proto.navigate;
    proto.navigate = function (...args) {
      noteAction();
      return navigate.apply(this, args);
    };
  }

  const navigateToRaidList = async () => {
    await settle();
    kh.createInstance('router').navigate(RAID_LIST);
    noteAction();
  };

  // As q_009's _startRaid after a good join.
  const navigateToBattle = (entry, battleId) => {
    const params = {
      quest_type: entry.quest_type || 'raid',
      a_battle_id: battleId,
      a_player_id: account.playerId,
      a_quest_id: entry.a_quest_id,
      is_own_raid: false,
      is_restart_quest: false,
      option_id: entry.event_info?.id ?? null,
      is_highraid: !!entry.is_highraid
    };
    kh.createInstance('router').navigate('battle', params);
    return params;
  };

  // --------------------------------------------------------- cocos widgets --

  // Scenes keep every popup built and hidden: visible only if the whole
  // ancestor chain is.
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

  // Gated: false while the screen hasn't settled or this button was pressed
  // within repressMs, so callers retry rather than press twice.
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

  // extractCurrentTouchEvent is the game's helper. These buttons use
  // selector+listener with a null _touchEventCallback.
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

  // Each row's getUserData() is the supporter record the delegate wants.
  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  // ---------------------------------------------------------- cocos popups --

  const CONFIRM_POPUPS = [
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
  ];
  const CONFIRM_BUTTONS = ['btn_challenge', 'btn_red', 'btn_blue', 'btn_ok'];

  let lastConfirmPopup = null;

  // BaseScene builds popups into popupLayer; scanning only it keeps the
  // fallback from pressing anything outside a popup.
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

  // popupLayer also holds the battle menu (btn_withdrawal / btn_restart retire
  // the quest); btn_retry on q_003_1 re-runs one. Allow list, then this.
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip|retry/i;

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

  // One confirm per call. The attribute-resistance caution
  // (QuestRecommendElementCautionPopup) mounts as `default`; element_belt is
  // unique to it and its btn_ok is a sibling.
  const pressStartConfirm = () => {
    const belt = findVisibleWidget('element_belt');
    const caution = belt?.getParent?.();
    if (caution && pressWidget('btn_ok', caution)) return 'element-resistance-caution/btn_ok';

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

  // Each distinct popup logged once, to name unknown ones.
  const notePopups = (seen) => {
    for (const popup of visiblePopupNodes()) {
      const buttons = popupButtons(popup).map((b) => b.name).join(', ');
      const key = `${popup._name || '(unnamed)'}|${buttons}`;
      if (seen.has(key)) continue;
      seen.add(key);
      log(`  popup: ${popup._name || '(unnamed)'} [${buttons}] "${nodeTexts(popup).join(' ').slice(0, 80)}"`);
    }
  };

  // Lone blue_btn in a popup_base (raid MVP, "Item used", the refusal
  // cautions): safe to press. Two buttons are left alone.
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

  // Closing a popup on purpose (refusals on q_006, the BP refill popup).
  const DISMISS_BUTTONS = ['btn_close', 'btn_cancel', 'btn_black', 'black_btn', 'btn_no'];
  const dismissPopup = (popup) => {
    for (const name of DISMISS_BUTTONS) {
      const w = findVisibleWidget(name, popup);
      if (w && pressWidget(w)) return name;
    }
    return null;
  };

  // Advance a finished battle. btn_red is absent on purpose: pressing any btn_*
  // once hit btn_attack, spammed btn_stamp and held btn_retry.
  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];

  const advanceButtons = (root, accept) => popupButtons(root)
    .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name)
      && (!accept || accept(b.name)))
    .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));

  // A button on screen pressed within repressMs: its navigation may be slow.
  const screenButtonPending = () => visiblePopupNodes().concat([runningScene()])
    .some((root) => popupButtons(root).some((b) => recentlyPressed(b.node)));

  // Popups first, then the scene (the result "tap to continue" isn't a popup).
  const pressAdvance = (accept) => {
    for (const root of visiblePopupNodes().concat([runningScene()])) {
      for (const button of advanceButtons(root, accept)) {
        if (pressWidget(button.node)) return `${root?._name || 'scene'}/${button.name}`;
      }
    }
    return null;
  };

  // Last resort for screens that advance on a tap anywhere. The SP client
  // registers touch handlers only (cc.sys.isMobile true).
  const clickCanvas = () => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    const box = canvas.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    try {
      const touch = new Touch({ identifier: Date.now(), target: canvas, ...at,
        pageX: at.clientX + scrollX, pageY: at.clientY + scrollY });
      canvas.dispatchEvent(new TouchEvent('touchstart', {
        bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch]
      }));
      canvas.dispatchEvent(new TouchEvent('touchend', {
        bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch]
      }));
    } catch (_) { return false; }
    return true;
  };

  // Run khRaid.dumpPopups() while an unknown popup is up.
  const dumpPopups = () => ({
    popupLayer: popupLayerNode()?._name ?? null,
    visible: visiblePopupNodes().map((p) => ({
      name: p._name ?? null,
      buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`),
      text: nodeTexts(p).join(' ').slice(0, 120)
    }))
  });

  // ------------------------------------------------------- raid list rows --

  // q_006 > window_gray > q_006_regular_node > listview_node > <subPageRes>-<i>
  // panels, reused and hidden when the list shrinks. Each panel's quest_base
  // carries the touch listener ({ target, record, onTouch }); record is the
  // raid_request row.
  const regularListNode = () => findVisibleWidget('q_006_regular_node');

  const raidRows = () => {
    const list = regularListNode() && findVisibleWidget('listview_node', regularListNode());
    const out = [];
    const walk = (node, depth) => {
      if (!node || depth > 6 || !visibleChain(node)) return;
      const record = node._name === 'quest_base' ? node._touchEventListener?.record : null;
      if (record?.a_battle_id != null) {
        out.push({ node, record, battleId: record.a_battle_id });
        return;
      }
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(list, 0);
    return out;
  };

  const listRows = () => raidRows().map((r, i) => ({
    index: i,
    battleId: r.battleId,
    name: `Lv${r.record.enemy_level ?? '?'} ${r.record.enemy_name ?? '?'}`,
    bp: r.record.battle_bp ?? null,
    joined: !!r.record.is_joined,
    speedRescue: !!r.record.can_speed_rescue
  }));

  // The initial tab comes from a_storage_field; pressing tab_0 stores it back.
  async function showRegularTab() {
    if (regularListNode()) return 'already-shown';
    const tabUi = findVisibleWidget('tab_ui');
    const tab = tabUi && findVisibleWidget('tab_0', tabUi);
    if (!tab) return 'no-tab_0';
    await settle();
    if (!pressWidget(tab)) return 'tab_0 not pressed';
    await waitFor(() => !!regularListNode(), 4000);
    await sleep(CONFIG.stepDelayMs);
    return regularListNode() ? 'pressed tab_0' : 'tab_0 pressed, list not shown';
  }

  async function openRaidList() {
    if (!onRaidList()) {
      setPhase('opening the raid list', true);
      await navigateToRaidList();
      if (!await waitFor(onRaidList, CONFIG.setupWaitMs)) return false;
      await sleep(CONFIG.screenDwellMs);
    }
    const how = await showRegularTab();
    if (how !== 'already-shown') log(`  regular tab: ${how}`);
    return !!regularListNode();
  }

  // Debug: what the screen exposes, hidden templates marked.
  const inspectScene = () => {
    const scene = runningScene();
    const names = [];
    const walk = (node, depth) => {
      if (!node || depth > 7) return;
      if (node._name) {
        names.push(`${'  '.repeat(depth)}${node._name}${visibleChain(node) ? '' : '  (hidden)'}`);
      }
      (node.getChildren?.() || []).forEach((c) => walk(c, depth + 1));
    };
    walk(scene, 0);
    return {
      sceneName: kh.createInstance('router').getCurrentSceneName?.(),
      fragment: kh.createInstance('router').getCurrentFragment?.(),
      hash: location.hash,
      delegateKeys: scene?._delegate ? Object.keys(scene._delegate) : null,
      rows: onRaidList() ? listRows() : null,
      supporterRows: supporterPanels().panels.length,
      widgets: names
    };
  };

  // ------------------------------------------------------------ raid flows --

  // The client's join, end to end:
  //   q_006 quest_base TOUCH_ENDED -> _touchRaidPanel(target, record)
  //     joined row        -> navigate('battle') (re-entry)
  //     rank / max joins / unconfirmed results / BP short -> a popup, stays
  //     else              -> _navigate006To009 (q_009, target 'raid')
  //   q_009 supporter row -> _touchSupportSummonPanel -> party_change
  //   party_change/btn_blue -> element caution? -> _startRaid -> joinBattle
  //     -> navigate('battle') or a caution whose blue_btn goes back to q_006
  // _touchRaidPanel is called directly: rows with can_speed_rescue use a
  // held-time listener whose long press POSTs a speed rescue instead.
  async function joinViaScreens(target, rowIndex) {
    if (!await openRaidList()) return 'no-raid-list';

    let rows = [];
    let row = null;
    for (let pass = 0; pass < 2 && !row; pass += 1) {
      for (let i = 0; i < 20 && !state.abort; i += 1) {
        rows = raidRows();
        if (rows.length) break;
        await sleep(500);
      }
      row = target ? rows.find((r) => sameBattle(r.battleId, target.a_battle_id)) : null;
      if (!row && !target && rows.length) {
        row = rows.filter((r) => !r.record.is_joined)[Math.max(rowIndex, 0)]
          || rows.filter((r) => !r.record.is_joined).pop() || null;
      }
      // Drawn rows are the list at scene entry: redraw once.
      if (!row && pass === 0 && !state.abort) {
        await navigateToRaidList();
        await waitFor(onRaidList, CONFIG.setupWaitMs);
        await sleep(CONFIG.screenDwellMs);
        await showRegularTab();
      }
    }
    if (state.abort) return 'aborted';
    if (!row) return rows.length ? 'row-not-drawn' : 'no-rows';
    if (row.record.is_joined) return 'already-joined';

    let wanted = null;
    try { wanted = await partyForEntry(row.record); } catch (err) {
      log(`  party lookup failed: ${String(err).slice(0, 80)}`, 'err');
    }
    if (wanted) log(`  party ${wanted.label} (${wanted.key})`);

    await settle();
    const delegate = runningScene()._delegate;
    lastConfirmPopup = null;
    resetLastJoin();
    log(`  touching row: Lv${row.record.enemy_level ?? '?'} ${row.record.enemy_name ?? '?'}`
      + ` (battle ${row.battleId}, ${row.record.battle_bp ?? '?'} BP)`);
    delegate._touchRaidPanel(row.node, row.record);
    noteAction();
    await sleep(CONFIG.walkStepDelayMs);

    // Anything raised while still on q_006 is a refusal.
    const seen = new Set();
    const setupBy = Date.now() + CONFIG.setupWaitMs;
    while (Date.now() < setupBy && !state.abort) {
      if (onSetupScreen()) break;
      if (syncBattleFlag()) return 'in-battle';
      if (onRaidList() && visiblePopupNodes().length) {
        notePopups(seen);
        const popup = visiblePopupNodes()[0];
        const text = nodeTexts(popup).join(' ').slice(0, 120);
        await settle();
        const closed = dismissPopup(popup) || pressAckPopup() || pressStartConfirm();
        log(`  refused on the raid list: "${text}"${closed ? ` (closed via ${closed})` : ''}`, 'err');
        return /unconfirm|confirm your reward/i.test(text) ? 'refused: unconfirmed results'
          : `refused: ${text.slice(0, 60)}`;
      }
      await sleep(250);
    }
    if (state.abort) return 'aborted';
    if (!onSetupScreen()) return syncBattleFlag() ? 'in-battle' : 'no-setup-screen';
    return await joinFromSetupScreen(wanted?.id ?? null);
  }

  // q_009 for a join is q_009 for a host with target 'raid' (_startRaid).
  async function joinFromSetupScreen(partyId = null) {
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

    const records = panels.map((p) => { try { return p.getUserData(); } catch (_) { return null; } });
    const pick = pickSupporter(records);
    const panel = panels[pick];
    await settle();
    try { delegate.supportSummonTabElementType = controller.getSeletedTabIndex(); } catch (_) { /* keep */ }
    // The touch is selectSupporter + showPartySelectPopup(), which opens on the
    // quest's previous_a_party_id; showPartySelectPopup takes a party id (as
    // in the seraph script), so a wanted party goes in there.
    if (partyId != null && typeof delegate.showPartySelectPopup === 'function'
      && typeof delegate._getSupporterSelectionController === 'function') {
      delegate._getSupporterSelectionController().selectSupporter(panel.getUserData());
      delegate.showPartySelectPopup(partyId);
    } else {
      delegate._touchSupportSummonPanel(panel, panel.getUserData());
    }
    noteAction();
    log(`  support summon #${pick} of ${panels.length}: ${supporterLabel(records[pick])}`);
    await sleep(CONFIG.walkStepDelayMs);

    watchJoins();
    resetLastJoin();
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

    // Battle, or confirms (element caution), or a refusal caution after the
    // response. Done when the battle is up, or the response landed and nothing
    // is on screen.
    const deadline = Date.now() + CONFIG.confirmWaitMs;
    const seen = new Set();
    while (Date.now() < deadline && !state.abort) {
      await sleep(250);
      if (syncBattleFlag()) break;
      notePopups(seen);
      // Join sent, no answer yet: a second press here would send it again.
      if (lastJoin.battleId != null && !lastJoin.body) continue;
      if (lastJoin.body?.cannot_progress_info) {
        // Its blue_btn navigates back to q_006.
        await settle();
        const ack = pressAckPopup() || pressStartConfirm();
        if (ack) log(`  ok: ${ack}`);
        break;
      }
      const confirmed = pressStartConfirm();
      if (confirmed) {
        lastConfirmPopup = confirmed;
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
    if (!lastJoin.body) {
      return seen.size ? `stuck on popup: ${[...seen].join(', ')}` : 'no join response';
    }
    return 'joined';
  }

  // OK/next while the battle is up, the reward screens, then btn_back_top
  // ("Return to raid quest") or q_006 outright. A battle still live server-side
  // (raid defeat given up on) is only navigated away from: pressing would act
  // in it.
  async function leaveBattleToRaidList(battleId) {
    setPhase(`leaving battle ${battleId}`, true);
    const post = abilityResultFor(battleId)?.post;
    const live = post?.live ?? post?.reloaded === true;
    // The ability script walks out first; only a scene that outstays the grace
    // is pressed for.
    const graceBy = Date.now() + CONFIG.exitGraceMs;
    while (!live && !state.abort && Date.now() < graceBy && syncBattleFlag()) await sleep(500);
    if (!live && syncBattleFlag()) log(`  battle ${battleId} still up after ${CONFIG.exitGraceMs / 1000}s - pressing next/OK`);
    const deadline = Date.now() + CONFIG.leaveBattleMs;
    const used = new Map();
    let reported = false;
    let taps = 0;
    while (!live && Date.now() < deadline && !state.abort
      && used.size <= ADVANCE_ORDER.length) {
      if (!syncBattleFlag()) break;
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        const name = hit.split('/').pop();
        used.set(name, (used.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      } else if (!settled() || screenButtonPending()) {
        // A press is still landing: no tap on top of it.
      } else {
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
      await sleep(CONFIG.stepDelayMs);
    }

    const returned = live ? false : await leaveResultScreen();
    if (state.abort) return false;
    if (!returned && !onRaidList()) {
      setPhase('returning to raid list', true);
      try { await navigateToRaidList(); } catch (err) {
        log(`  back to ${RAID_LIST} failed: ${String(err).slice(0, 120)}`, 'err');
      }
      await waitFor(onRaidList, CONFIG.setupWaitMs);
    }
    await sleep(CONFIG.screenDwellMs);
    return !syncBattleFlag();
  }

  // MVP popup (lone blue_btn), then btn_back_top. Stops at any screen that
  // starts something: btn_blue on setup is "Go to Quest".
  async function leaveResultScreen() {
    const rewardUsed = new Map();
    const deadline = Date.now() + CONFIG.resultScreenWaitMs;
    let presses = 0;
    while (!state.abort && presses < CONFIG.leaveBattlePresses && Date.now() < deadline) {
      if (onRaidList() || onSetupScreen()) return onRaidList();
      const ack = pressAckPopup();
      if (ack) {
        presses += 1;
        log(`  ok: ${ack}`);
        await sleep(CONFIG.stepDelayMs);
        continue;
      }
      if (!syncBattleFlag() && pressWidget('btn_back_top')) {
        presses += 1;
        log('  ok: btn_back_top (return to raid quest)');
        if (await waitFor(onRaidList, CONFIG.setupWaitMs)) return true;
        continue;
      }
      const hit = pressAdvance((name) => (rewardUsed.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        presses += 1;
        const name = hit.split('/').pop();
        rewardUsed.set(name, (rewardUsed.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      }
      await sleep(CONFIG.stepDelayMs);
    }
    return onRaidList();
  }

  // The ability script engages any battle scene with an unseen __instanceId,
  // so navigating hands the fight over. While it holds a raid we left, it is
  // stuck in that hold for up to holdReloadMs and engages nothing else.
  async function waitForBattle(battleId) {
    const startedAt = Date.now();
    let deadline = startedAt + CONFIG.battleTimeoutMs;

    setPhase(`entering battle ${battleId}`, true);
    while (Date.now() < deadline && !state.abort) {
      if (syncBattleFlag() && sameBattle(state.battleId, battleId)) break;
      await sleep(500);
    }
    if (state.abort) return 'aborted';
    if (!sameBattle(state.battleId, battleId)) return 'never-entered';

    if (!abilityInstalled()) {
      setPhase('no fighter in this frame', true);
      return 'unattended';
    }

    setPhase(`fighting battle ${battleId}`, true);
    let engageBy = Date.now() + CONFIG.engageWaitMs;
    let engaged = false;
    let lastNote = 0;
    let goneSince = null;
    let holdLogged = false;
    let busyElsewhereLogged = false;
    let manualNoted = null;
    let abortedSince = null;
    let timerCheckAt = Date.now() + CONFIG.raidTimerCheckMs;
    while (Date.now() < deadline) {
      if (state.abort) return 'aborted';
      slowAbility();

      const st = abilityState();
      const manual = abilityManual(st, battleId);
      if (manual) {
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (manualNoted !== manual) {
          log(`  ability script ${manual} on battle ${battleId}`
            + ' - waiting for you to finish it (or Resume / pick a mode)');
        }
      } else if (manualNoted) {
        log(`  ability script has battle ${battleId} again`);
      }
      manualNoted = manual;

      const mine = st && sameBattle(st.lastBattleId, battleId);
      if (!engaged && mine) {
        engaged = true;
        log(`  ability script engaged battle ${battleId}`);
      }
      // Still holding an earlier raid: it can't engage until that hold wakes.
      if (!engaged && st?.status === 'holding' && !mine) {
        engageBy = Math.max(engageBy, Date.now() + CONFIG.engageWaitMs);
        if (!busyElsewhereLogged) {
          busyElsewhereLogged = true;
          log(`  ability script still holding battle ${st.lastBattleId} - waiting for it to let go`);
        }
      }
      if (!engaged && !manual && Date.now() > engageBy) {
        log(`  ability script never engaged battle ${battleId}`
          + ` (status ${st?.status ?? 'none'}, on ${st?.lastBattleId ?? 'nothing'})`, 'err');
        return 'not-engaged';
      }

      const holding = mine && st.status === 'holding';
      if (holding) {
        if (CONFIG.leaveOnHold) {
          log(`  party down in battle ${battleId} - leaving it joined, back to the raid list`);
          setPhase('returning to raid list', true);
          try { await navigateToRaidList(); } catch (_) { /* next tick retries */ }
          await waitFor(onRaidList, CONFIG.setupWaitMs);
          syncBattleFlag();
          return 'held-left';
        }
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (!holdLogged) {
          holdLogged = true;
          log(`  party down in battle ${battleId} - staying until the raid ends`);
        }
      }

      let outcome = manual ? null : battleOutcome(battleId);
      if (outcome === 'aborted') {
        abortedSince = abortedSince ?? Date.now();
        if (Date.now() - abortedSince < CONFIG.abortedGraceMs) outcome = null;
      } else {
        abortedSince = null;
      }
      if (outcome) {
        log(`  battle ${battleId} finished: ${outcome}`);
        state.fought += 1;
        await leaveBattleToRaidList(battleId);
        return outcome;
      }
      if (!syncBattleFlag() || !sameBattle(state.battleId, battleId)) {
        goneSince = goneSince ?? Date.now();
        if (Date.now() - goneSince >= CONFIG.leftGraceMs) return 'left';
      } else {
        goneSince = null;
      }

      // Expired: navigate only, as for a hold left behind.
      if (Date.now() >= timerCheckAt) {
        timerCheckAt = Date.now() + CONFIG.raidTimerCheckMs;
        let secs = null;
        try { secs = await raidSecondsLeft(battleId); } catch (_) { /* next check */ }
        if (secs != null && secs < CONFIG.raidLeaveBelowS) {
          log(`  raid timer of battle ${battleId} at ${Math.max(0, Math.round(secs))}s - back to the raid list`);
          setPhase('returning to raid list', true);
          try { await navigateToRaidList(); } catch (_) { /* next tick retries */ }
          await waitFor(onRaidList, CONFIG.setupWaitMs);
          syncBattleFlag();
          return 'expired';
        }
      }

      if (Date.now() - lastNote > CONFIG.fightNoteMs) {
        lastNote = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        setPhase(holding
          ? `holding battle ${battleId} for the raid to end (${secs}s, ${st?.holding?.reloads ?? 0} reloads)`
          : manual
            ? `battle ${battleId}: ability script ${manual}, waiting for you (${secs}s)`
            : `fighting battle ${battleId} (${secs}s)`, true);
      }
      await sleep(1000);
    }
    syncBattleFlag();
    return 'timeout';
  }

  // ---------------------------------------------------------------- driver --

  const account = { rank: null, playerId: null, partyIds: [] };

  async function loadAccount() {
    try {
      const [acct, parties] = await Promise.all([me(), partyList()]);
      account.rank = acct?.rank ?? acct?.player_info?.rank ?? null;
      account.playerId = acct?.a_player_id ?? acct?.player_info?.a_player_id ?? null;
      account.partyIds = parties || [];
    } catch (err) {
      log(`could not read account info (${String(err).slice(0, 100)})`, 'err');
    }
    els.rank.textContent = account.rank ?? '--';
  }

  async function refresh() {
    syncBattleFlag();
    // The ability script may install after this one.
    checkWarning();
    const pts = await questPoints();
    els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    els.bp.textContent = `${pts.bp ?? '--'}/${pts.max_bp ?? '--'}`;

    let entries = [];
    try {
      entries = entriesOf(await raidRequests());
      state.apiList = true;
      noteQuests(entries);
    } catch (err) {
      if (state.apiList !== false) {
        log(`raid list API unavailable (${String(err).slice(0, 100)}); using the drawn rows`, 'err');
      }
      state.apiList = false;
    }

    let info = null;
    try { info = await joinInfo(); } catch (_) { info = null; }
    state.maxJoin = info?.max ?? null;
    // In flight per the server; the list's is_joined rows if it won't say.
    state.inFlight = info?.count ?? entries.filter((e) => e.is_joined).length;
    if (state.apiList === false && info?.count == null && onRaidList()) {
      state.inFlight = raidRows().filter((r) => r.record.is_joined).length;
    }
    state.listed = entries.length;

    state.unclaimed = info?.unclaimed ?? 0;

    const serverMax = state.maxJoin ?? CONFIG.fallbackMaxRaids;
    const cap = CONFIG.maxConcurrentRaids == null
      ? serverMax : Math.min(CONFIG.maxConcurrentRaids, serverMax);
    const used = state.inFlight + state.unclaimed;
    const joinable = joinableEntries(entries, account.rank, pts.bp);
    const target = used < cap ? pickTarget(joinable, state.inFlight) : null;

    els.flight.textContent = `${state.inFlight}${state.unclaimed ? `+${state.unclaimed}` : ''}/${cap}`;
    renderRows(entries, joinable, target, pts.bp);
    return { points: pts, entries, joinable, target, cap, used };
  }

  const STUCK = ['unattended', 'timeout', 'never-entered', 'not-engaged', 'stalled', 'error'];

  // One pass of raid.py's priority chain; returns the wait before the next.
  async function tick(budget) {
    // raid.py: in_battle.png outranks everything.
    if (syncBattleFlag()) {
      const id = state.battleId;
      log(`in battle ${id}`);
      return await afterBattle(id, await waitForBattle(id));
    }
    // A result screen left over from a battle walked out of by hand.
    if (onResultScreen()) {
      log('on a result screen - leaving it');
      if (!await leaveResultScreen() && !onRaidList()) await navigateToRaidList();
      return CONFIG.stepDelayMs;
    }
    if (state.drain) {
      log("stopping: the hoster's raid is over");
      stop();
      return 0;
    }

    // raid.py: unconfirmed.png + batch_check.png. Frees slots, and
    // _touchRaidPanel refuses while one is pending.
    if (await claimPendingResults()) return CONFIG.stepDelayMs;

    const { target, cap, used } = await refresh();

    if (used >= cap) {
      setPhase(state.unclaimed
        ? `${state.inFlight} in flight + ${state.unclaimed} unclaimed, retrying the claim`
        : `${state.inFlight} raids in flight, waiting for one to end`);
      return CONFIG.listIdleMs;
    }
    // Without the API list the drawn rows decide, positionally.
    if (!target && (state.apiList !== false || !CONFIG.useScreens)) {
      setPhase(`${state.listed} listed, none joinable`);
      return CONFIG.listIdleMs;
    }

    if (target) {
      const hp = target.enemy_max ? (100 * target.enemy_hp / target.enemy_max).toFixed(1) : '?';
      log(`target: Lv${target.enemy_level ?? '?'} ${target.enemy_name ?? '?'}`
        + ` battle=${target.a_battle_id} bp=${target.battle_bp ?? '?'} hp=${hp}%`
        + ` left=${target.time_left ?? '?'}`
        + (priorityOf(target) ? ` (priority ${priorityOf(target)})` : ''));
      const bp = await ensureBp(target.battle_bp ?? 0, budget);
      if (target.battle_bp != null && bp < target.battle_bp) {
        setPhase(`BP ${bp} < ${target.battle_bp}, waiting`);
        return CONFIG.listIdleMs;
      }
    }

    if (CONFIG.useScreens) {
      setPhase(target
        ? `joining Lv${target.enemy_level ?? '?'} ${target.enemy_name ?? target.a_battle_id}`
        : `joining row #${state.inFlight}`, true);
      const outcome = await joinViaScreens(target, state.inFlight);
      const ok = outcome === 'joined' || outcome === 'in-battle';
      log(`  join: ${outcome}${lastConfirmPopup ? ` (via ${lastConfirmPopup})` : ''}`, ok ? 'ok' : 'err');
      if (!ok) {
        if (outcome === 'refused: unconfirmed results') await claimPendingResults();
        if (outcome !== 'already-joined' && !onRaidList() && !syncBattleFlag()) {
          await navigateToRaidList();
          await waitFor(onRaidList, CONFIG.setupWaitMs);
        }
        return outcome === 'aborted' ? 0 : CONFIG.listIdleMs;
      }
      state.joined += 1;
      els.joined.textContent = state.joined;
      // The client navigates itself; take whichever battle it lands in.
      const want = target?.a_battle_id ?? lastJoin.battleId;
      await waitFor(() => syncBattleFlag(), CONFIG.battleAppearMs);
      if (!state.inBattle) {
        log(`  joined but no battle appeared (wanted ${want ?? '?'})`, 'err');
        return await afterBattle(want, 'never-entered');
      }
      if (want != null && !sameBattle(state.battleId, want)) {
        log(`  joined ${want}, scene is ${state.battleId} - taking it`);
      }
      const id = state.battleId;
      return await afterBattle(id, await waitForBattle(id));
    }

    // Direct API: party and summon supplied here.
    setPhase(`joining ${target.enemy_name ?? target.a_battle_id} (API)`, true);
    const episode = (target.episodes || [{}])[0];
    const element = episode?.previous_support_summon_element_type ?? target.recommended_element_type;
    const p = joinParams(target, await supporters(element), account.partyIds);
    let wanted = null;
    try { wanted = await partyForEntry(target); } catch (err) {
      log(`  party lookup failed: ${String(err).slice(0, 80)}`, 'err');
    }
    if (wanted) {
      log(`  party ${wanted.label} (${wanted.key})`);
      p.partyId = wanted.id;
    }
    if (!p.battleId || p.summonId == null || p.partyId == null) {
      log(`  incomplete join params ${JSON.stringify(p)}, skipping`, 'err');
      return CONFIG.listIdleMs;
    }
    await selectParty(p.partyId);
    await nap(CONFIG.stepDelayMs);
    const res = await joinBattle(p.battleId, p.summonId, p.partyId, p.questType, p.elementType);
    if (res?.cannot_progress_info) {
      log(`  refused: ${res.cannot_progress_info.type}`, 'err');
      return CONFIG.listIdleMs;
    }
    state.joined += 1;
    els.joined.textContent = state.joined;
    log(`joined battle ${p.battleId} (party ${p.partyId}, summon ${p.summonId})`, 'ok');
    await nap(CONFIG.stepDelayMs);
    navigateToBattle(target, p.battleId);
    return await afterBattle(p.battleId, await waitForBattle(p.battleId));
  }

  async function afterBattle(battleId, outcome) {
    const stuck = STUCK.includes(outcome);
    log(`  battle ${battleId}: ${outcome}`, outcome === 'win' ? 'ok' : (stuck ? 'err' : ''));
    if (outcome === 'aborted' && state.abort) return 0;
    state.stuck = stuck ? state.stuck + 1 : 0;
    if (outcome === 'unattended') {
      stop('no ability script in this frame - nothing would fight the joined raids');
      return 0;
    }
    if (state.stuck >= CONFIG.maxStuckInARow) {
      stop(`${state.stuck} battles in a row never finished (last: ${outcome})`);
      return 0;
    }
    if (stuck && !onRaidList()) {
      // Possibly live: navigate only.
      try { await navigateToRaidList(); } catch (_) { /* next tick */ }
      await waitFor(onRaidList, CONFIG.setupWaitMs);
    }
    await claimPendingResults();
    return CONFIG.stepDelayMs;
  }

  // ------------------------------------------------------- error recovery --

  // The client's HttpConnection: 401/440 opens "Session error / Connection
  // failed. Go to the top page.", sets componentCache aborted_connection and
  // leaves every later request unanswered; its OK posts "reload". 408 opens "A
  // server error occured. Please try to connect again."; OK retries (twice,
  // then reloads). Unhandled, a run froze on either.
  const ERROR_TEXT = /session error|connection failed|server error occur/i;
  const errorPopup = () =>
    visiblePopupNodes().find((p) => ERROR_TEXT.test(nodeTexts(p).join(' ')));
  const connectionAborted = () => {
    try { return !!kh.createInstance('componentCache').get('aborted_connection'); } catch (_) { return false; }
  };
  // The client's own reload (a fresh session through the parent page);
  // location.reload() if that isn't there.
  let reloading = false;
  const reloadGame = (why) => {
    reloading = true;
    log(`reloading the game: ${why}`, 'err');
    try { kh.postMessage('reload'); } catch (_) { location.reload(); }
    setTimeout(() => location.reload(), 15000);
  };

  let errorPressedAt = 0;
  let abortedAt = null;
  // On a timer beside the loop: the loop itself may be stuck on a request.
  function watchErrors() {
    if (!state.running && !store.get(RUN_KEY)) return;
    const popup = errorPopup();
    if (popup) {
      if (Date.now() - errorPressedAt < CONFIG.repressMs) return;
      errorPressedAt = Date.now();
      log(`error popup: "${nodeTexts(popup).join(' ').slice(0, 90)}" - pressing its OK`, 'err');
      const ok = ['blue_btn', 'btn_ok', 'btn_blue'].map((n) => findVisibleWidget(n, popup)).find(Boolean);
      if (!ok || !rawPress(ok)) reloadGame('error popup without a button');
      return;
    }
    if (!connectionAborted()) { abortedAt = null; return; }
    abortedAt = abortedAt ?? Date.now();
    if (Date.now() - abortedAt > CONFIG.repressMs) {
      abortedAt = Date.now();
      reloadGame('connection aborted, no popup');
    }
  }

  // Kept while running; a stop by hand or with a reason clears it.
  const RUN_KEY = 'khRaid.running';

  async function runLoop() {
    await loadAccount();
    const budget = { left: CONFIG.refillBp ? CONFIG.maxRefillsPerRun : 0 };
    while (state.running && !state.abort) {
      let wait = CONFIG.pollMs;
      slowAbility();
      try {
        try { watchRouter(); } catch (_) { /* re-armed next tick */ }
        wait = (await tick(budget)) ?? CONFIG.pollMs;
        state.errors = 0;
      } catch (err) {
        state.errors += 1;
        log(`${String(err).slice(0, 160)} (${state.errors})`, 'err');
        if (CONFIG.reloadOnError && state.errors >= CONFIG.errorsBeforeReload) {
          reloadGame(`${state.errors} failures in a row`);
          return;
        }
        wait = CONFIG.listIdleMs;
      }
      if (!state.running || state.abort) break;
      await nap(wait);
    }
  }

  // byHost: the hoster's leech-on-defeat. No RUN_KEY, so a reload ends it.
  async function start({ byHost = false } = {}) {
    if (state.running) return;
    if (!apiReady()) {
      log('game not ready in this frame', 'err');
      return;
    }
    if (byHost) log('started by the raid hoster');
    else store.set(RUN_KEY, '1');
    state.byHost = byHost;
    state.drain = false;
    planned.clear();
    state.running = true;
    state.abort = false;
    state.errors = 0;
    state.stuck = 0;
    els.go.textContent = 'Stop';
    els.go.classList.add('stop');
    els.dot.classList.add('on');
    try {
      await runLoop();
    } catch (err) {
      log(String(err).slice(0, 200), 'err');
    } finally {
      // Kept only to resume after a reload, or after an error popup / dead
      // connection that the watchdog reloads.
      if (!reloading && !errorPopup() && !connectionAborted()) store.del(RUN_KEY);
      restoreAbility();
      state.running = false;
      state.abort = false;
      state.byHost = false;
      state.drain = false;
      els.go.textContent = 'Start Running';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      setPhase('idle');
    }
  }

  function stop(reason) {
    if (!state.running) return;
    state.abort = true;
    store.del(RUN_KEY);
    log(reason ? `stopping: ${reason}` : 'stopping after the current step...', reason ? 'err' : '');
  }

  // Finish the battle in progress, then stop before the next join.
  function stopWhenIdle() {
    if (!state.running) return;
    state.drain = true;
    log('will stop after the current battle');
  }

  // -------------------------------------------------------------------- UI --

  // Same look as the ability script's panel.
  const css = `
    #kh-raid { position: fixed; top: 8px; right: 8px; z-index: 2147483647; width: 400px;
      max-height: 92vh; display: flex; flex-direction: column; background: rgba(0,0,0,.88);
      color: #ddd; font: 11px/1.35 Consolas, monospace; border: 1px solid #555;
      border-radius: 4px; }
    #kh-raid * { box-sizing: border-box; }
    #kh-raid button { background: #444; color: #ddd; border: 1px solid #666;
      border-radius: 3px; padding: 1px 7px; cursor: pointer; font: inherit; }
    #kh-raid button:hover { filter: brightness(1.2); }
    #kh-raid input, #kh-raid select { background: #111; color: #eee; border: 1px solid #555;
      font: inherit; }
    #kh-raid .hd { display: flex; gap: 4px; align-items: center; padding: 3px 6px;
      background: #222; user-select: none; cursor: move; touch-action: none; }
    #kh-raid .hd .title { flex: 1; }
    #kh-raid .dot { width: 7px; height: 7px; border-radius: 50%; background: #555; }
    #kh-raid .dot.on { background: #2a6; }
    #kh-raid .dot.busy { background: #e93; }
    #kh-raid .bd { display: flex; flex-direction: column; gap: 4px; padding: 4px 6px;
      min-height: 0; overflow: auto; }
    #kh-raid.collapsed .bd { display: none; }
    #kh-raid .pts, #kh-raid .stats { display: flex; gap: 10px; align-items: center; color: #aaa; }
    #kh-raid .pts b, #kh-raid .stats b { color: #eee; font-weight: normal; }
    #kh-raid .battle { margin-left: auto; padding: 0 5px; border: 1px solid #555;
      border-radius: 3px; color: #888; }
    #kh-raid .battle.on { color: #9f9; border-color: #2a6; }
    #kh-raid .phase { color: #9f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #kh-raid .rows { max-height: 150px; overflow-y: auto; border-top: 1px solid #333;
      border-bottom: 1px solid #333; }
    #kh-raid .row { display: flex; align-items: center; gap: 7px; padding: 1px 0; }
    #kh-raid .nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ddd; }
    #kh-raid .meta { white-space: nowrap; color: #888; }
    #kh-raid .tag { color: #aaa; }
    #kh-raid .tag.pick { color: #9cf; }
    #kh-raid .tag.in { color: #9f9; }
    #kh-raid .tag.skip { color: #f77; }
    #kh-raid label.opt { display: flex; align-items: center; gap: 6px; color: #aaa; cursor: pointer; }
    #kh-raid .btns { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    #kh-raid button.go { background: #2a6; }
    #kh-raid button.go.stop { background: #a33; }
    #kh-raid .warn { color: #f77; }
    #kh-raid .log { min-height: 60px; max-height: 25vh; overflow: auto; color: #9cf;
      border-top: 1px solid #444; padding-top: 4px; user-select: text; }
    #kh-raid .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-raid .log .err { color: #f77; }
    #kh-raid .log .ok { color: #9f9; }
    #kh-raid details.prio summary { color: #aaa; cursor: pointer; }
    #kh-raid .prio-list select { width: 100%; margin: 1px 0; }
  `;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };

  // Read live by slowAbility's getter: a change applies at the next delay.
  const DELAY_KEY = 'khRaid.abilityDelay';
  function loadDelay() {
    try {
      const saved = JSON.parse(store.get(DELAY_KEY) || 'null');
      if (saved && Number.isFinite(saved.min) && Number.isFinite(saved.max)
          && saved.min >= 0 && saved.max >= saved.min) {
        CONFIG.abilityDelayMinMs = saved.min;
        CONFIG.abilityDelayMaxMs = saved.max;
      }
    } catch (_) { /* defaults */ }
  }
  function saveDelay() {
    const min = Math.round(Number(els.dmin.value) * 1000);
    const max = Math.round(Number(els.dmax.value) * 1000);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max < min) {
      els.dmin.value = CONFIG.abilityDelayMinMs / 1000;
      els.dmax.value = CONFIG.abilityDelayMaxMs / 1000;
      log('ability delay: need 0 <= min <= max', 'err');
      return;
    }
    CONFIG.abilityDelayMinMs = min;
    CONFIG.abilityDelayMaxMs = max;
    store.set(DELAY_KEY, JSON.stringify({ min, max }));
    log(`ability delay: random ${min / 1000}-${max / 1000}s`);
  }

  // As the ability script's panel: drag by the header (pointer capture keeps
  // moves coming when the cursor outruns it), double-click to go back to the
  // corner. Kept across loads and fully on screen; touching the bottom edge pins
  // the panel there, so expanding it opens upwards instead of off the frame.
  const POS_KEY = 'khRaid.panelPos';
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
    // Collapse, expand and a growing log all land here.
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
    root.id = 'kh-raid';
    root.innerHTML = `
      <div class="hd" title="Kéo để di chuyển, double-click để về góc phải">
        <span class="dot"></span><span class="title">Raid Runner</span><button class="min">–</button>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> BP <b class="bp">--</b>
          Rank <b class="rank">--</b><span class="battle">not in battle</span></div>
        <div class="stats">in flight <b class="flight">--</b>
          joined <b class="joined">0</b> claimed <b class="conf">0</b></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt"><input type="checkbox" class="screens" checked>
          Walk the real screens (game picks party &amp; summon)</label>
        <label class="opt"><input type="checkbox" class="hold" checked>
          Party wiped: leave the raid and join the next</label>
        <label class="opt"><input type="checkbox" class="weakest">
          Join the weakest raid instead of row #(in flight)</label>
        <details class="prio"><summary>Raid priority</summary><div class="prio-list"></div></details>
        <label class="opt">Ability delay (s): min <input type="number" class="dmin"
          min="0" step="0.1" style="width:52px"> max <input type="number" class="dmax"
          min="0" step="0.1" style="width:52px"></label>
        <div class="btns"><button class="go">Start Running</button>
          <button class="confirm">Claim results</button>
          <button class="leave">Leave battle -&gt; raid list</button>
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
      rank: root.querySelector('.rank'),
      battle: root.querySelector('.battle'),
      flight: root.querySelector('.flight'),
      joined: root.querySelector('.joined'),
      conf: root.querySelector('.conf'),
      phase: root.querySelector('.phase'),
      rows: root.querySelector('.rows'),
      screens: root.querySelector('.screens'),
      hold: root.querySelector('.hold'),
      weakest: root.querySelector('.weakest'),
      prio: root.querySelector('.prio'),
      prioSummary: root.querySelector('.prio summary'),
      prioList: root.querySelector('.prio-list'),
      dmin: root.querySelector('.dmin'),
      dmax: root.querySelector('.dmax'),
      go: root.querySelector('.go'),
      confirm: root.querySelector('.confirm'),
      leave: root.querySelector('.leave'),
      copy: root.querySelector('.copy'),
      warn: root.querySelector('.warn'),
      log: root.querySelector('.log')
    });

    const toggle = root.querySelector('.min');
    toggle.onclick = () => {
      toggle.textContent = root.classList.toggle('collapsed') ? '+' : '–';
    };
    // Keep panel keystrokes away from the game.
    ['keydown', 'keyup', 'keypress'].forEach((type) =>
      root.addEventListener(type, (event) => event.stopPropagation()));
    makePlaceable(root, root.querySelector('.hd'));
    els.go.onclick = () => (state.running ? stop() : start());
    els.confirm.onclick = () => claimPendingResults()
      .then(() => { els.conf.textContent = state.confirmed; })
      .catch((e) => log(String(e).slice(0, 160), 'err'));
    // For a battle that finished while nothing was running.
    els.leave.onclick = () => (onResultScreen() ? leaveResultScreen()
      : leaveBattleToRaidList(currentBattleId()));
    els.copy.onclick = copyLog;
    els.screens.checked = CONFIG.useScreens;
    els.screens.onchange = () => { CONFIG.useScreens = els.screens.checked; };
    els.hold.checked = CONFIG.leaveOnHold;
    els.hold.onchange = () => { CONFIG.leaveOnHold = els.hold.checked; };
    els.weakest.checked = CONFIG.pick === 'weakest';
    els.weakest.onchange = () => { CONFIG.pick = els.weakest.checked ? 'weakest' : 'positional'; };
    els.prio.addEventListener('toggle', () => { if (els.prio.open) loadPriorityQuests(); });
    renderPriority();
    loadDelay();
    els.dmin.value = CONFIG.abilityDelayMinMs / 1000;
    els.dmax.value = CONFIG.abilityDelayMaxMs / 1000;
    els.dmin.onchange = els.dmax.onchange = saveDelay;

    // raid.py's space/esc belong to the game in a browser.
    window.addEventListener('keydown', (e) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      if (e.code === 'KeyX') { e.preventDefault(); stop(); }
      if (e.code === 'Space') { e.preventDefault(); if (state.running) stop(); else start(); }
    }, true);
  }

  // Raid quests by element tab, as /a_quests?type=raid keys them (4 dark,
  // 5 light, 8 phantom; 6 untabbed leftovers skipped).
  const ELEMENT_NAMES = { 0: 'fire', 1: 'water', 2: 'wind', 3: 'thunder', 4: 'dark', 5: 'light', 8: 'phantom' };
  let priorityQuests = [];
  async function loadPriorityQuests() {
    let payload = null;
    try { payload = await raidQuests(); } catch (err) {
      log(`raid quest list unavailable: ${String(err).slice(0, 100)}`, 'err');
      return;
    }
    const lists = payload?.raid_quest_lists || {};
    if (!Object.keys(lists).length) log('raid quest list came back empty', 'err');
    priorityQuests = Object.keys(lists)
      .filter((key) => ELEMENT_NAMES[Number(key)] !== undefined)
      .flatMap((key) => (lists[key]?.data || [])
        .filter((q) => q && q.quest_id != null)
        .map((q) => {
          const lv = q.raid_info?.enemy_level;
          const level = lv != null ? `Lv${lv}` : `rank ${q.limit_info?.rank ?? '?'}`;
          const group = `${level}${q.difficulty ? ` ${q.difficulty}` : ''}${q.is_highraid ? ' high' : ''}`;
          return {
            id: String(q.quest_id),
            group,
            high: q.is_highraid === true,
            n: Number(lv ?? q.limit_info?.rank) || 0,
            label: `${ELEMENT_NAMES[Number(key)]} ${q.raid_info?.enemy_name || q.title || `quest ${q.quest_id}`}`
          };
        }));
    renderPriority();
  }

  function renderPriority() {
    // Only an open dropdown; the summary takes focus when the box is opened.
    if (!els.prioList || els.prioList.contains(document.activeElement)) return;
    const prio = readPriority();
    const groups = new Map();
    priorityQuests.slice()
      .sort((a, b) => (a.high - b.high) || (b.n - a.n))
      .forEach((q) => {
        if (!groups.has(q.group)) groups.set(q.group, []);
        groups.get(q.group).push(q);
      });
    const nameOf = (id) => {
      const q = priorityQuests.find((x) => x.id === id);
      return q ? `${q.group} ${q.label}` : `quest ${id}`;
    };
    const picks = [];
    for (let slot = 0; slot < PRIORITY_SLOTS; slot += 1) {
      const current = prio[slot] || '';
      const pick = document.createElement('select');
      const add = (val, text, parent = pick) => {
        const option = document.createElement('option');
        option.value = val;
        option.textContent = text;
        parent.appendChild(option);
      };
      add('', `${slot + 1}. --`);
      for (const [label, quests] of groups) {
        const og = document.createElement('optgroup');
        og.label = label;
        quests.forEach((q) => add(q.id, `${slot + 1}. ${q.group} ${q.label}`, og));
        pick.appendChild(og);
      }
      if (current && !priorityQuests.some((q) => q.id === current)) add(current, `${slot + 1}. ${nameOf(current)}`);
      pick.value = current;
      pick.onchange = () => {
        const next = Array.from({ length: PRIORITY_SLOTS }, (_, i) => prio[i] || '');
        next[slot] = pick.value;
        // A raid sits in one slot only; the slots close up.
        const out = next.filter((v, i) => v && next.indexOf(v) === i);
        store.set(PRIORITY_KEY, JSON.stringify(out));
        log(`raid priority: ${out.length ? out.map((v, i) => `${i + 1}. ${nameOf(v)}`).join(', ') : 'off'}`);
        pick.blur();
        renderPriority();
      };
      picks.push(pick);
    }
    els.prioList.replaceChildren(...picks);
    els.prioSummary.textContent = `Raid priority (${prio.length ? `${prio.length} set` : 'off'}, else list order)`;
  }

  function checkWarning() {
    if (!els.warn) return;
    if (!abilityInstalled()) {
      els.warn.textContent = 'Ability script not detected - a run stops at the first '
        + 'joined battle, since nothing would fight it.';
      els.warn.style.display = '';
    } else if (abilityState()?.mode === 'off') {
      els.warn.textContent = 'Ability script is Off - each joined battle waits for you '
        + 'to play it by hand.';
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

  // Nested cross-origin iframe: navigator.clipboard is often refused,
  // execCommand('copy') works from a click; failing both, select the log.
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
    if (!ok) {
      const range = document.createRange();
      range.selectNodeContents(els.log);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    els.copy.textContent = ok ? `Copied ${els.log.children.length} lines` : 'Selected - press Ctrl+C';
    setTimeout(() => { els.copy.textContent = 'Copy log'; }, 2000);
  }

  function renderRows(entries, joinable, target, myBp) {
    els.conf.textContent = state.confirmed;
    els.joined.textContent = state.joined;
    els.rows.innerHTML = '';
    const joinableIds = new Set(joinable.map((e) => e.a_battle_id));
    for (const e of entries.slice(0, 12)) {
      const hp = e.enemy_max ? `${(100 * e.enemy_hp / e.enemy_max).toFixed(0)}%` : '--';
      const isTarget = target && e.a_battle_id === target.a_battle_id;
      const open = joinableIds.has(e.a_battle_id);
      const why = e.is_own_raid ? 'own'
        : (account.rank != null && e.require_rank > account.rank) ? `rank ${e.require_rank}`
          : !canPayBp(e, myBp) ? 'BP' : 'skip';
      const cls = e.is_joined ? 'in' : (isTarget ? 'pick' : (open ? '' : 'skip'));
      const label = e.is_joined ? 'joined' : (isTarget ? 'next' : (open ? 'open' : why));
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = `
        <span class="nm"></span>
        <span class="meta">${hp} &middot; ${e.battle_bp ?? '?'}BP</span>
        <span class="tag ${cls}">${label}</span>`;
      div.querySelector('.nm').textContent =
        `Lv${e.enemy_level ?? '?'} ${e.enemy_name ?? e.a_battle_id}`;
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
    for (let i = 0; i < 120; i += 1) {
      if (typeof kh !== 'undefined' && typeof kh.createInstance === 'function'
          && typeof cc !== 'undefined' && document.body) break;
      await sleep(1000);
    }
    if (!document.body) return;
    buildUI();
    checkWarning();
    // kh.createInstance exists before the api classes are registered.
    setPhase('waiting for the game to load');
    // A reload lands on top_001; its Start (touch-enabled once the intro has
    // played) navigates to mypage, where the api classes appear.
    const resuming = CONFIG.resumeAfterReload && !!store.get(RUN_KEY);
    let startPressedAt = 0;
    while (!apiReady()) {
      const gameStart = findVisibleWidget('top_btn_gamestart_mouse_over')
        || findVisibleWidget('top_btn_gamestart');
      if (resuming && gameStart && gameStart.isTouchEnabled?.() !== false
          && Date.now() - startPressedAt > CONFIG.repressMs && rawPress(gameStart)) {
        startPressedAt = Date.now();
        log('resuming: pressed Start Game');
      }
      await sleep(2000);
    }
    setPhase('idle');
    try { watchRouter(); } catch (_) { /* re-armed every tick */ }
    setInterval(() => { try { watchErrors(); } catch (_) { /* next round */ } }, 2000);

    window.khRaid = {
      start, stop, stopWhenIdle, refresh, CONFIG, state,
      raidRequests, joinInfo, unverifiedResults, claimPendingResults, joinBattle,
      questPoints, supporters, partyList, me, entriesOf, joinableEntries,
      pickTarget, joinParams, ensureBp, planFor, noteBoss, partyForEntry,
      joinViaScreens, joinFromSetupScreen, raidRows, listRows, openRaidList, showRegularTab,
      supporterPanels, onSetupScreen, onRaidList, onResultScreen, pressStartConfirm,
      inspectScene, dumpPopups, waitForBattle, raidSecondsLeft, leaveBattleToRaidList,
      leaveResultScreen,
      navigateToRaidList, navigateToBattle, syncBattleFlag, battleOutcome, abilityState,
      pressAdvance, pressAckPopup, pressWidget, findVisibleWidget, visiblePopupNodes,
      popupButtons, clickCanvas,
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
    await loadPriorityQuests();
    if (resuming) {
      log('resuming the run that was going before the reload');
      start();
    }
  })();
})();
