// ==UserScript==
// @name         Kamihime Raid Hoster (iOS)
// @namespace    local.kamihime.tools
// @version      1.21.0
// @description  Hosts every available raid per element by driving the real screens, letting the game supply its remembered party and summon.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/top/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/top/app.html*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

// Built from kamihime_host.user.js 1.21.0 by
// tools/build_userscripts_ios.py for Safari + Userscripts on the SP client.
// Edit the source and rebuild; changes made here are overwritten.

(() => {
  'use strict';

  if (window.__khHosterInstalled) return;
  window.__khHosterInstalled = true;

  // A reload lands on components-sp/top/app.html, its own page. When a run is
  // to resume, press Start Game there (touch-enabled once the intro has
  // played; it goes on to game/app.html) and do nothing else.
  if (location.pathname.includes('/components-sp/top/')) {
    let resume = null;
    try { resume = localStorage.getItem('khHost.running'); } catch (_) { resume = null; }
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
      console.info('[raid hoster] resuming: pressed Start Game');
    }, 2000);
    return;
  }

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // Slice of each element's raid list:
    //   'all'    every hostable raid, hardest first, minus the top
    //            `difficultyOffset` outside maxDifficultyElements (default)
    //   'bulk'   the four lowest raids, startable in bulk across elements
    //   'single' one raid per element (host.py)
    tier: 'all',
    // Bulk tier: required rank <= this (Ragnarok 80, Ultimate 50, Expert 30,
    // Standard 15). Above it raids are item-gated and start one element at a
    // time; phantom has no bulk tier.
    bulkMaxRank: 80,
    // 'bulk' only: which bulk raid, hardest first. 0 = lower Ragnarok.
    bulkOffset: 0,
    // 'lowest-first' (host.py: easiest left, clear, repeat) or 'hardest-first'.
    order: 'lowest-first',
    // Elements that keep their hardest raid; elsewhere the top
    // `difficultyOffset` are skipped. Moot at offset 0. host.py = [] with
    // offset 1.
    maxDifficultyElements: ['light', 'wind', 'phantom'],
    difficultyOffset: 0,
    // Dodging the top left nothing: false skips the element, true hosts the top
    // anyway (defeating the dodge for one-raid elements).
    hostTopIfOnlyOption: false,
    // Raids flagged is_highraid in /a_quests: each start spends a Demon Pillar.
    // false leaves them out of every pick and count. The panel's checkbox sets
    // it and keeps it (HIGHRAID_KEY).
    includeHighraid: false,
    // Per Start Hosting. Elements in tab order, each drained before the next.
    maxHostsPerRun: 40,
    // Real screens (raid list -> setup -> battle) rather than the start API, so
    // the game restores the last party and support summon.
    useScreens: true,
    // Cosmetic only.
    screenDwellMs: 1400,
    // A widget pressed while its popup animates in swallows the touch.
    stepDelayMs: 900,
    // The whole confirm chain: start check, then attribute-resistance caution.
    confirmWaitMs: 15000,
    // On top of stepDelayMs, to slow the walk without retuning popup timings.
    walkStepDelayMs: 600,
    // After the element tab on q_011, before the raid is opened.
    tabDelayMs: 800,
    // Must exceed the confirm chain plus a scene build, or the run falls back
    // to q_002 and loses the bulk-raid setup.
    setupWaitMs: 20000,
    // Past this after "Item used" with no setup screen, start again.
    restartAfterRefillMs: 5000,
    // Drive q_011 like a player: this raises the bulk-raid confirmation.
    useRaidListPath: true,
    enterBattle: true,
    // Paused while the ability script reports 'holding' (own cap: holdMaxMs).
    battleTimeoutMs: 12 * 60 * 1000,
    // Wiped party: the hoster sends the help request instead of the ability
    // script (its supportRequestOnDefeat is off while hosting). Friends and
    // everyone this long after the raid opened (raidDurationS - time_left).
    // Raids last 2 h since the 2026-11 patch.
    supportOnDefeat: true,
    raidDurationS: 120 * 60,
    supportFriendsAfterS: 5 * 60,
    supportAllAfterS: 10 * 60,
    supportCheckMs: 30000,
    // Wiped party with the Leecher in this frame: help request to everyone,
    // leave the battle, run the Leecher until our raid is over (checked every
    // leechCheckMs), let it finish its fight (cap leechDrainMs), host on.
    leechOnDefeat: true,
    leechCheckMs: 30000,
    leechDrainMs: 15 * 60 * 1000,
    // Confirm chain plus battle build can exceed 15s.
    battleAppearMs: 45000,
    // A reload swaps the scene out, so one miss isn't a departure.
    leftGraceMs: 4000,
    // The ability script polls every second; past this it isn't coming.
    engageWaitMs: 45000,
    // A Script/Auto switch or a reload aborts and the next poll (1.1s)
    // re-enters, so a short 'aborted' is a hand-over, not an ending.
    abortedGraceMs: 8000,
    // So a long battle doesn't look like a hang.
    fightNoteMs: 15000,
    // The client's chain: next/OK -> next_state -> result -> reward screens.
    // Nothing is claimed until the OKs land. The reward screens sit outside the
    // battle scene; after them the raid list is navigated to outright.
    leaveBattleMs: 90000,
    leaveBattlePresses: 10,
    // MVP popup, then "Return to raid quest"; else navigate to q_011.
    resultScreenWaitMs: 20000,
    maxPressesPerButton: 3,
    maxCanvasTaps: 2,
    // When no ability script is present.
    unattendedGraceMs: 8000,
    delayMs: 2500,
    // 0 = own support, 1 = first friend (host.py).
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
    // Capped: these are real consumables.
    refillAp: true,
    // Half Elixir (7, +81 AP) only. Elixir (6, +156) is too scarce for hosting.
    refillItemIds: [7],
    // Same rule for the in-game popup, matched by row text.
    refillItemNames: ['Half Elixir'],
    maxRefillsPerRun: 1000,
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
    // Start again after a reload (error popup OK). A Stop by hand or a
    // finished run doesn't resume.
    resumeAfterReload: true
  };

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, hosted: 0, phase: 'idle',
    // Last run: was the list emptied, and how many raids are left. null until a
    // run finishes.
    completed: null, remaining: null,
    inBattle: false, battleId: null
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base) => base + Math.random() * base;

  const api = () => kh.createInstance('apiABattles');
  const apiReady = () => {
    try {
      return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
        && !!kh.createInstance('apiAQuests');
    } catch (_) { return false; }
  };
  const unwrap = (res) => res?.body ?? res;
  // A hang becomes an error instead of a silent stall.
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
  const raidQuests = async () => await httpGet('/a_quests', { type: 'raid' });

  const selectParty = async (partyId) =>
    unwrap(await timed(kh.createInstance('apiAParties').changeDeck(partyId), 'party'));

  // -> { is_own_raid, a_quest_id, option_id, next_info: { id, next_kind } }
  const startQuest = async (questId, partyId, summonId, elementType, episodeNum) =>
    await httpPost(`/a_quests/${questId}/start`, {
      type: 'raid',
      a_party_id: partyId,
      support_a_summon_id: summonId,
      support_summon_tab_element_type: elementType,
      episode_num: episodeNum
    });

  // With screens, the client makes /start; its response is the only place a
  // refusal shows (200 with cannot_progress_info.type has_quest_in_progress,
  // then the client walks into THAT battle). By battle id alone a refusal looks
  // like a host, so the post is observed.
  const lastStart = { questId: null, body: null };
  const resetLastStart = () => { lastStart.questId = null; lastStart.body = null; };

  function watchQuestStarts() {
    const http = kh.createInstance('apiAQuests')._http;
    if (http.__khStartWatch) return;
    http.__khStartWatch = true;
    const post = http.post.bind(http);
    http.post = function (req, mode) {
      const url = typeof req === 'string' ? req : req?.url;
      const match = typeof url === 'string' && url.match(/^\/a_quests\/(\d+)\/start$/);
      const out = post(req, mode);
      if (match) {
        resetLastStart();
        lastStart.questId = Number(match[1]);
        // Q promises are thenable.
        Promise.resolve(out).then((res) => { lastStart.body = unwrap(res); }, () => {});
      }
      return out;
    };
  }

  // The client's own check (QuestPanelController._verifyQuestInProgress). force
  // matters: aQuestInfo caches its fetch. One open quest per account.
  const questInProgress = async () => {
    const info = kh.createInstance('aQuestInfo');
    await timed(info.get(true), 'quest info');
    return info.getInProgressQuest();
  };

  // Unclaimed results (raid.py's unconfirmed -> batch_check). A raid finished
  // by others while we were down, left before its result screen, lands here and
  // can still read as the quest in progress.
  const unverifiedResults = async () => {
    const inst = api();
    const payload = typeof inst.getUnverifiedList === 'function'
      ? unwrap(await timed(inst.getUnverifiedList(), 'unverified list'))
      : await httpGet('/a_battles', { kind: 'unverified' });
    return (Array.isArray(payload?.data) ? payload.data : []).filter((e) => e && typeof e === 'object');
  };

  const claimPendingResults = async () => {
    let pending = [];
    try { pending = await unverifiedResults(); } catch (_) { return 0; }
    if (!pending.length) return 0;
    const inst = api();
    try {
      if (typeof inst.confirmAllBattleResults === 'function') {
        await timed(inst.confirmAllBattleResults(), 'claim results');
      } else await httpPost('/a_battles/results');
    } catch (err) {
      log(`  claiming ${pending.length} result(s) failed: ${String(err).slice(0, 100)}`, 'err');
      return 0;
    }
    log(`  claimed ${pending.length} pending result(s)`, 'ok');
    return pending.length;
  };

  // ------------------------------------------------------------- AP refill --

  // What the refill popup drives: /a_items?type=ap_gain, POST
  // /a_items/{a_item_id}/use. a_item_id is per account; only item_id is stable.
  const apGainItems = async () =>
    unwrap(await timed(kh.createInstance('apiAItems').getApGain(), 'AP items'))?.data || [];

  const useApItem = async (aItemId, num = 1) =>
    unwrap(await timed(kh.createInstance('apiAItems').useItem(aItemId, num), 'use item'));

  // The client caches quest points; an item used through the API leaves its
  // start check on the old AP (seen: AP 158 by API, "Not enough AP!" for 100).
  // The client's own scenes clear it this way on enter.
  const clearApCache = () => {
    try { kh.createInstance('myselfInfoRepository').clearQuestPointCache(); } catch (_) {}
  };

  // Returns AP on hand afterwards; the caller decides. `budget` is per run.
  async function ensureAp(cost, budget) {
    let pts = await questPoints();
    if ((pts.ap ?? 0) >= cost || !CONFIG.refillAp) return pts.ap ?? 0;

    const items = (await apGainItems())
      .filter((i) => CONFIG.refillItemIds.includes(i.item_id));

    let refilled = false;
    while ((pts.ap ?? 0) < cost && budget.left > 0) {
      const item = items.find((i) => i.num > 0);
      if (!item) { log('  no refill items of the allowed kind left'); break; }
      try {
        await useApItem(item.a_item_id);
      } catch (err) {
        log(`  refill failed: ${String(err).slice(0, 100)}`, 'err');
        break;
      }
      item.num -= 1;
      budget.left -= 1;
      refilled = true;
      await sleep(CONFIG.stepDelayMs);
      // recovered_amount is AP after use, not the gain (seen: AP 71, Half
      // Elixir 146, Elixir 221).
      const before = pts.ap ?? 0;
      pts = await questPoints();
      log(`  refill: ${item.name}, AP ${before} -> ${pts.ap ?? '?'}, ${item.num} left`);
      els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    }
    if (refilled) clearApCache();
    return pts.ap ?? 0;
  }

  // ------------------------------------------------------------- selection --

  // Keyed by element type, not tab order: 4 dark, 5 light, 8 phantom (drawn in
  // tab 6 per _tabNumberToElementType), 6 = untabbed 0 AP leftovers. Not in the
  // map = no tab, skipped.
  const ELEMENT_NAMES = {
    0: 'fire', 1: 'water', 2: 'wind', 3: 'thunder',
    4: 'dark', 5: 'light', 8: 'phantom'
  };

  const buckets = (payload) => {
    const lists = payload?.raid_quest_lists || {};
    return Object.keys(lists)
      .sort((a, b) => Number(a) - Number(b))
      .filter((key) => ELEMENT_NAMES[Number(key)] !== undefined)
      .map((key) => ({
        key,
        elementType: lists[key]?.element_type,
        name: ELEMENT_NAMES[Number(key)],
        quests: (lists[key]?.data || []).filter((q) => q && typeof q === 'object')
      }));
  };

  // Normal raids carry a daily remaining_challenge_count; highraids have none
  // (limit_info is just { elixir, rank }) and are limited by their item only.
  const hasAttempts = (q) => {
    const left = q.limit_info?.remaining_challenge_count;
    return left != null ? left > 0 : q.is_highraid === true;
  };
  // What a start consumes (Mechani Codes, a highraid's Demon Pillar).
  // required_item is [] or {} when there is none.
  const hasItems = (q) => (Array.isArray(q.required_item) ? q.required_item : [])
    .every((it) => it?.amount == null || it.possession_amount == null
      || it.possession_amount >= it.amount);

  // Hardest first (higher limit_info.rank). One payload, so no paging as in
  // host.py; remaining_challenge_count replaces raid_hook.
  const usableQuests = (bucket, myRank, myAp) => bucket.quests
    .filter((q) => {
      const limit = q.limit_info || {};
      if (!CONFIG.includeHighraid && q.is_highraid === true) return false;
      if (!hasAttempts(q) || !hasItems(q)) return false;
      if (myRank != null && limit.rank != null && limit.rank > myRank) return false;
      if (myAp != null && q.quest_ap != null && q.quest_ap > myAp) return false;
      return true;
    })
    .sort((a, b) => (b.limit_info?.rank || 0) - (a.limit_info?.rank || 0));

  const keepsTop = (name) =>
    CONFIG.difficultyOffset <= 0 || CONFIG.maxDifficultyElements.includes(name);

  // With an offset, the top is dropped outside maxDifficultyElements; the rest
  // is hosted in every element.
  const pickQuests = (bucket, myRank, myAp) => {
    const usable = usableQuests(bucket, myRank, myAp);
    if (!usable.length) return [];

    if (CONFIG.tier === 'bulk') {
      const bulk = usable.filter((q) => (q.limit_info?.rank ?? 0) <= CONFIG.bulkMaxRank);
      // No fallback to harder raids: 'bulk' must not escalate to a
      // single-element start.
      if (!bulk.length) return [];
      return [bulk[Math.min(CONFIG.bulkOffset, bulk.length - 1)]];
    }

    const keepTop = keepsTop(bucket.name);
    let list = usable;
    if (!keepTop) {
      list = usable.slice(CONFIG.difficultyOffset);
      // An element with a single raid.
      if (!list.length) list = CONFIG.hostTopIfOnlyOption ? usable.slice(0, 1) : [];
    }

    // 'default': old name.
    if (CONFIG.tier === 'single' || CONFIG.tier === 'default') return list.slice(0, 1);
    // host.py drained from the bottom: easiest left, fight, recount.
    return CONFIG.order === 'hardest-first' ? list : list.slice().reverse();
  };

  // Counts per reason, in pickQuests' terms.
  const whyNothing = (bucket, myRank, blocked) => {
    const counts = {};
    const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
    const usable = usableQuests(bucket, myRank, null);
    const picked = new Set(pickQuests(bucket, myRank, null).map((q) => q.quest_id));
    for (const q of bucket.quests) {
      const limit = q.limit_info || {};
      if (!CONFIG.includeHighraid && q.is_highraid === true) bump('highraid skipped');
      else if (!hasAttempts(q)) bump('no attempts left');
      else if (!hasItems(q)) bump('missing item');
      else if (myRank != null && limit.rank != null && limit.rank > myRank) {
        bump(`needs rank ${limit.rank}`);
      } else if (!picked.has(q.quest_id)) {
        bump(CONFIG.tier === 'bulk' ? 'outside bulk tier' : 'top raid skipped');
      } else if (blocked && blocked.has(q.quest_id)) {
        bump(`blocked: ${blocked.get(q.quest_id).reason}`);
      }
    }
    const parts = Object.entries(counts).map(([k, n]) => `${n} ${k}`);
    return `${bucket.quests.length} raids, ${usable.length} usable`
      + (parts.length ? `: ${parts.join(', ')}` : '');
  };

  // Back-compat: next one only.
  const pickQuest = (bucket, myRank, myAp) => pickQuests(bucket, myRank, myAp)[0] || null;

  // Live targets vs given-up raids. AP is not a filter: an unaffordable raid is
  // still left, or a run that ran dry would claim the list cleared.
  const remainingRaids = (list, myRank, blocked) => {
    let open = 0;
    let stuck = 0;
    for (const bucket of list) {
      for (const quest of pickQuests(bucket, myRank, null)) {
        if (blocked && blocked.has(quest.quest_id)) stuck += 1;
        else open += 1;
      }
    }
    return { open, blocked: stuck };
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

  const hostParams = (quest, supporterList, partyIds, elementType) => {
    const episode = (quest.episodes || [{}])[0];
    const element = episode.previous_support_summon_element_type
      ?? elementType ?? quest.recommended_element_type;
    const partyId = episode.previous_a_party_id ?? partyIds.find((p) => p);
    const chosen = supporterList[pickSupporter(supporterList)] || null;
    return {
      questId: quest.quest_id,
      partyId,
      summonId: chosen?.summon_info?.a_summon_id,
      elementType: element,
      questAp: quest.quest_ap,
      rank: quest.limit_info?.rank,
      title: quest.title
    };
  };

  // ----------------------------------------------------------- cocos scene --

  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
  // The result screen (q_003_1) still answers getBattleId(); the router
  // fragment is what tells it from the battle.
  const onResultRoute = () => {
    try {
      return /^quest\/q_003/.test(String(kh.createInstance('router').getCurrentFragment?.() || ''));
    } catch (_) { return false; }
  };
  const currentBattleId = () => {
    const s = runningScene();
    return s && typeof s.getBattleId === 'function' && !onResultRoute() ? s.getBattleId() : null;
  };
  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;

  // state.config is the ability script's live CONFIG; finishBattle and the hold
  // loop read supportRequestOnDefeat each time. Restored on stop.
  let abilitySupportSaved = null;
  const takeOverSupport = () => {
    const cfg = abilityState()?.config;
    if (CONFIG.supportOnDefeat && cfg && abilitySupportSaved?.cfg !== cfg) {
      abilitySupportSaved = { cfg, value: cfg.supportRequestOnDefeat };
      cfg.supportRequestOnDefeat = false;
    }
    return !!abilitySupportSaved;
  };
  const releaseSupport = () => {
    if (!abilitySupportSaved) return;
    abilitySupportSaved.cfg.supportRequestOnDefeat = abilitySupportSaved.value;
    abilitySupportSaved = null;
  };

  // The ability script's sendSupportRequest calls, one target set per step.
  // Server cooldown: 5 min per target.
  const sendRaidSupport = async (battleId, sent) => {
    const due = (afterS) => sent.openedAt != null && Date.now() >= sent.openedAt + afterS * 1000;
    if (sent.friends && sent.all) return;
    if (Date.now() < sent.next) return;
    if (sent.openedAt != null
        && !due(sent.friends ? CONFIG.supportAllAfterS : CONFIG.supportFriendsAfterS)) return;
    sent.next = Date.now() + CONFIG.supportCheckMs;
    const scene = runningScene();
    if (onResultRoute() || typeof scene?.getBattleId !== 'function'
        || String(scene.getBattleId()) !== String(battleId)
        || typeof scene.getQuestType !== 'function') return;
    const questType = scene.getQuestType();
    const battles = new kh.Api.InABattles();
    if (sent.openedAt == null) {
      const fresh = unwrap(await timed(battles.getStart(questType), 'getStart'));
      const secs = Number(fresh?.raid_info?.time_left?.seconds ?? fresh?.time_left?.seconds);
      if (Number.isFinite(secs)) {
        sent.openedAt = Date.now() - Math.max(0, CONFIG.raidDurationS - secs) * 1000;
      }
    }
    const wantFriends = !sent.friends && due(CONFIG.supportFriendsAfterS);
    const wantAll = !sent.all && due(CONFIG.supportAllAfterS);
    if (!wantFriends && !wantAll) return;
    const status = unwrap(await timed(battles.getHelpRequestPossibility(questType), 'help possibility'));
    if (status?.raid_full) {
      sent.friends = sent.all = true;
      log('  raid full: no help request');
      return;
    }
    const friends = wantFriends && status?.to_friends?.status === 'usable';
    const all = wantAll && status?.to_all?.status === 'usable';
    if (!friends && !all) return;
    // The game's own object keeps the in-game popup in sync.
    let helpStatus = null;
    try { helpStatus = kh.createInstance('raidHelpRequestStatus'); } catch (_) {}
    await timed(helpStatus?.requestHelp
      ? helpStatus.requestHelp(all, friends, false)
      : battles.postHelpRequest(all, friends, false, questType), 'help request');
    if (friends) sent.friends = true;
    if (all) sent.all = true;
    const mins = Math.round((Date.now() - sent.openedAt) / 60000);
    log(`  help request sent to ${[friends && 'friends', all && 'everyone'].filter(Boolean).join(' + ')}`
      + ` (${mins} min in)`);
  };

  // ------------------------------------------------------ leech on defeat --

  const leecher = () => {
    const raid = window.khRaid;
    return raid && typeof raid.start === 'function' && typeof raid.stopWhenIdle === 'function'
      ? raid : null;
  };

  // Help to everyone, from inside the battle (the scene names the quest
  // type). Returns the raid's end time from its timer, or null.
  const helpAllNow = async (battleId) => {
    const until = Date.now() + 20000;
    let scene = runningScene();
    // A hold starts on a freshly reloaded scene.
    while (Date.now() < until && !(typeof scene?.getQuestType === 'function'
      && String(scene.getBattleId?.()) === String(battleId))) {
      await sleep(1000);
      scene = runningScene();
    }
    if (typeof scene?.getQuestType !== 'function') {
      log('  no battle scene to send the help request from', 'err');
      return null;
    }
    const questType = scene.getQuestType();
    const battles = new kh.Api.InABattles();
    let endsAt = null;
    try {
      const fresh = unwrap(await timed(battles.getStart(questType), 'getStart'));
      const secs = Number(fresh?.raid_info?.time_left?.seconds ?? fresh?.time_left?.seconds);
      if (Number.isFinite(secs)) endsAt = Date.now() + secs * 1000;
    } catch (_) { /* no timer fallback */ }
    try {
      const status = unwrap(await timed(battles.getHelpRequestPossibility(questType), 'help possibility'));
      if (status?.raid_full) log('  raid full: no help request');
      else if (status?.to_all?.status !== 'usable') {
        log(`  help request to everyone not possible (${status?.to_all?.status ?? '?'})`);
      } else {
        let helpStatus = null;
        try { helpStatus = kh.createInstance('raidHelpRequestStatus'); } catch (_) {}
        await timed(helpStatus?.requestHelp
          ? helpStatus.requestHelp(true, false, false)
          : battles.postHelpRequest(true, false, false, questType), 'help request');
        log('  help request sent to everyone');
      }
    } catch (err) {
      log(`  help request failed: ${String(err).slice(0, 120)}`, 'err');
    }
    return endsAt;
  };

  const questInfoRaw = async () => {
    try { return await httpGet('/a_quest_info'); } catch (_) { return null; }
  };

  // Our raid is over once its quest is no longer the open one or it has an
  // unverified result (the Leecher claims those as it goes).
  const ownRaidOver = async (questId, baseline, endsAt) => {
    let open;
    try { open = await questInProgress(); } catch (_) { open = undefined; }
    if (open === null) return 'quest closed';
    if (open && String(open.a_quest_id) !== String(questId)) return 'quest closed';
    const info = await questInfoRaw();
    if (info && baseline) {
      if (info.has_own_unverified && !baseline.has_own_unverified) return 'result pending';
      if (info.in_progress?.is_unverified && !baseline.in_progress?.is_unverified) {
        return 'result pending';
      }
    }
    if (endsAt != null && Date.now() > endsAt + 60000) return 'raid timer ran out';
    return null;
  };

  // null: not our open raid, or no Leecher; the caller holds as before.
  async function leechUntilRaidEnds(battleId) {
    const raid = leecher();
    if (!raid) return null;
    let open = null;
    try { open = await questInProgress(); } catch (_) { open = null; }
    if (!open) return null;
    const questId = open.a_quest_id;
    log(`  party down in battle ${battleId} - leeching until the raid ends`);
    const endsAt = await helpAllNow(battleId);
    const baseline = await questInfoRaw();

    // Navigate only: the battle is live. The ability script's hold sees the
    // scene go and lets go of it.
    setPhase('leaving for the raid list', true);
    try { await raid.navigateToRaidList(); } catch (err) {
      log(`  raid list navigation failed: ${String(err).slice(0, 120)}`, 'err');
    }
    await waitFor(() => !syncBattleFlag(), CONFIG.setupWaitMs);

    // Started by hand: left running, not drained.
    const ours = !raid.state.running;
    if (ours) {
      raid.start({ byHost: true });
      log('  Leecher started');
    } else log('  Leecher already running - leaving it to you');

    let over = null;
    let stoppedNoted = false;
    let nextCheck = 0;
    while (!state.abort) {
      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + CONFIG.leechCheckMs;
        try { over = await ownRaidOver(questId, baseline, endsAt); } catch (_) { over = null; }
        if (over) break;
        const left = endsAt != null ? `, ~${Math.max(0, Math.round((endsAt - Date.now()) / 60000))} min left` : '';
        setPhase(`leeching while raid ${battleId} runs${left}`, true);
      }
      if (ours && !raid.state.running && !stoppedNoted) {
        stoppedNoted = true;
        log('  Leecher stopped on its own - waiting for the raid to end', 'err');
      }
      await sleep(1000);
    }
    if (state.abort) {
      if (ours && raid.state.running) raid.stop();
      return 'aborted';
    }
    log(`  raid ${battleId} over (${over})`);
    if (ours && raid.state.running) {
      setPhase('letting the Leecher finish its fight', true);
      raid.stopWhenIdle();
      if (!await waitFor(() => !raid.state.running || state.abort, CONFIG.leechDrainMs)) {
        log(`  Leecher still busy after ${CONFIG.leechDrainMs / 60000} min - stopping it`, 'err');
        raid.stop();
        await waitFor(() => !raid.state.running, 15000);
      }
    }
    await claimPendingResults();
    return 'leeched';
  }

  // Statuses meaning the ability script still owns its battle. Not cosmetic:
  // lastBattleId moves at engage but `result` only when the fight returns, so
  // reading the pair without this saw the previous raid's `won` and walked out
  // of a fresh fight. 'holding': wiped raid party waiting out the raid.
  // 'paused' / 'stopped' (ability_script): waiting on the player.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding',
    'paused', 'stopped'];
  const abilityBusy = (st) => !st.status || ABILITY_BUSY.includes(st.status);

  // In the player's hands: ability_script's Off mode (by hand or REC), or a
  // paused/stopped run. Always false with the priority script. The hoster then
  // waits, uncapped, until the battle is played out and left or the bot takes
  // it back.
  const abilityManual = (st, battleId) => {
    if (!st) return null;
    if (st.mode === 'off') return 'Off';
    if (st.lastBattleId !== battleId) return null;
    if (st.status === 'paused') return 'paused on a script line';
    if (st.status === 'stopped') return 'stopped';
    return null;
  };

  // Never a result from an earlier battle.
  const abilityResultFor = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId || abilityBusy(st)) return null;
    return st.result || null;
  };

  // `status` settles to 'complete' for a win and a wipe alike: read result.won
  // / result.defeated.
  const battleOutcome = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId) return null;
    if (st.status === 'error') return 'error';
    if (abilityBusy(st)) return null;
    // Re-arm failed and the script gave up: terminal for us.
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

  // q_002 and q_009 share this delegate method.
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  const onHostList = () => !!runningScene()?._delegate?._raidQuestListsController;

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
    if (!proto || typeof proto.navigate !== 'function' || proto.__khHostRouteWatch) return;
    proto.__khHostRouteWatch = true;
    const navigate = proto.navigate;
    proto.navigate = function (...args) {
      noteAction();
      return navigate.apply(this, args);
    };
  }

  // q_011 hosts, q_006 is the request list (_navigateTo011).
  const navigateToHostList = async () => {
    await settle();
    kh.createInstance('router').navigate('quest/q_011');
    noteAction();
  };

  // As _navigateTo002. The game restores the remembered party and summon tab,
  // so none is computed here.
  const navigateToSetup = async (quest) => {
    await settle();
    const episodeNum = quest.is_cleared ? 1 : (Number(quest.now_progress) || 0) + 1;
    const episode = (quest.episodes || []).find((e) => e.num === episodeNum)
      || (quest.episodes || [{}])[0];
    const params = {
      target: 'quest',
      quest_id: quest.quest_id,
      owner_account_id: quest.owner_account_id,
      quest_type: quest.type || 'raid',
      episode_num: episodeNum,
      recommended_element_type: episode?.recommended_element_type,
      returnQuestRoute: 'quest/q_011',
      is_cost_returnable: quest.is_cost_returnable
    };
    kh.createInstance('router').navigate('quest/q_002', { q_002: params });
    noteAction();
    return params;
  };

  // What the client does with next_info after /start.
  const navigateToBattle = (startRes, questId) => {
    const params = {
      a_battle_id: startRes?.next_info?.id,
      option_id: startRes?.option_id ?? null,
      a_quest_id: startRes?.a_quest_id,
      quest_id: questId,
      quest_type: 'raid',
      is_own_raid: true
    };
    kh.createInstance('router').navigate(
      'battle', params, Object.assign({ ignoreImplicitRoute: false }, params));
    return params;
  };

  // --------------------------------------------------------- cocos widgets --

  // Scenes keep every popup built and hidden, and seekWidgetByName finds those
  // too (btn_challenge on q_002 is an off-screen dud). Visible only if the
  // whole ancestor chain is.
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

  // Start confirmations: always present and hidden, appear per raid, so
  // pressing is best-effort. Buttons differ per popup (q_multi_start confirms
  // on blue/OK).
  const CONFIRM_POPUPS = [
    // required_item as an array (every item-gated raid) routes here: the bulk
    // confirm. btn_challenge stays disabled without enough tickets.
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    // blackBtn Cancel / redBtn Challenge.
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    // "Start Condition": blackBtn Cancel / blueBtn OK.
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
    // The attribute-resistance caution mounts as `default` (shared with other
    // popups), so it's matched by element_belt in pressStartConfirm instead.
  ];

  // Fallback for a popup whose buttons differ. Confirm-side only: a miss does
  // nothing rather than backing out.
  const CONFIRM_BUTTONS = ['btn_challenge', 'btn_red', 'btn_blue', 'btn_ok'];

  let lastConfirmPopup = null;

  // BaseScene builds popups into popupLayer (__preparePopups). Scanning only it
  // keeps the name-agnostic fallback from pressing anything outside a popup.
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

  // Only these are pressed by the fallback: popupLayer also holds the battle
  // menu (`default`, btn_withdrawal / btn_restart retire the quest). btn_black
  // is the cancel next to a blue OK (the attribute caution), hence the deny
  // list.
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  // Second gate, in case an allowed name is destructive elsewhere.
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip/i;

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

  // Press the start confirmation on screen, or null. One per call; a high-tier
  // raid chains two. Named table first, then any popup by its buttons (resource
  // names don't fix node names), never a cancel.
  const pressStartConfirm = () => {
    // Attribute-resistance caution, recorded live after party_change/btn_blue
    // with off-element members:
    //   popupLayer > default x3 > Layer > popup_base, element_belt,
    //   btn_cancel "Cancel" / btn_ok "OK"
    // element_belt is unique to it; its buttons are siblings.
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
      // Allow list, then deny list; an unrecognised popup is skipped.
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

  // ------------------------------------------------ refill / material popups --

  // Popups between a raid and its setup screen that pressStartConfirm leaves up:
  // the AP refill popup (com_need_ap_bp_*) and the material confirmation for
  // item-gated raids. Node names unknown (`default`), so matched by a use-style
  // button plus text (logged). Whole name segments: a substring hit btn_pause.
  const USE_BUTTON = /^btn_(?:[a-z0-9]+_)*(use|consume|recover|refill)(?:_[a-z0-9]+)*$/i;
  // A material popup may quote AP too: AP/BP counts only with several Use
  // buttons.
  const isRefillPopup = (text, useCount) =>
    /elixir|recover|restore/i.test(text) || (useCount > 1 && /\b(AP|BP)\b/.test(text));
  const DISMISS_BUTTONS = ['btn_cancel', 'btn_close', 'btn_black', 'btn_no'];

  // Shared with hostAll's top-ups: maxRefillsPerRun caps both.
  let refillBudget = { left: 0 };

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

  // Text of a Use button's row: climb until an ancestor has other text.
  const rowOf = (button, popup) => {
    let itemId = null;
    for (let n = button; n && n !== popup; n = n.getParent?.()) {
      try {
        const ud = n.getUserData?.();
        itemId = itemId ?? ud?.item_id ?? ud?.item?.item_id ?? null;
      } catch (_) { /* no user data */ }
      const texts = nodeTexts(n).filter((t) => !/^use$/i.test(t));
      if (texts.length) return { text: texts.join(' '), itemId };
    }
    return { text: '', itemId };
  };

  const refillAllowed = (row) =>
    (row.itemId != null && CONFIG.refillItemIds.includes(Number(row.itemId)))
    || CONFIG.refillItemNames.some((name) => row.text.toLowerCase().includes(name.toLowerCase()));

  const dismissPopup = (popup) => {
    for (const b of popupButtons(popup)) {
      if (DISMISS_BUTTONS.includes(b.name) && pressWidget(b.node)) return b.name;
    }
    return null;
  };

  // "Not enough AP!", recorded live (popupLayer > default x3 > Layer >
  // popup_base). Not a row list: one quantity pulldown per item, one confirm,
  // buttons are blue_btn / black_btn:
  //   comp_recovery_label "Elixir"      group_panel_? > btn_pulldown > amount_label
  //   harf_recovery_label "Half Elixir" group_panel_? > btn_pulldown > amount_label
  //   btn_node > black_btn (cancel) / blue_btn (use)
  // Quantities are pre-selected (seen: Elixir 0, Half 1) and blue_btn spends
  // them, so they're read first. Then "Item used" with a lone blue_btn.
  const popupBaseOf = (node) => {
    for (let n = node; n; n = n.getParent?.()) if (n._name === 'popup_base') return n;
    return null;
  };
  const worldPos = (node) => {
    try { return node.convertToWorldSpaceAR(cc.p(0, 0)); } catch (_) { return null; }
  };
  const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null);
  // Names don't say which pulldown is which item: pair each with the nearest
  // label in 2D. Pairing on y alone tied side by side and credited both to
  // Elixir (recorded: refill declined). Undecided: tree order, Elixir first.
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
    const title = (name) => {
      const node = findVisibleWidget('title_label', name);
      return String(node?.getString?.() ?? '');
    };
    const marker = findVisibleWidget('harf_recovery_label') || findVisibleWidget('comp_recovery_label');
    const popup = marker && popupBaseOf(marker);
    if (popup) {
      const { elixir, half } = apPopupAmounts(popup);
      const picked = `Elixir x${elixir}, Half Elixir x${half}`;
      // Half Elixir only, within budget; anything else selected is declined.
      const halfAllowed = CONFIG.refillItemIds.includes(7);
      const why = !CONFIG.refillAp ? 'refill off'
        : elixir > 0 ? `Elixir pre-selected (${picked})`
          : half < 1 || !halfAllowed ? `no Half Elixir selected (${picked})`
            : half > refillBudget.left ? `refill budget spent (${picked})` : null;
      if (why) {
        const closed = pressWidget('black_btn', popup);
        return { action: 'declined', detail: `${why}${closed ? ', closed via black_btn' : ''}` };
      }
      if (!pressWidget('blue_btn', popup)) return null;
      refillBudget.left -= half;
      return { action: 'refilled', detail: `${picked} via the Not enough AP popup` };
    }
    // "Item used" names what was spent: checks the pulldown reading.
    const used = findVisibleWidget('ap_bp_heal_label');
    const usedPopup = used && popupBaseOf(used);
    if (usedPopup) {
      const spent = String(findVisibleWidget('elixir_or_elixir_half_have_label', usedPopup)
        ?.getString?.() ?? '?');
      if (pressWidget('blue_btn', usedPopup)) {
        return { action: 'acknowledged', detail: `${title(usedPopup) || 'Item used'}: ${spent}` };
      }
    }
    return null;
  };

  // null if none, else { action: 'refilled' | 'material' | 'declined' }.
  // Declined popups are dismissed so the screen isn't stuck.
  const pressResourcePopup = () => {
    const ap = pressApPopup();
    if (ap) return ap;
    for (const popup of visiblePopupNodes()) {
      const uses = popupButtons(popup).filter((b) => b.enabled && USE_BUTTON.test(b.name));
      if (!uses.length) continue;
      const text = nodeTexts(popup).join(' ');

      if (isRefillPopup(text, uses.length)) {
        const rows = uses.map((b) => ({ button: b, row: rowOf(b.node, popup) }));
        const pick = rows.find((r) => refillAllowed(r.row));
        if (!CONFIG.refillAp || refillBudget.left <= 0 || !pick) {
          const why = !CONFIG.refillAp ? 'refill off'
            : (refillBudget.left <= 0 ? 'refill budget spent'
              : `no allowed item (${rows.map((r) => r.row.text || r.button.name).join(' | ')})`);
          const closed = dismissPopup(popup);
          return { action: 'declined', detail: `${why}${closed ? `, closed via ${closed}` : ''}` };
        }
        if (!pressWidget(pick.button.node)) continue;
        refillBudget.left -= 1;
        return { action: 'refilled', detail: `${pick.row.text || pick.button.name} via ${pick.button.name}` };
      }

      if (pressWidget(uses[0].node)) {
        return { action: 'material', detail: `${uses[0].name} [${text.slice(0, 80)}]` };
      }
    }
    return null;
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

  // Advance a finished battle. Allow list then deny list, as pressStartConfirm:
  // the battle menu's btn_withdrawal would retire the quest. Recorded live:
  // btn_next ends a battle. btn_red is absent on purpose: pressing any btn_*
  // once hit btn_attack, spammed btn_stamp and held btn_retry (re-runs the
  // quest).
  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];

  // Popups first, then the scene (the battle-result "tap to continue" isn't a
  // popup). `accept` drops buttons already pressed their fill.
  const advanceButtons = (root, accept) => popupButtons(root)
    .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name)
      && (!accept || accept(b.name)))
    .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));

  // A button on screen pressed within repressMs: its navigation may be slow.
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

  // Run khHost.dumpPopups() while an unknown popup is up.
  const dumpPopups = () => ({
    popupLayer: popupLayerNode()?._name ?? null,
    visible: visiblePopupNodes().map((p) => ({
      name: p._name ?? null,
      buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`)
    }))
  });

  // Debug: what the screen exposes, hidden templates marked.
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
      sceneName: kh.createInstance('router').getCurrentSceneName?.(),
      fragment: kh.createInstance('router').getCurrentFragment?.(),
      hash: location.hash,
      delegateKeys: scene?._delegate ? Object.keys(scene._delegate) : null,
      supporterRows: supporterPanels().panels.length,
      widgets: names
    };
  };

  // ------------------------------------------------------------ host flows --

  // Host from the raid list like a player; jumping to setup skips the q_011
  // chain where the bulk confirm lives:
  //   QuestPanelController._startQuest -> startCheckQuestState
  //     -> selectQuest popups (... required item = bulk confirm, AP short)
  //     -> selectToStartQuest -> startQuest -> _navigate011To009
  // So the real setup screen is q_009; jumping to q_002 hosts one element.
  const waitFor = async (pred, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (pred()) return true;
      await sleep(250);
    }
    return pred();
  };

  // Owner of the property isn't pinned down: both are read.
  const visibleListElement = () => {
    const delegate = runningScene()?._delegate;
    const lists = delegate?._raidQuestListsController;
    return lists?._visibleQuestListElementType ?? delegate?._visibleQuestListElementType ?? null;
  };

  const tabNumberFor = (elementType) => (Number(elementType) === 8 ? 6 : Number(elementType));

  // The tab button is list_node > tab_ui > tab_N (live: tap on tab_6 runs
  // showQuestList(8)). tab_N_node is the element's list container; pressing it
  // switched nothing and risked starting a raid. Searched from list_node: setup
  // reuses the name tab_ui.
  const findElementTab = (tabNumber) => {
    const listNode = findVisibleWidget('list_node');
    const tabUi = listNode && findVisibleWidget('tab_ui', listNode);
    return tabUi ? findVisibleWidget(`tab_${tabNumber}`, tabUi) : null;
  };

  let tabMissLogged = false;

  // Press the element's tab on q_011; fall back to showQuestList if the list
  // didn't switch. Returns how it got there.
  async function selectElementTab(elementType) {
    if (!onHostList()) {
      try { await navigateToHostList(); } catch (_) { return 'no-raid-list'; }
      if (!await waitFor(onHostList, CONFIG.setupWaitMs)) return 'no-raid-list';
      await sleep(CONFIG.screenDwellMs);
    }
    if (visibleListElement() != null && Number(visibleListElement()) === Number(elementType)) {
      return 'already-shown';
    }

    let how = null;
    const tabName = `tab_${tabNumberFor(elementType)}`;
    const tab = findElementTab(tabNumberFor(elementType));
    if (tab) {
      await settle();
      if (pressWidget(tab)) {
        await sleep(CONFIG.stepDelayMs);
        if (visibleListElement() == null || Number(visibleListElement()) === Number(elementType)) {
          how = `pressed ${tabName}`;
        }
      }
    } else if (!tabMissLogged) {
      tabMissLogged = true;
      log(`  no visible ${tabName} on the raid list - using showQuestList`, 'err');
    }
    if (!how) {
      try {
        runningScene()?._delegate?._raidQuestListsController?.showQuestList(elementType);
        how = 'showQuestList';
      } catch (_) { how = 'tab unchanged'; }
    }
    await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
    return how;
  }

  async function startViaRaidList(quest, elementType) {
    const scene = runningScene();
    const delegate = scene?._delegate;
    const lists = delegate?._raidQuestListsController;
    if (typeof delegate?.startCheckQuestState !== 'function' || !lists) {
      return 'not-on-raid-list';
    }

    // onTouchQuestPanel and the popup chain read _visibleQuestListElementType.
    await selectElementTab(elementType);
    await sleep(CONFIG.tabDelayMs);

    lastConfirmPopup = null;
    await settle();
    delegate.startCheckQuestState(scene, quest);
    noteAction();
    await sleep(CONFIG.walkStepDelayMs);

    // After the last confirm the client still builds q_009, which takes longer
    // than the confirm wait. Giving up early falls back to q_002 and loses the
    // bulk setup.
    let deadline = Date.now() + CONFIG.setupWaitMs;
    const seen = new Set();
    // The client drops the start after "Item used" (recorded: the list sat
    // until the wait ran out), so start it again once nothing is on screen.
    let restartAt = null;
    let restarts = 0;
    while (Date.now() < deadline) {
      await sleep(250);
      if (onSetupScreen()) return 'on-setup';
      notePopups(seen);
      const resource = pressResourcePopup();
      if (resource) {
        log(`  ${resource.action}: ${resource.detail}`, resource.action === 'declined' ? 'err' : '');
        if (resource.action === 'declined') return `refill declined: ${resource.detail}`;
        if (resource.action === 'acknowledged' && restarts < 2) {
          clearApCache();
          restartAt = Date.now() + CONFIG.restartAfterRefillMs;
          deadline = Math.max(deadline, restartAt + CONFIG.setupWaitMs);
        }
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
        continue;
      }
      if (restartAt != null && Date.now() >= restartAt && !visiblePopupNodes().length
          && runningScene() === scene) {
        restartAt = null;
        restarts += 1;
        log('  starting it again after the refill');
        await settle();
        delegate.startCheckQuestState(scene, quest);
        noteAction();
        await sleep(CONFIG.walkStepDelayMs);
        continue;
      }
      const confirmed = pressStartConfirm();
      if (confirmed) {
        lastConfirmPopup = confirmed;
        log(`  confirmed via ${confirmed}`);
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
      }
    }
    return onSetupScreen() ? 'on-setup' : 'no-setup-screen';
  }

  // Start from q_002 (the supporter list; there is no btn_to_quest). The
  // client's sequence:
  //   row TOUCH_ENDED -> supportSummonTabElementType = getSeletedTabIndex()
  //     -> _touchSupportSummonPanel(row, row.getUserData()) -> party popup
  //   party_change/btn_blue ("Go to Quest") -> questStart -> changeDeck,
  //     POST /a_quests/{id}/start, navigate to battle
  // questStart picks _startQuest vs _startRaid off routerParams.target, hence
  // target:'quest' ('raid' would join instead of host).
  async function startFromSetupScreen(partyId = null) {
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
    delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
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

    let pressedGo = false;
    for (let i = 0; i < 20; i += 1) {
      await sleep(500);
      const popup = findVisibleWidget('party_change');
      if (!popup) continue;
      // It animates in; a press during the animation is swallowed.
      await sleep(CONFIG.stepDelayMs);
      if (pressWidget('btn_blue', popup)) { pressedGo = true; break; }
    }
    if (!pressedGo) return 'no-party-popup';

    await sleep(CONFIG.walkStepDelayMs);

    // Then the battle, or one or more confirms (off-element members raise the
    // attribute-resistance caution). Press until the start lands.
    // lastConfirmPopup isn't cleared: the raid-list path may have set it.
    const deadline = Date.now() + CONFIG.confirmWaitMs;
    const chain = [];
    const seen = new Set();
    while (Date.now() < deadline) {
      await sleep(250);
      // Note every popup: a stalled start leaves its name here.
      notePopups(seen);
      // Start sent, no answer yet: a second press here would send it again.
      if (lastStart.questId != null && !lastStart.body) continue;
      const resource = pressResourcePopup();
      if (resource) {
        log(`  ${resource.action}: ${resource.detail}`, resource.action === 'declined' ? 'err' : '');
        if (resource.action === 'declined') return `refill declined: ${resource.detail}`;
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
        continue;
      }
      const confirmed = pressStartConfirm();
      if (confirmed) {
        chain.push(confirmed);
        lastConfirmPopup = confirmed;
        log(`  confirmed via ${confirmed}`);
        // Let it dismiss, or it's found and pressed twice.
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
        continue;
      }
      // Done only when the start landed and nothing is on screen: popups can
      // come after the response.
      if (lastStart.body && !visiblePopupNodes().length) break;
    }
    if (chain.length > 1) log(`  confirm chain: ${chain.join(' -> ')}`);
    // Only the start response proves the chain got through; a timed-out chain
    // once read as success.
    if (!lastStart.body) {
      return seen.size
        ? `stuck on popup: ${[...seen].join(', ')}`
        : 'no start response';
    }
    return 'started';
  }

  // Press OK/next while the battle is up (each press is one link of next_state
  // -> result -> rewards), a few more for the reward screens, then navigate to
  // q_011. The ability script presses the same buttons; pressing what's on
  // screen is idempotent.
  async function leaveBattleToHostList(battleId) {
    setPhase(`leaving battle ${battleId}`, true);
    const deadline = Date.now() + CONFIG.leaveBattleMs;
    // A raid defeat given up on leaves the battle alive: pressing would act in
    // it, so only navigate away. post.live is 2.0+; older: post.reloaded.
    const post = abilityResultFor(battleId)?.post;
    const live = post?.live ?? post?.reloaded === true;
    // The ability script walks out first; only a scene that outstays the grace
    // is pressed for.
    const graceBy = Date.now() + CONFIG.exitGraceMs;
    while (!live && !state.abort && Date.now() < graceBy && syncBattleFlag()) await sleep(500);
    if (!live && syncBattleFlag()) log(`  battle ${battleId} still up after ${CONFIG.exitGraceMs / 1000}s - pressing next/OK`);
    const used = new Map();
    let reported = false;
    let taps = 0;
    // Result screens return the same widget until done animating.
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
        // Nothing to press: log what's on screen once (to fix the allow list),
        // then tap.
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
    // Recorded live: after the battle comes an "MVP" popup (lone blue_btn),
    // then btn_back_top "Return to raid quest", landing on q_011 with the same
    // element tab (navigating opens the default one). Stop at any screen that
    // starts something: btn_blue on setup is "Go to Quest".
    const rewardUsed = new Map();
    const rewardDeadline = Date.now() + CONFIG.resultScreenWaitMs;
    let presses = 0;
    let returned = false;
    while (!live && !state.abort && presses < CONFIG.leaveBattlePresses
      && Date.now() < rewardDeadline) {
      if (onHostList() || onSetupScreen()) break;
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
        if (await waitFor(onHostList, CONFIG.setupWaitMs)) { returned = true; break; }
        continue;
      }
      const hit = pressAdvance(
        (name) => (rewardUsed.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        presses += 1;
        rewardUsed.set(hit.split('/').pop(), (rewardUsed.get(hit.split('/').pop()) || 0) + 1);
        log(`  ok: ${hit}`);
      }
      await sleep(CONFIG.stepDelayMs);
    }
    if (state.abort) return false;
    if (!returned && !onHostList()) {
      setPhase('returning to raid list', true);
      log('  no return-to-raid-quest button - navigating to the raid list');
      try { await navigateToHostList(); } catch (err) {
        log(`  back to q_011 failed: ${String(err).slice(0, 120)}`, 'err');
      }
    }
    await sleep(CONFIG.screenDwellMs);
    const shown = visibleListElement();
    if (onHostList()) {
      log(`  back on the raid list (${ELEMENT_NAMES[Number(shown)] ?? `element ${shown ?? '?'}`} tab)`);
    }
    return !syncBattleFlag();
  }

  // Lone blue_btn in a popup_base (raid MVP, "Item used"): safe to press. Two
  // buttons (refill's black/blue) are left to their handler.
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

  // -------------------------------------------------------------------- UI --

  // Same look as the ability script's panel.
  const css = `
    #kh-host { position: fixed; top: 8px; right: 8px; z-index: 2147483647; width: 400px;
      max-height: 92vh; display: flex; flex-direction: column; background: rgba(0,0,0,.88);
      color: #ddd; font: 11px/1.35 Consolas, monospace; border: 1px solid #555;
      border-radius: 4px; }
    #kh-host * { box-sizing: border-box; }
    #kh-host button { background: #444; color: #ddd; border: 1px solid #666;
      border-radius: 3px; padding: 1px 7px; cursor: pointer; font: inherit; }
    #kh-host button:hover { filter: brightness(1.2); }
    #kh-host input, #kh-host select { background: #111; color: #eee; border: 1px solid #555;
      font: inherit; }
    #kh-host .hd { display: flex; gap: 4px; align-items: center; padding: 3px 6px;
      background: #222; user-select: none; cursor: move; touch-action: none; }
    #kh-host .hd .title { flex: 1; }
    #kh-host .dot { width: 7px; height: 7px; border-radius: 50%; background: #555; }
    #kh-host .dot.on { background: #2a6; }
    #kh-host .dot.busy { background: #e93; }
    #kh-host .bd { display: flex; flex-direction: column; gap: 4px; padding: 4px 6px;
      min-height: 0; overflow: auto; }
    #kh-host.collapsed .bd { display: none; }
    #kh-host .pts, #kh-host .stats { display: flex; gap: 10px; align-items: center; color: #aaa; }
    #kh-host .pts b, #kh-host .stats b { color: #eee; font-weight: normal; }
    #kh-host .battle { margin-left: auto; padding: 0 5px; border: 1px solid #555;
      border-radius: 3px; color: #888; }
    #kh-host .battle.on { color: #9f9; border-color: #2a6; }
    #kh-host .phase { color: #9f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #kh-host .rows { max-height: 150px; overflow-y: auto; border-top: 1px solid #333;
      border-bottom: 1px solid #333; }
    #kh-host .row { display: flex; align-items: center; gap: 7px; padding: 1px 0; }
    #kh-host .nm { width: 60px; text-transform: capitalize; color: #ddd; }
    #kh-host .meta { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #888; }
    #kh-host .tag { color: #aaa; }
    #kh-host .tag.max { color: #e93; }
    #kh-host .tag.skip { color: #f77; }
    #kh-host label.opt { display: flex; align-items: center; gap: 6px; color: #aaa; cursor: pointer; }
    #kh-host .btns { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    #kh-host button.go { background: #2a6; }
    #kh-host button.go.stop { background: #a33; }
    #kh-host .warn { color: #f77; }
    #kh-host .log { min-height: 60px; max-height: 25vh; overflow: auto; color: #9cf;
      border-top: 1px solid #444; padding-top: 4px; user-select: text; }
    #kh-host .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-host .log .err { color: #f77; }
    #kh-host .log .ok { color: #9f9; }
    #kh-host details.plans summary { color: #aaa; cursor: pointer; }
    #kh-host .plan-list { max-height: 220px; overflow-y: auto; border-top: 1px solid #333; }
    #kh-host .plan-hd, #kh-host .plan-grp, #kh-host .plan-row { display: flex; align-items: center;
      gap: 4px; padding: 1px 0; }
    #kh-host .plan-hd { color: #888; }
    #kh-host .plan-grp { color: #e93; border-top: 1px solid #333; margin-top: 2px; }
    #kh-host .plan-grp span, #kh-host .plan-hd span { flex: 1; }
    #kh-host .plan-row .nm { width: 52px; }
    #kh-host .plan-row .ttl { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      color: #ccc; }
    #kh-host .plan-list select, #kh-host .plan-hd b { width: 84px; font-weight: normal; }
  `;

  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };

  // As the ability script's panel: drag by the header (pointer capture keeps
  // moves coming when the cursor outruns it), double-click to go back to the
  // corner. Kept across loads and fully on screen; touching the bottom edge pins
  // the panel there, so expanding it opens upwards instead of off the frame.
  const POS_KEY = 'khHost.panelPos';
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

  // ------------------------------------------------------- battle scripts --

  // What each raid is fought with, by quest id: 'auto' or the id of a saved
  // recording (the ability script's khAbility.recordings). No entry: the boss's
  // remembered script, else Auto. The Leech column is the Leecher's store
  // (khRaid.planFor answers for the battles it joins, by the request's quest_id).
  const PLANS_KEY = 'khHost.scriptPlans';
  const LEECH_PLANS_KEY = 'khRaid.scriptPlans';
  const readMap = (key) => {
    try { return JSON.parse(store.get(key) || '{}') || {}; } catch (_) { return {}; }
  };
  const loadPlans = () => readMap(PLANS_KEY);
  const abilityRecordings = () => readMap('khAbility.recordings');

  // Asked by the ability script as it engages a battle (window.khHost.planFor):
  // { mode: 'auto' } | { mode: 'script', recId, name } | null. The battle is tied
  // to its quest by the /start response that named it, so a refused start
  // (which walks into some other open battle) and a leeched battle get none.
  const planned = new Map();
  const planFor = (battleId) => {
    if (battleId == null) return null;
    const id = String(battleId);
    if (planned.has(id)) return planned.get(id);
    const body = lastStart.body;
    if (!state.running || !body || body.cannot_progress_info || lastStart.questId == null
      || String(body.next_info?.id) !== id) return null;
    const choice = loadPlans()[lastStart.questId];
    let plan = null;
    if (choice === 'auto') {
      plan = { mode: 'auto' };
    } else if (choice) {
      const rec = abilityRecordings()[choice];
      if (rec?.text) plan = { mode: 'script', recId: choice, name: rec.name || choice };
      else log(`  quest ${lastStart.questId}: its script is no longer saved - default`, 'err');
    }
    planned.set(id, plan);
    if (plan) log(`  battle ${id}: ${plan.mode === 'script' ? `script "${plan.name}"` : 'Auto'}`);
    return plan;
  };

  // Party per boss, from the ability script's Map (khAbility.bossScripts[key]
  // .party). The key (enemy name + level) only exists in battle, so it is
  // learned per quest from the battle a start named: the ability script calls
  // noteBoss as it engages. khAbility.questBosses is shared with the Leecher.
  // Until a quest is learned, raid_info's name and level are tried.
  const QUEST_BOSSES_KEY = 'khAbility.questBosses';
  const bossGuess = (quest) => {
    const info = quest?.raid_info;
    return info?.enemy_name ? `${info.enemy_name} Lv${info.enemy_level ?? '?'}` : null;
  };
  const guesses = new Map();
  const noteBoss = (battleId, key) => {
    const questId = lastStart.questId;
    if (!key || questId == null || String(lastStart.body?.next_info?.id) !== String(battleId)) return;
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
  const partyForQuest = async (quest) => {
    const guess = bossGuess(quest);
    if (guess) guesses.set(quest.quest_id, guess);
    const key = readMap(QUEST_BOSSES_KEY)[quest.quest_id] || guess;
    const want = parseParty(key ? readMap('khAbility.bossScripts')[key]?.party : null);
    if (!want) return null;
    const id = (await partyList())[want.index];
    if (id == null) {
      log(`  party ${want.label} for ${key} is empty - keeping the default`, 'err');
      return null;
    }
    return { id, label: want.label, key };
  };

  // Rows group by boss level (raid_info.enemy_level) and difficulty, so one
  // pick covers every element of it; highraids group apart. Without raid_info,
  // the rank the raid needs.
  const levelOf = (q) => {
    const lv = q.raid_info?.enemy_level;
    const diff = q.difficulty ? ` ${q.difficulty}` : '';
    if (lv != null) return { key: `lv${lv}${diff}`, label: `Lv${lv}${diff}`, n: Number(lv) || 0 };
    const rank = q.limit_info?.rank ?? '?';
    return { key: `rank${rank}${diff}`, label: `rank ${rank}${diff}`, n: Number(rank) || 0 };
  };

  let planList = [];
  function renderPlans() {
    if (!els.plans || els.plans.contains(document.activeElement)) return;
    const stores = [PLANS_KEY, LEECH_PLANS_KEY];
    const maps = stores.map(readMap);
    const recs = abilityRecordings();
    const recordings = Object.entries(recs)
      .sort(([, a], [, b]) => (b.recordedAt || 0) - (a.recordedAt || 0));
    const groups = new Map();
    for (const bucket of planList) {
      for (const q of bucket.quests) {
        if (q.quest_id == null) continue;
        const lv = levelOf(q);
        const high = q.is_highraid === true;
        const key = `${high ? 'h' : ''}${lv.key}`;
        if (!groups.has(key)) {
          groups.set(key, { label: `${lv.label}${high ? ' high' : ''}`, n: lv.n, high, rows: [] });
        }
        groups.get(key).rows.push({ q, element: bucket.name });
      }
    }
    const select = (value, batch) => {
      const pick = document.createElement('select');
      const add = (val, text) => {
        const option = document.createElement('option');
        option.value = val;
        option.textContent = text;
        pick.appendChild(option);
      };
      if (batch) add('*', '-- all --');
      add('', 'default');
      add('auto', 'Auto');
      recordings.forEach(([id, rec]) => add(id, rec.name || id));
      if (value && value !== 'auto' && !recs[value]) add(value, '(deleted)');
      pick.value = batch ? '*' : (value || '');
      return pick;
    };
    const nameOf = (value) => (value === 'auto' ? 'Auto'
      : value ? (recs[value]?.name || value) : 'default');
    const setPlans = (key, questIds, value) => {
      const all = readMap(key);
      questIds.forEach((qid) => { if (value) all[qid] = value; else delete all[qid]; });
      store.set(key, JSON.stringify(all));
    };
    const summary = () => {
      const [host, leech] = stores.map((key) => Object.keys(readMap(key)).length);
      els.planSummary.textContent = `Scripts per raid (host ${host}, leech ${leech} set)`;
    };

    const header = document.createElement('div');
    header.className = 'plan-hd';
    header.innerHTML = '<span>raid</span><b>Host</b><b>Leech</b>';
    const sorted = [...groups.values()].sort((a, b) => (a.high - b.high) || (b.n - a.n));
    els.planList.replaceChildren(header, ...sorted.map((group) => {
      const box = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'plan-grp';
      const label = document.createElement('span');
      label.textContent = `${group.label} (${group.rows.length})`;
      head.appendChild(label);
      // One pick for every element of this level.
      stores.forEach((key, i) => {
        const batch = select('', true);
        batch.onchange = () => {
          if (batch.value === '*') return;
          setPlans(key, group.rows.map((r) => r.q.quest_id), batch.value);
          log(`${group.label}: ${i ? 'leech' : 'host'}, all ${group.rows.length} -> ${nameOf(batch.value)}`);
          batch.blur();
          renderPlans();
        };
        head.appendChild(batch);
      });
      box.appendChild(head);
      for (const { q, element } of group.rows) {
        const row = document.createElement('div');
        row.className = 'plan-row';
        const nm = document.createElement('span');
        nm.className = 'nm';
        nm.textContent = element;
        const ttl = document.createElement('span');
        ttl.className = 'ttl';
        const title = q.raid_info?.enemy_name || q.title || `quest ${q.quest_id}`;
        ttl.textContent = title;
        ttl.title = `${q.title || ''} (quest ${q.quest_id})`;
        row.append(nm, ttl);
        stores.forEach((key, i) => {
          const pick = select(maps[i][q.quest_id], false);
          pick.onchange = () => {
            setPlans(key, [q.quest_id], pick.value);
            log(`${element} ${title}: ${i ? 'leech' : 'host'} -> ${nameOf(pick.value)}`);
            summary();
          };
          row.appendChild(pick);
        });
        box.appendChild(row);
      }
      return box;
    }));
    summary();
  }

  const HIGHRAID_KEY = 'khHost.includeHighraid';

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'kh-host';
    root.innerHTML = `
      <div class="hd" title="Kéo để di chuyển, double-click để về góc phải">
        <span class="dot"></span><span class="title">Raid Hoster</span><button class="min">–</button>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> BP <b class="bp">--</b>
          Rank <b class="rank">--</b><span class="battle">not in battle</span></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt"><input type="checkbox" class="enter" checked>
          Walk the real screens (game picks party &amp; summon)</label>
        <label class="opt"><input type="checkbox" class="leech" checked>
          Party wiped: leech until my raid ends (needs the Leecher)</label>
        <label class="opt" title="Each highraid start spends a Demon Pillar">
          <input type="checkbox" class="highraid">Include high raids</label>
        <details class="plans"><summary>Scripts per raid</summary><div class="plan-list"></div></details>
        <div class="btns"><button class="go">Start Hosting</button>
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
      phase: root.querySelector('.phase'),
      rows: root.querySelector('.rows'),
      enter: root.querySelector('.enter'),
      leech: root.querySelector('.leech'),
      highraid: root.querySelector('.highraid'),
      plans: root.querySelector('.plans'),
      planSummary: root.querySelector('.plans summary'),
      planList: root.querySelector('.plan-list'),
      go: root.querySelector('.go'),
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
    els.leave.onclick = () => leaveBattleToHostList(currentBattleId());
    els.copy.onclick = copyLog;
    els.enter.checked = CONFIG.useScreens;
    els.enter.onchange = () => { CONFIG.useScreens = els.enter.checked; checkWarning(); };
    els.leech.checked = CONFIG.leechOnDefeat;
    els.leech.onchange = () => { CONFIG.leechOnDefeat = els.leech.checked; };
    const savedHighraid = store.get(HIGHRAID_KEY);
    if (savedHighraid != null) CONFIG.includeHighraid = savedHighraid === '1';
    els.highraid.checked = CONFIG.includeHighraid;
    // Read at every pick, so a change applies from the next raid on.
    els.highraid.onchange = () => {
      CONFIG.includeHighraid = els.highraid.checked;
      store.set(HIGHRAID_KEY, CONFIG.includeHighraid ? '1' : '0');
      const flagged = planList.flatMap((b) => b.quests).filter((q) => q.is_highraid === true).length;
      log(`high raids ${CONFIG.includeHighraid ? 'included' : 'skipped'} (${flagged} in list)`);
      if (!state.running) refresh().catch(() => {});
    };
    // The ability panel may have saved or dropped recordings since.
    els.plans.addEventListener('toggle', () => { if (els.plans.open) renderPlans(); });
  }

  function checkWarning() {
    if ((CONFIG.useScreens || CONFIG.enterBattle) && !abilityInstalled()) {
      els.warn.textContent = 'Ability script not detected - battles will be entered '
        + 'but nothing will fight them.';
      els.warn.style.display = '';
    } else if ((CONFIG.useScreens || CONFIG.enterBattle) && abilityState()?.mode === 'off') {
      els.warn.textContent = 'Ability script is Off - each hosted battle waits for you '
        + 'to play it by hand.';
      els.warn.style.display = '';
    } else {
      els.warn.style.display = 'none';
    }
  }

  function setPhase(text, busy = false) {
    state.phase = text;
    els.phase.textContent = text;
    els.dot.classList.toggle('busy', busy);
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

  function renderRows(list) {
    els.rows.innerHTML = '';
    const bulkTier = CONFIG.tier === 'bulk';
    for (const row of list) {
      const isMax = !bulkTier && keepsTop(row.name);
      const div = document.createElement('div');
      div.className = 'row';
      const label = row.skip ? 'skip'
        : (bulkTier ? 'bulk'
          : `${row.count}x ${isMax ? 'incl. top' : `-${CONFIG.difficultyOffset}`}`);
      div.innerHTML = `
        <span class="nm">${row.name}</span>
        <span class="meta">${row.meta}</span>
        <span class="tag ${row.skip ? 'skip' : (isMax ? 'max' : '')}">${label}</span>`;
      els.rows.appendChild(div);
    }
  }

  // ---------------------------------------------------------------- driver --

  async function refresh() {
    syncBattleFlag();
    // The ability script may install after this one.
    checkWarning();
    const [pts, acct, payload] = await Promise.all([questPoints(), me(), raidQuests()]);
    const rank = acct?.rank ?? acct?.player_info?.rank ?? null;
    els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    els.bp.textContent = `${pts.bp ?? '--'}/${pts.max_bp ?? '--'}`;
    els.rank.textContent = rank ?? '--';

    const list = buckets(payload);
    // With refill on, cost rules nothing out.
    const apLimit = CONFIG.refillAp ? null : pts.ap;
    planList = list;
    renderPlans();
    renderRows(list.map((b) => {
      const picks = pickQuests(b, rank, apLimit);
      const left = b.quests.filter((q) => hasAttempts(q) && hasItems(q)).length;
      const ranks = picks.map((q) => q.limit_info?.rank).filter((r) => r != null);
      const span = ranks.length > 1
        ? `rank ${ranks[0]}-${ranks[ranks.length - 1]}`
        : `rank ${ranks[0]}`;
      const ap = picks.reduce((sum, q) => sum + (q.quest_ap || 0), 0);
      return {
        name: b.name,
        count: picks.length,
        meta: picks.length ? `${span} - ${ap} AP total` : `${left} left, none usable`,
        skip: !picks.length
      };
    }));
    return { rank, ap: pts.ap, list };
  }

  // The ability script (priority or ability_script, same install guard) engages
  // any battle scene with an unseen __instanceId, so navigating hands the fight
  // over. It reports lastBattleId and status; walking out is this script's job.
  // ability_script adds `mode` and 'paused' / 'stopped' / 'off'
  // (abilityManual).
  async function waitForBattle(battleId) {
    const startedAt = Date.now();
    let deadline = startedAt + CONFIG.battleTimeoutMs;

    setPhase(`entering battle ${battleId}`, true);
    while (Date.now() < deadline && !state.abort) {
      if (syncBattleFlag() && state.battleId === battleId) break;
      await sleep(500);
    }
    if (state.abort) return 'aborted';
    if (state.battleId !== battleId) return 'never-entered';

    if (!abilityInstalled()) {
      setPhase('no fighter; leaving raid open', true);
      await sleep(CONFIG.unattendedGraceMs);
      syncBattleFlag();
      return 'unattended';
    }

    setPhase(`fighting battle ${battleId}`, true);
    // It polls every second; unclaimed well after that means never. Give up
    // early rather than wait out the battle timeout.
    const engageBy = Date.now() + CONFIG.engageWaitMs;
    let engaged = false;
    let lastNote = 0;
    let goneSince = null;
    let holdLogged = false;
    let manualNoted = null;
    let abortedSince = null;
    let leechTried = false;
    const support = { friends: false, all: false, openedAt: null, next: 0 };
    while (Date.now() < deadline) {
      if (state.abort) return 'aborted';
      const ownSupport = takeOverSupport();

      const st = abilityState();
      const manual = abilityManual(st, battleId);
      if (manual) {
        // A person has it: no timeout. Played out by hand, it ends as 'left'.
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (manualNoted !== manual) {
          log(`  ability script ${manual} on battle ${battleId}`
            + ' - waiting for you to finish it (or Resume / pick a mode)');
        }
      } else if (manualNoted) {
        log(`  ability script has battle ${battleId} again`);
      }
      manualNoted = manual;
      const holding = st?.lastBattleId === battleId && st.status === 'holding';
      if (holding && CONFIG.leechOnDefeat && !leechTried && leecher()) {
        leechTried = true;
        const leeched = await leechUntilRaidEnds(battleId);
        if (leeched) return leeched;
      }
      if (holding) {
        // Wiped party waiting out the raid; the ability script caps that
        // itself.
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (!holdLogged) {
          holdLogged = true;
          log(`  party down in battle ${battleId} - staying until the raid ends`);
        }
        if (ownSupport) {
          try { await sendRaidSupport(battleId, support); } catch (err) {
            log(`  help request failed: ${String(err).slice(0, 120)}`, 'err');
          }
        }
      }
      if (!engaged && st && st.lastBattleId === battleId) {
        engaged = true;
        log(`  ability script engaged battle ${battleId}`);
      }
      if (!engaged && !manual && Date.now() > engageBy) {
        log(`  ability script never engaged battle ${battleId}`
          + ` (status ${st?.status ?? 'none'}, on ${st?.lastBattleId ?? 'nothing'})`, 'err');
        return 'not-engaged';
      }

      let outcome = manual ? null : battleOutcome(battleId);
      if (outcome === 'aborted') {
        // Usually a hand-over (abortedGraceMs).
        abortedSince = abortedSince ?? Date.now();
        if (Date.now() - abortedSince < CONFIG.abortedGraceMs) outcome = null;
      } else {
        abortedSince = null;
      }
      if (outcome) {
        // Click it out rather than reload: reload re-POSTs /start, which a
        // finished battle rejects.
        log(`  battle ${battleId} finished: ${outcome}`);
        await leaveBattleToHostList(battleId);
        return outcome;
      }
      if (!syncBattleFlag() || state.battleId !== battleId) {
        goneSince = goneSince ?? Date.now();
        if (Date.now() - goneSince >= CONFIG.leftGraceMs) return 'left';
      } else {
        goneSince = null;
      }

      // Or a working run looks hung.
      if (Date.now() - lastNote > CONFIG.fightNoteMs) {
        lastNote = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        const reloads = st?.holding?.reloads;
        setPhase(holding
          ? `holding battle ${battleId} for the raid to end (${secs}s, ${reloads ?? 0} reloads)`
          : manual
            ? `battle ${battleId}: ability script ${manual}, waiting for you (${secs}s)`
            : `fighting battle ${battleId} (${secs}s)`, true);
      }
      await sleep(1000);
    }
    syncBattleFlag();
    return 'timeout';
  }

  async function hostAll() {
    const partyIds = await partyList();
    let { rank, ap, list } = await refresh();
    state.hosted = 0;
    planned.clear();
    state.completed = null;
    state.remaining = null;

    if (syncBattleFlag()) {
      const inBattle = state.battleId;
      log(`already in battle ${inBattle} - waiting for it to finish first`);
      const outcome = await waitForBattle(inBattle);
      log(`  battle ${inBattle}: ${outcome}`, outcome === 'win' ? 'ok' : '');
    }

    refillBudget = { left: CONFIG.refillAp ? CONFIG.maxRefillsPerRun : 0 };

    // Raids given up on this run (failed, refused, no battle), so a broken raid
    // isn't retried every pass. quest_id -> { element, rank, reason }.
    const blocked = new Map();
    const block = (bucket, quest, reason) => {
      blocked.set(quest.quest_id, { element: bucket.name, rank: quest.limit_info?.rank, reason });
    };
    let stopReason = null;
    // A stop that leaves a quest open: the list can't be called cleared, the
    // attempt is spent while its battle is unresolved.
    let unresolved = false;
    const halt = (reason, leavesQuestOpen = false) => {
      stopReason = reason;
      unresolved = unresolved || leavesQuestOpen;
      return true;
    };
    let stopRun = false;

    // Elements in tab order, each drained before the next (host.py): lowest
    // raid left, fight, come back, re-read. The list is re-read after every
    // host: a bulk start spends that raid in every element at once, which shows
    // up as remaining_challenge_count 0.
    const order = list.map((b) => b.key);
    for (const key of order) {
      if (stopRun) break;
      let hostedHere = 0;

      // Show the element's list first, as a player clicks its tab.
      const shown = list.find((b) => b.key === key);
      if (shown && CONFIG.useScreens && !state.abort) {
        setPhase(`${shown.name}: opening its raid list`, true);
        let how;
        try { how = await selectElementTab(shown.elementType); } catch (err) {
          how = `failed: ${String(err).slice(0, 80)}`;
        }
        log(`${shown.name}: raid list (${how})`);
      }

      // `continue` retries this element; giving up puts the raid in `blocked`
      // first.
      while (!stopRun) {
        if (state.abort) { stopRun = halt('stopped by you'); break; }
        if (state.hosted >= CONFIG.maxHostsPerRun) {
          stopRun = halt(`reached maxHostsPerRun (${CONFIG.maxHostsPerRun})`);
          break;
        }

        const bucket = list.find((b) => b.key === key);
        if (!bucket) break;

        setPhase(`${bucket.name}: checking`);

        // Ask before walking screens to a start the server will refuse. An
        // unclaimed result can hold the quest open: claim, then ask again.
        let open = null;
        try { open = await questInProgress(); } catch (_) { open = null; }
        if (open && await claimPendingResults()) {
          try { open = await questInProgress(); } catch (_) { open = null; }
        }
        // Still in a battle, likely this run's own: fight it out, then look
        // again.
        if (open && syncBattleFlag()) {
          const inBattle = state.battleId;
          log(`  quest ${open.a_quest_id} is open and battle ${inBattle} is up - finishing it first`);
          const outcome = await waitForBattle(inBattle);
          log(`  battle ${inBattle}: ${outcome}`, outcome === 'win' ? 'ok' : '');
          if (state.abort) { stopRun = halt('stopped by you'); break; }
          await claimPendingResults();
          // A raid blocked as "no battle appeared" likely was this battle.
          for (const [id, b] of blocked) {
            if (b.reason.startsWith('no battle appeared')) blocked.delete(id);
          }
          try { ({ rank, ap, list } = await refresh()); } catch (_) { /* keep the old view */ }
          try { open = await questInProgress(); } catch (_) { open = null; }
          if (!open) continue;
        }
        if (open) {
          stopRun = halt(`quest ${open.a_quest_id} (${open.type}) still in progress`, true);
          break;
        }

        const queue = pickQuests(bucket, rank, CONFIG.refillAp ? null : ap)
          .filter((q) => !blocked.has(q.quest_id));
        const quest = queue[0];
        if (!quest) {
          log(`${bucket.name}: ${hostedHere ? `done, ${hostedHere} hosted` : 'nothing hostable'}`
            + ` (${whyNothing(bucket, rank, blocked)})`);
          break;
        }

        const policy = CONFIG.tier === 'bulk'
          ? 'bulk tier'
          : (keepsTop(bucket.name)
            ? 'incl. top' : `top-${CONFIG.difficultyOffset}`);
        const questRank = quest.limit_info?.rank;
        log(`${bucket.name}: rank ${questRank} (${policy}), ${quest.quest_ap} AP`
          + `, ${queue.length} queued`);

        // Top up first, not three navigations later.
        ap = await ensureAp(quest.quest_ap ?? 0, refillBudget);
        if (quest.quest_ap != null && ap < quest.quest_ap) {
          log(`  need ${quest.quest_ap} AP, have ${ap} - skipping`, 'err');
          block(bucket, quest, 'not enough AP');
          continue;
        }

        let battleId = null;
        // The Map's party for this boss, if it has one.
        let wanted = null;
        try { wanted = await partyForQuest(quest); } catch (err) {
          log(`  party lookup failed: ${String(err).slice(0, 80)}`, 'err');
        }
        if (wanted) log(`  party ${wanted.label} (${wanted.key})`);

        if (CONFIG.useScreens) {
          // Already on the raid list: stay, so the tab isn't reset.
          setPhase(`${bucket.name}: raid list`, true);
          if (!onHostList()) {
            try { await navigateToHostList(); } catch (err) {
              log(`  q_011 failed: ${String(err).slice(0, 120)}`, 'err');
              block(bucket, quest, 'raid list navigation failed'); continue;
            }
            await sleep(CONFIG.screenDwellMs + CONFIG.walkStepDelayMs);
          }
          if (state.abort) { stopRun = halt('stopped by you'); break; }

          // Through the raid list, so the bulk confirm comes up.
          setPhase(`${bucket.name}: selecting raid`, true);
          let reached = 'skipped';
          if (CONFIG.useRaidListPath) {
            try {
              reached = await startViaRaidList(quest, bucket.elementType);
            } catch (err) {
              reached = `threw: ${String(err).slice(0, 80)}`;
            }
            if (reached !== 'on-setup') log(`  raid list path: ${reached}`);
          }
          if (state.abort) { stopRun = halt('stopped by you'); break; }
          // The q_002 side door would raise the same refill popup.
          if (reached.startsWith('refill declined')) {
            block(bucket, quest, reached);
            continue;
          }

          // Fallback: q_002 directly. Hosts, but skips the bulk confirm.
          if (reached !== 'on-setup') {
            setPhase(`${bucket.name}: party / summon setup`, true);
            try { await navigateToSetup(quest); } catch (err) {
              log(`  q_002 failed: ${String(err).slice(0, 120)}`, 'err');
              block(bucket, quest, 'setup navigation failed'); continue;
            }
            // A slow build outlasted a fixed wait (recorded: not-on-setup).
            await waitFor(onSetupScreen, CONFIG.setupWaitMs);
            await sleep(CONFIG.screenDwellMs + CONFIG.walkStepDelayMs);
          }
          if (state.abort) { stopRun = halt('stopped by you'); break; }

          setPhase(`${bucket.name}: starting`, true);
          await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
          // Each navigation rebuilds the api singletons
          // (kh.dictx.injectDependent) and drops hooks on the old instance:
          // re-arm here.
          watchQuestStarts();
          resetLastStart();
          const pressed = await startFromSetupScreen(wanted?.id ?? null);
          if (pressed !== 'started') {
            log(`  could not start from q_002: ${pressed}`, 'err');
            log('  run khHost.inspectScene() here and share the widget list', 'err');
            block(bucket, quest, `start failed: ${pressed}`);
            continue;
          }

          // Wait for the battle the start response named, or a refusal hands us
          // the open one and it counts as a host. Compared as strings:
          // getBattleId() may not be a number.
          let refused = null;
          const appearBy = Date.now() + CONFIG.battleAppearMs;
          while (Date.now() < appearBy && !state.abort) {
            refused = lastStart.body?.cannot_progress_info || null;
            if (refused) break;
            const started = lastStart.body?.next_info?.id ?? null;
            const scene = currentBattleId();
            if (started != null && scene != null && String(scene) === String(started)) {
              battleId = scene;
              break;
            }
            await sleep(500);
          }
          // No refusal: only a refusal hands over someone else's battle, so
          // this one is ours.
          if (!refused && battleId == null && syncBattleFlag()) {
            log(`  start named battle ${lastStart.body?.next_info?.id ?? '?'}`
              + `, scene is ${state.battleId} - taking it`);
            battleId = state.battleId;
          }
          // Started server-side but the client never got there (recorded: the
          // run then stopped on the open quest). Go in as the client would.
          const named = lastStart.body?.next_info?.id ?? null;
          if (!refused && battleId == null && named != null && !state.abort) {
            log(`  battle ${named} started but its scene never came - going to it`);
            try { navigateToBattle(lastStart.body, quest.quest_id); } catch (err) {
              log(`  navigate failed: ${String(err).slice(0, 120)}`, 'err');
            }
            if (await waitFor(() => String(currentBattleId()) === String(named),
              CONFIG.battleAppearMs)) {
              battleId = currentBattleId();
            }
          }
          if (refused) {
            log(`  refused: ${refused.data?.reason || refused.type}`, 'err');
            if (refused.type === 'has_quest_in_progress') {
              // One open quest per account: every later element would be
              // refused too.
              stopRun = halt('a quest is already open - finish or retire it first', true);
              break;
            }
            block(bucket, quest, `refused: ${refused.data?.reason || refused.type}`);
            continue;
          }
          if (battleId == null) {
            log(`  start pressed but no battle appeared (start named ${
              lastStart.body?.next_info?.id ?? 'nothing'})`, 'err');
            block(bucket, quest, 'no battle appeared');
            continue;
          }
          state.hosted += 1;
          hostedHere += 1;
          log(`  hosted -> battle ${battleId}${
            lastConfirmPopup ? ` (via ${lastConfirmPopup})` : ''}`, 'ok');
        } else {
          // Direct API: party and summon must be supplied.
          const episode = (quest.episodes || [{}])[0];
          const supList = await supporters(
            episode.previous_support_summon_element_type ?? bucket.elementType);
          const p = hostParams(quest, supList, partyIds, bucket.elementType);
          if (wanted) p.partyId = wanted.id;
          if (!p.questId || !p.partyId || !p.summonId) {
            log(`${bucket.name}: incomplete params, skipped`, 'err');
            block(bucket, quest, 'incomplete params');
            continue;
          }
          setPhase(`hosting ${bucket.name} (rank ${p.rank})`, true);
          let startRes;
          try {
            await selectParty(p.partyId);
            await sleep(jitter(400));
            startRes = await startQuest(
              p.questId, p.partyId, p.summonId, p.elementType, episode.num ?? 1);
          } catch (err) {
            log(`  failed: ${String(err).slice(0, 120)}`, 'err');
            block(bucket, quest, 'start API failed');
            continue;
          }
          battleId = startRes?.next_info?.id;
          // apiABattles' http, which watchQuestStarts doesn't see: planFor
          // matches the battle to its quest through this.
          lastStart.questId = p.questId;
          lastStart.body = startRes;
          state.hosted += 1;
          hostedHere += 1;
          log(`  hosted -> battle ${battleId}`, 'ok');
          if (CONFIG.enterBattle && battleId) {
            try { navigateToBattle(startRes, p.questId); } catch (err) {
              log(`  navigate failed: ${String(err).slice(0, 120)}`, 'err');
            }
          }
        }

        if (battleId != null && (CONFIG.useScreens || CONFIG.enterBattle)) {
          const outcome = await waitForBattle(battleId);
          // Outcomes that leave the quest open, blocking every later start.
          const stuck = ['unattended', 'timeout', 'never-entered',
                         'not-engaged', 'stalled'].includes(outcome);
          log(`  battle ${battleId}: ${outcome}`,
              outcome === 'win' ? 'ok' : (stuck ? 'err' : ''));
          if (state.abort) { stopRun = halt('stopped by you'); break; }
          if (stuck) {
            // Hosted but never finished; carrying on would only collect
            // refusals.
            stopRun = halt(`battle ${battleId} never finished (${outcome})`
              + ' - its quest stays open and blocks every other start', true);
            break;
          }
          // Walked out before the result screen: claim it now.
          await claimPendingResults();
        }

        // AP changed and a bulk start spends this raid in every element:
        // re-read.
        try {
          ({ rank, ap, list } = await refresh());
          const here = list.find((b) => b.key === key);
          if (here) {
            const next = pickQuests(here, rank, CONFIG.refillAp ? null : ap)
              .filter((q) => !blocked.has(q.quest_id));
            log(`  ${here.name}: ${next.length ? `${next.length} still to host` : 'done'}`
              + ` (${here.quests.filter((q) => hasAttempts(q) && hasItems(q)).length}`
              + ' raids with attempts left)');
          }
        } catch (_) { /* keep the previous view; `blocked` stops a tight retry */ }

        setPhase('waiting');
        await sleep(jitter(CONFIG.delayMs));
      }
    }

    setPhase('idle');

    // `done` means the list is done, not that the loop exited. Recount: an
    // aborted, capped or blocked run leaves raids behind. `blocked` raids are
    // counted apart (hostable, not by this run).
    let left = null;
    let openNames = [];
    try {
      const { rank: finalRank, list: finalList } = await refresh();
      left = remainingRaids(finalList, finalRank, blocked);
      // Still wanted and not given up on: the walk saw a different list.
      openNames = finalList.flatMap((b) => pickQuests(b, finalRank, null)
        .filter((q) => !blocked.has(q.quest_id))
        .map((q) => `${b.name} rank ${q.limit_info?.rank}`));
    } catch (err) {
      log(`could not verify what is left: ${String(err).slice(0, 120)}`, 'err');
    }

    // Cleared is about the list, not the exit, except a stop that left a quest
    // open (`unresolved`).
    state.remaining = left ? left.open + left.blocked : null;
    state.completed = left != null && state.remaining === 0 && !unresolved;

    const hosted = `${state.hosted} raid(s) hosted`;
    if (state.completed) {
      log(`done - all raids cleared, ${hosted}`, 'ok');
    } else if (left == null) {
      log(`stopped - ${stopReason || 'list unverified'}, ${hosted}`, 'err');
    } else {
      const rest = [
        left.open ? `${left.open} still hostable` : null,
        left.blocked ? `${left.blocked} blocked this run` : null
      ].filter(Boolean).join(', ') || 'nothing left';
      log(`stopped - ${stopReason || 'walk ended early'}; ${hosted}, ${rest}`, 'err');
      for (const b of blocked.values()) {
        log(`  blocked: ${b.element} rank ${b.rank} - ${b.reason}`, 'err');
      }
      if (openNames.length) log(`  still open: ${openNames.join(', ')}`, 'err');
    }
    setPhase(state.completed ? 'all raids cleared' : 'idle');
  }

  async function start() {
    if (state.running) return;
    if (!apiReady()) {
      log('game not ready in this frame', 'err');
      return;
    }
    state.running = true;
    state.abort = false;
    els.go.textContent = 'Stop';
    els.go.classList.add('stop');
    els.dot.classList.add('on');
    try {
      await hostAll();
    } catch (err) {
      // A throw never reached hostAll's verdict: claim nothing.
      state.completed = false;
      log(String(err).slice(0, 200), 'err');
    } finally {
      releaseSupport();
      state.running = false;
      state.abort = false;
      els.go.textContent = 'Start Hosting';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      if (!state.completed) setPhase('idle');
    }
  }

  function stop() {
    if (!state.running) return;
    state.abort = true;
    log('stopping after the current step...');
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
    // kh.createInstance exists before the api classes are registered; asking
    // early throws "apiABattles is not defined".
    setPhase('waiting for the game to load');
    while (!apiReady()) await sleep(2000);
    setPhase('idle');
    try { watchQuestStarts(); } catch (err) {
      log(`could not watch quest starts: ${String(err).slice(0, 120)}`, 'err');
    }
    window.khHost = {
      start, stop, refresh, CONFIG, state, pickQuest, pickQuests, usableQuests,
      remainingRaids, planFor, loadPlans, noteBoss, partyForQuest,
      navigateToHostList, navigateToSetup, startFromSetupScreen, startViaRaidList,
      selectElementTab, visibleListElement,
      navigateToBattle, pressWidget, findVisibleWidget, supporterPanels, inspectScene,
      dumpPopups, visiblePopupNodes, popupLayerNode, popupButtons,
      syncBattleFlag, battleOutcome, abilityState, pressStartConfirm, questInProgress,
      pressAdvance, leaveBattleToHostList, onHostList, onSetupScreen,
      advanceButtons, clickCanvas,
      ensureAp, apGainItems, unverifiedResults, claimPendingResults,
      get lastConfirmPopup() { return lastConfirmPopup; }
    };
    log(`ready${abilityInstalled() ? ' (ability script detected)' : ''}`);
    try {
      await refresh();
    } catch (err) {
      log(`could not read account data: ${String(err).slice(0, 120)}`, 'err');
    }
  })();
})();
