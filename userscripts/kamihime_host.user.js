// ==UserScript==
// @name         Kamihime Raid Hoster
// @namespace    local.kamihime.tools
// @version      1.13.1
// @description  Hosts every available raid per element by driving the real screens, letting the game supply its remembered party and summon.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';

  if (window.__khHosterInstalled) return;
  window.__khHosterInstalled = true;

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // Which slice of each element's raid list to host from.
    //   'all'    -- every hostable raid, hardest first, minus the top
    //               `difficultyOffset` outside maxDifficultyElements (default;
    //               with the offset at 0 that is every raid in every element).
    //   'bulk'   -- only the four lowest raids, the ones the game can start in
    //               bulk across every element at once.
    //   'single' -- the original host.py policy: one raid per element.
    tier: 'all',
    // Raids at or below this required rank are the bulk tier: lower Ragnarok
    // (80), Ultimate (50), Expert (30), Standard (15). Above it every raid is
    // item-gated (required_item is a one-entry array) and starts one element at
    // a time -- phantom's three raids are all above, so it has no bulk tier.
    bulkMaxRank: 80,
    // Which of the bulk tier to take, hardest first ('bulk' only; 'all' hosts
    // every bulk raid). 0 is the lower Ragnarok.
    bulkOffset: 0,
    // Which end of the element to host from.
    //   'lowest-first' -- host.py's order: take the easiest raid still
    //                     available, clear it, come back, repeat (default).
    //   'hardest-first' -- the reverse.
    order: 'lowest-first',
    // Elements whose HARDEST raid is hosted too; everywhere else the top
    // `difficultyOffset` are skipped and the rest are still hosted. host.py had
    // no such exception -- it kept the top raid of EVERY element -- so set this
    // to [] and the offset to 1 to match it exactly. The offset is 0 by default:
    // every available raid is hosted, top included, and this list is moot.
    maxDifficultyElements: ['light', 'wind', 'phantom'],
    difficultyOffset: 0,
    // What to do when dodging the top leaves an element with nothing: false skips
    // the element outright, which is the point of dodging. True hosts the top one
    // anyway, which quietly defeats it for any element that has only one raid.
    // maxDifficultyElements is unaffected -- those keep their top raid either way.
    hostTopIfOnlyOption: false,
    // Ceiling on one Start Hosting run. Elements are walked in tab order and each
    // one is drained before the next: host the lowest raid still available,
    // fight it, come back, re-read the list, repeat until nothing is left.
    maxHostsPerRun: 40,
    // Drive the real screens (raid list -> setup -> battle) instead of firing
    // the start API. This is what lets the GAME choose the party and support
    // summon: the setup screen restores whatever you picked last time.
    useScreens: true,
    // Purely so the flow is watchable; nothing depends on it.
    screenDwellMs: 1400,
    // Pause between UI steps inside a screen. This one matters: a widget pressed
    // while its popup is still animating in swallows the touch.
    stepDelayMs: 900,
    // How long to wait for the whole start-confirmation CHAIN -- a high-tier raid
    // raises the start check and then the attribute-resistance caution.
    confirmWaitMs: 15000,
    // Extra pause after every discrete step of the walk (navigation, tab switch,
    // row touch, confirm press), ON TOP of stepDelayMs, so the walk can be slowed
    // without retuning the popup timings.
    walkStepDelayMs: 1200,
    // How long the raid-list path waits to land on the setup screen. Must exceed
    // the confirm chain plus a scene build, or the run falls back to the q_002
    // shortcut and loses the bulk-raid setup.
    setupWaitMs: 20000,
    // Drive q_011 the way a player does instead of jumping to the setup screen.
    // This is what raises the bulk-raid confirmation on the low-tier raids.
    useRaidListPath: true,
    // Drive the cocos UI into each hosted battle so the ability script engages.
    enterBattle: true,
    // Cap on a fight. Does not run while the ability script reports 'holding' (a
    // wiped party waiting out the raid) -- that has its own cap, holdMaxMs.
    battleTimeoutMs: 12 * 60 * 1000,
    // How long a started raid gets to show up as the battle scene. The confirm
    // chain plus the battle scene build can run past 15s.
    battleAppearMs: 45000,
    // How long the battle scene may be missing before the battle counts as left.
    // A reload swaps the scene out, so a single miss is not a departure.
    leftGraceMs: 4000,
    // How long to give the ability script to claim a battle we just entered. It
    // polls once a second, so anything beyond this means it is not coming.
    engageWaitMs: 45000,
    // How often the phase line is refreshed while a fight runs, so a long battle
    // does not look like a hang.
    fightNoteMs: 15000,
    // Leaving a finished battle. The client's own chain is
    //   next/OK -> POST /a_quests/{id}/next_state -> POST /a_battles/{id}/result
    //   -> reward screens
    // so the OK presses are what actually close the quest out -- nothing is
    // claimed until they land. leaveBattlePresses covers the reward screens,
    // which sit OUTSIDE the battle scene; after them the raid list is navigated
    // to outright rather than trusting where the chain ended up.
    leaveBattleMs: 90000,
    leaveBattlePresses: 10,
    // How long to wait for the raid result screen (MVP popup, then "Return to
    // raid quest") to build before falling back to navigating to q_011.
    resultScreenWaitMs: 20000,
    // Press ceilings, per button and for the canvas-tap fallback.
    maxPressesPerButton: 3,
    maxCanvasTaps: 2,
    // Grace period when no ability script is present to fight for us.
    unattendedGraceMs: 8000,
    delayMs: 2500,
    // Which support-eidolon row to take. 0 is your own support, so 1 is the
    // first friend -- what host.py clicked.
    supporterIndex: 1,
    // Spend AP items when a raid costs more than is on hand (host.py's
    // handle_refill), capped and restricted because these are real consumables.
    refillAp: true,
    // Half Elixir (item_id 7, +81 AP) ONLY. Elixir (item_id 6, +156 AP) is
    // deliberately absent: there are only a handful and they are not for hosting.
    refillItemIds: [7],
    // The same restriction for the in-game refill popup, which lists items by
    // name: only a row whose text contains one of these gets its Use pressed.
    refillItemNames: ['Half Elixir'],
    maxRefillsPerRun: 4
  };

  // --------------------------------------------------------- runtime state --

  const state = {
    running: false, abort: false, hosted: 0, phase: 'idle',
    // Outcome of the last run: whether the list was actually emptied, and how
    // many raids this policy would still take. Both null until a run finishes.
    completed: null, remaining: null,
    // Whether the cocos scene is a battle, and which one; on `state` so
    // khHost.state.inBattle answers it without poking at the scene graph.
    inBattle: false, battleId: null
  };
  const els = {};

  // --------------------------------------------------------------- helpers --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base) => base + Math.random() * base;

  const api = () => kh.createInstance('apiABattles');
  // True once the game has registered the api classes this script resolves.
  const apiReady = () => {
    try {
      return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
        && !!kh.createInstance('apiAQuests');
    } catch (_) { return false; }
  };
  const unwrap = (res) => res?.body ?? res;
  const httpGet = async (url, json) =>
    unwrap(await api()._http.get(json ? { url, json } : { url }));
  const httpPost = async (url, json) =>
    unwrap(await api()._http.post(json ? { url, json } : { url }));

  // ------------------------------------------------------------------ data --

  const questPoints = async () =>
    (await httpGet('/a_players/me/quest_points'))?.quest_points || {};
  const me = async () => await httpGet('/a_players/me');
  const partyList = async () => (await httpGet('/a_parties/list'))?.a_party_ids || [];
  const supporters = async (elementType) =>
    (await httpGet('/a_summons/supporters', { element_type: elementType }))?.data || [];
  const raidQuests = async () => await httpGet('/a_quests', { type: 'raid' });

  const selectParty = async (partyId) =>
    unwrap(await kh.createInstance('apiAParties').changeDeck(partyId));

  // POST /a_quests/{id}/start
  //   -> { is_own_raid, a_quest_id, option_id, next_info: { id, next_kind } }
  const startQuest = async (questId, partyId, summonId, elementType, episodeNum) =>
    await httpPost(`/a_quests/${questId}/start`, {
      type: 'raid',
      a_party_id: partyId,
      support_a_summon_id: summonId,
      support_summon_tab_element_type: elementType,
      episode_num: episodeNum
    });

  // When the screens drive the flow the client makes the /start call, so this
  // script never sees its response -- and that response is the only place the
  // refusal shows up. The server answers 200 with
  //   cannot_progress_info: { type: "has_quest_in_progress", data: { reason } }
  // when a quest is already open, and the client then walks us into THAT battle.
  // By battle id alone a refusal is indistinguishable from a successful host, so
  // the post is observed instead.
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
        // A Q promise is thenable, so this works without pulling in Q itself.
        Promise.resolve(out).then((res) => { lastStart.body = unwrap(res); }, () => {});
      }
      return out;
    };
  }

  // The quest currently open on the account, or null: the client's own check,
  // the one QuestPanelController._verifyQuestInProgress runs before it will open
  // a raid. aQuestInfo caches its fetch behind a promise, so the force flag
  // matters -- the cached copy predates anything this script started. Only one
  // quest may be open at a time, which is what every has_quest_in_progress
  // refusal is really reporting.
  const questInProgress = async () => {
    const info = kh.createInstance('aQuestInfo');
    await info.get(true);
    return info.getInProgressQuest();
  };

  // Finished raids whose result was never claimed (raid.py's unconfirmed.png ->
  // batch_check.png). A raid finished by others while our party was down, and
  // walked out of without reaching its result screen, lands here, and until it
  // is claimed it can still read as the quest in progress.
  const unverifiedResults = async () => {
    const inst = api();
    const payload = typeof inst.getUnverifiedList === 'function'
      ? unwrap(await inst.getUnverifiedList())
      : await httpGet('/a_battles', { kind: 'unverified' });
    return (Array.isArray(payload?.data) ? payload.data : []).filter((e) => e && typeof e === 'object');
  };

  const claimPendingResults = async () => {
    let pending = [];
    try { pending = await unverifiedResults(); } catch (_) { return 0; }
    if (!pending.length) return 0;
    const inst = api();
    try {
      if (typeof inst.confirmAllBattleResults === 'function') await inst.confirmAllBattleResults();
      else await httpPost('/a_battles/results');
    } catch (err) {
      log(`  claiming ${pending.length} result(s) failed: ${String(err).slice(0, 100)}`, 'err');
      return 0;
    }
    log(`  claimed ${pending.length} pending result(s)`, 'ok');
    return pending.length;
  };

  // ------------------------------------------------------------- AP refill --

  // What the refill popup itself drives: /a_items?type=ap_gain lists the AP
  // items, POST /a_items/{a_item_id}/use spends one. useItem takes the INVENTORY
  // id (a_item_id), which differs per account, so the list has to be read --
  // only item_id is stable.
  const apGainItems = async () =>
    unwrap(await kh.createInstance('apiAItems').getApGain())?.data || [];

  const useApItem = async (aItemId, num = 1) =>
    unwrap(await kh.createInstance('apiAItems').useItem(aItemId, num));

  // Ensure `cost` AP is on hand, spending refill items if allowed; returns the AP
  // actually available afterwards so the caller decides whether to skip. `budget`
  // is shared across the run, so the cap is per-run and not per-element.
  async function ensureAp(cost, budget) {
    let pts = await questPoints();
    if ((pts.ap ?? 0) >= cost || !CONFIG.refillAp) return pts.ap ?? 0;

    const items = (await apGainItems())
      .filter((i) => CONFIG.refillItemIds.includes(i.item_id));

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
      await sleep(CONFIG.stepDelayMs);
      // recovered_amount is NOT the gain: it is the AP you would have after
      // using one (seen live: AP 71, Half Elixir 146, Elixir 221). Log the real
      // before/after instead.
      const before = pts.ap ?? 0;
      pts = await questPoints();
      log(`  refill: ${item.name}, AP ${before} -> ${pts.ap ?? '?'}, ${item.num} left`);
      els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    }
    return pts.ap ?? 0;
  }

  // ------------------------------------------------------------- selection --

  // raid_quest_lists is keyed by ELEMENT TYPE, not by tab order, and the two
  // disagree in three places: 4 is dark and 5 is light (not the other way
  // round), phantom is 8, and 6 is a bucket q_011 has no tab for at all -- the
  // 0 AP guardian leftovers. q_011 reconciles this with
  //   _tabNumberToElementType(t) { return 8 === t ? 6 : t }
  // i.e. element type 8 is drawn in tab_6_node. Anything missing from this map
  // has no tab, so it is not hostable from the raid list and is skipped.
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

  // Everything this account could still host in one element, hardest first: a
  // higher limit_info.rank is the harder raid. The API hands back every raid in
  // one payload, so host.py's down-arrow paging has no equivalent here, and
  // remaining_challenge_count is what raid_hook stood in for.
  const usableQuests = (bucket, myRank, myAp) => bucket.quests
    .filter((q) => {
      const limit = q.limit_info || {};
      if (!limit.remaining_challenge_count) return false;
      if (myRank != null && limit.rank != null && limit.rank > myRank) return false;
      if (myAp != null && q.quest_ap != null && q.quest_ap > myAp) return false;
      return true;
    })
    .sort((a, b) => (b.limit_info?.rank || 0) - (a.limit_info?.rank || 0));

  // Whether an element hosts its hardest raid: always with no offset, otherwise
  // only inside maxDifficultyElements.
  const keepsTop = (name) =>
    CONFIG.difficultyOffset <= 0 || CONFIG.maxDifficultyElements.includes(name);

  // Every raid to host in one element, in order. With a difficultyOffset the top
  // is dropped outside maxDifficultyElements -- that list alone decides it, so
  // light/wind/phantom keep theirs and fire/water/thunder/dark lose theirs.
  // Everything below the cut is hosted regardless of element.
  const pickQuests = (bucket, myRank, myAp) => {
    const usable = usableQuests(bucket, myRank, myAp);
    if (!usable.length) return [];

    if (CONFIG.tier === 'bulk') {
      const bulk = usable.filter((q) => (q.limit_info?.rank ?? 0) <= CONFIG.bulkMaxRank);
      // No fallback to the harder raids on purpose: an element with nothing left
      // in the bulk tier should be skipped, not quietly escalated to a
      // single-element start on a raid this mode was meant to avoid.
      if (!bulk.length) return [];
      return [bulk[Math.min(CONFIG.bulkOffset, bulk.length - 1)]];
    }

    const keepTop = keepsTop(bucket.name);
    let list = usable;
    if (!keepTop) {
      list = usable.slice(CONFIG.difficultyOffset);
      // Dodging the top left nothing at all -- an element with a single raid.
      if (!list.length) list = CONFIG.hostTopIfOnlyOption ? usable.slice(0, 1) : [];
    }

    // 'default' is the old name for the one-raid-per-element policy.
    if (CONFIG.tier === 'single' || CONFIG.tier === 'default') return list.slice(0, 1);
    // host.py drained an element from the BOTTOM: it clicked the last raid_hook
    // occurrence in a hardest-first list, i.e. the easiest raid still available,
    // fought it, came back and counted again. `usable` is hardest-first, so
    // reversing it is that order.
    return CONFIG.order === 'hardest-first' ? list : list.slice().reverse();
  };

  // Why an element's queue came back empty, as counts per reason, lowest raid
  // first in the same terms pickQuests applies them.
  const whyNothing = (bucket, myRank, blocked) => {
    const counts = {};
    const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
    const usable = usableQuests(bucket, myRank, null);
    const picked = new Set(pickQuests(bucket, myRank, null).map((q) => q.quest_id));
    for (const q of bucket.quests) {
      const limit = q.limit_info || {};
      if (!limit.remaining_challenge_count) bump('no attempts left');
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

  // Back-compat for the console and anything that only wants the next one.
  const pickQuest = (bucket, myRank, myAp) => pickQuests(bucket, myRank, myAp)[0] || null;

  // What this policy would still host across every element, split into live
  // targets and raids the caller has given up on. AP is deliberately NOT a
  // filter here: a raid that is merely unaffordable right now is still a raid
  // left, and counting it out would let a run that simply ran dry claim the
  // list was cleared. `blocked` may be omitted.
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

  const hostParams = (quest, supporterList, partyIds, elementType) => {
    const episode = (quest.episodes || [{}])[0];
    const element = episode.previous_support_summon_element_type
      ?? elementType ?? quest.recommended_element_type;
    const partyId = episode.previous_a_party_id ?? partyIds.find((p) => p);
    const chosen = supporterList[CONFIG.supporterIndex] || supporterList[0] || null;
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
  const currentBattleId = () => {
    const s = runningScene();
    return s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
  };
  const abilityState = () => window.__kamihimeAbilityPriority || null;
  const abilityInstalled = () => !!window.__kamihimeAbilityPriorityInstalled;

  // Statuses that mean the ability script is still working on the battle it has
  // claimed. This gate is not cosmetic: the ability script points lastBattleId at
  // a NEW battle the moment it engages, but only overwrites `result` when that
  // fight RETURNS -- so for the whole duration of every battle after the first,
  // lastBattleId and result describe different battles. Reading the pair without
  // this check saw the previous raid's `won` on a fight that had just started and
  // walked the hoster straight back out of it.
  //
  // Newer ability scripts null `result` on engage, which fixes it at the source;
  // this gate is what makes an older one safe too.
  // 'holding' is a wiped raid party waiting for the raid to end (ability script
  // 2.0+); the battle is not over and must not be walked out of.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding'];
  const abilityBusy = (st) => !st.status || ABILITY_BUSY.includes(st.status);

  // The ability script's result for THIS battle, or null if it has none to give
  // yet. Never returns a result that belongs to an earlier battle.
  const abilityResultFor = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId || abilityBusy(st)) return null;
    return st.result || null;
  };

  // Terminal outcome per the ability script, or null while it is still fighting.
  // Its `status` alone is not enough: it settles to 'complete' for a defeat
  // exactly as for a clear. The win is `result.won`, the wipe `result.defeated`.
  const battleOutcome = (battleId) => {
    const st = abilityState();
    if (!st || st.lastBattleId !== battleId) return null;
    if (st.status === 'error') return 'error';
    if (abilityBusy(st)) return null;
    // Re-arming failed and the script has given up on this battle. Terminal for
    // us even though it never reached a win or a wipe.
    if (st.status === 'stalled') return 'stalled';
    const res = st.result;
    if (!res) return null;
    if (res.won) return 'win';
    if (res.defeated) return 'defeat';
    if (res.aborted) return 'aborted';
    return st.status === 'complete' ? 'complete' : null;
  };

  // Reads the scene and refreshes both the flag and its badge.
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

  // Both q_002 and q_009 expose the supporter list through the same delegate
  // method, so the setup step keys off that rather than the scene name.
  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';

  // q_011 is the only scene whose delegate owns the raid quest lists.
  const onHostList = () => !!runningScene()?._delegate?._raidQuestListsController;

  // quest/q_011 is the host raid list, quest/q_006 the raid-request list.
  // From the bundle: _navigateTo011(e, a) -> navigate("quest/q_011"|"quest/q_006")
  const navigateToHostList = () =>
    kh.createInstance('router').navigate('quest/q_011');

  // Mirrors _navigateTo002. Landing here makes the game restore the party and
  // support-summon element tab it remembers for this quest, which is why nothing
  // below computes a party id or a summon id.
  const navigateToSetup = (quest) => {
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
    return params;
  };

  // Exactly what the client does with next_info after /start: it fills
  // a_battle_id / option_id / a_quest_id / quest_id / quest_type (is_own_raid
  // true for raids) and navigates to the 'battle' page with those params.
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

  // A scene carries every popup it can ever show, built and hidden, and
  // seekWidgetByName walks those hidden templates too -- asking it for
  // btn_challenge on q_002 hands back an off-screen node whose press does
  // nothing. Only a widget whose whole ancestor chain is visible is real.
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

  // extractCurrentTouchEvent is the game's own helper. The buttons that matter
  // here use the selector+listener pair and leave _touchEventCallback null, so
  // the callback-only fallback is not enough on its own.
  const pressWidget = (target, root) => {
    const w = typeof target === 'string' ? findVisibleWidget(target, root) : target;
    if (!w) return false;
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

  // The rows of the support-eidolon list. Each one is a plain Layer whose
  // getUserData() is the raw supporter record the delegate wants.
  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  // ---------------------------------------------------------- cocos popups --

  // The raid-start confirmations. Every one lives in the scene permanently and
  // hidden, which is why lookups go through findVisibleWidget and not
  // seekWidgetByName; whether any appears depends on the raid, so pressing is
  // best-effort. Buttons are listed per popup because they differ: q_multi_start
  // confirms on blue/OK, not on btn_challenge.
  const CONFIRM_POPUPS = [
    // _requiredItemPopup routes to the Multi variant when required_item is an
    // ARRAY, which every item-gated raid carries -- this is the bulk-raid
    // confirm. Its btn_challenge stays disabled unless hasEnoughRequiredAllItem(),
    // so pressing it short of tickets does nothing.
    { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
    { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
    // "Confirmation of quest start": blackBtn Cancel / redBtn Challenge.
    { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
    // __multiStartPopup's "Start Condition": blackBtn Cancel / blueBtn OK.
    { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
    // The attribute-resistance caution is deliberately absent:
    // quest_recommend_element_caution is only its RESOURCE file name, and the
    // node it mounts as is called `default` under popupLayer, a name it shares
    // with unrelated popups (recorded live: buttons [btn_cancel, btn_ok]). It is
    // matched by its element_belt node at the top of pressStartConfirm instead.
  ];

  // Tried after a popup's own list, for a popup whose buttons differ from what is
  // recorded above. Confirm-side only: btn_cancel and btn_black are absent, so a
  // miss does nothing rather than backing out.
  const CONFIRM_BUTTONS = ['btn_challenge', 'btn_red', 'btn_blue', 'btn_ok'];

  // Which confirmation the last start went through, or null if it needed none.
  let lastConfirmPopup = null;

  // BaseScene builds its popups into a dedicated popupLayer (see __preparePopups
  // / _setPopupLayerZIndex in the bundle), so every confirmation lives under that
  // node rather than loose in the scene. Scanning the layer instead of the whole
  // scene is what makes the name-agnostic fallback below safe: nothing outside a
  // popup can be pressed by accident.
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

  // Every popup currently on screen, outermost first.
  const visiblePopupNodes = () =>
    (popupLayerNode()?.getChildren?.() || []).filter((n) => visibleChain(n));

  // Confirm-side names in the order to prefer them, and ONLY these are ever
  // pressed by the fallback: popupLayer also carries the in-battle menu, which
  // mounts under the same `default` node name and offers btn_withdrawal /
  // btn_restart, so pressing the best of an unrecognised set would retire the
  // quest. btn_black is the cancel on every popup that pairs it with a blue OK
  // -- the attribute-resistance caution exactly -- so the deny list below
  // matters as much as this allow list.
  const GENERIC_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  // Second gate, in case a confirm-side name above ever doubles as something
  // destructive on another popup.
  const NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit|skip/i;

  // Every pressable button inside one popup subtree, by name.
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

  /**
   * Press whichever start-side confirmation is on screen, or return null. One
   * popup at a time, so the caller loops: a high-tier raid chains the start check
   * into the attribute-resistance caution. Named table first (it carries the
   * per-popup button order), then a scan of the popup layer for a popup whose
   * node name is not in the table -- that fallback keys off the BUTTONS, since a
   * resource file name does not guarantee the node name, and never presses a
   * cancel-side one.
   */
  const pressStartConfirm = () => {
    // The attribute-resistance caution, recorded live: raised on the setup screen
    // right after party_change/btn_blue when the party has off-element members.
    //   popupLayer > default x3 > Layer
    //     popup_base > title_label "About Enemy Attribute Resistance"
    //     fixed_label_* text, element_belt (the recommended elements)
    //     btn_cancel "Cancel" / btn_ok "OK"
    // element_belt is unique to it, so it is found by that rather than by the
    // shared `default` node names; its buttons are siblings of the belt.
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
      // Allow list first, deny list second. A button that is in neither is left
      // alone -- an unrecognised popup is skipped entirely rather than guessed at.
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

  // Two popups can stand between a raid and its setup screen, and neither has a
  // button on the confirm allow list, so pressStartConfirm leaves them up and the
  // start stalls:
  //   - the AP refill popup (com_need_ap_bp_*): a row per recovery item, each
  //     with its own Use button, then com_use_result to acknowledge;
  //   - the material-usage confirmation for item-gated raids.
  // Their node names are not recorded (popups mount as `default`), so both are
  // recognised by a use-style button plus the popup's text, which is logged
  // either way so the match can be tightened later.
  // Whole name segments only: a bare substring match would take btn_pause.
  const USE_BUTTON = /^btn_(?:[a-z0-9]+_)*(use|consume|recover|refill)(?:_[a-z0-9]+)*$/i;
  // A material popup can quote the AP cost too, so AP/BP alone only counts when
  // there are several Use buttons -- the refill popup's item rows.
  const isRefillPopup = (text, useCount) =>
    /elixir|recover|restore/i.test(text) || (useCount > 1 && /\b(AP|BP)\b/.test(text));
  const DISMISS_BUTTONS = ['btn_cancel', 'btn_close', 'btn_black', 'btn_no'];

  // Shared with hostAll's AP top-ups, so maxRefillsPerRun caps both routes.
  let refillBudget = { left: 0 };

  // Visible text under a node: ccui.Text / cc.LabelTTF expose getString().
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

  // The text of a Use button's own row: climb from the button until an ancestor
  // carries text other than the button's caption. userData is checked on the
  // way up in case the row holds the item record.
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

  // The real "Not enough AP!" popup, recorded live (popupLayer > default x3 >
  // Layer > popup_base). It is NOT a row-per-item list with Use buttons: it has
  // one quantity pulldown per item and a single confirm, so nothing above
  // matches it -- its buttons are blue_btn/black_btn, not btn_*:
  //   comp_recovery_label "Elixir"      group_panel_? > btn_pulldown > amount_label
  //   harf_recovery_label "Half Elixir" group_panel_? > btn_pulldown > amount_label
  //   title_label "Not enough AP!"      btn_node > black_btn (cancel) / blue_btn (use)
  // The client pre-selects the quantities (seen: Elixir 0, Half Elixir 1), and
  // blue_btn spends whatever is selected, so the amounts are read and checked
  // before it is pressed. Using it is followed by an "Item used" popup with a
  // lone blue_btn, after which the client carries on to the setup screen.
  const popupBaseOf = (node) => {
    for (let n = node; n; n = n.getParent?.()) if (n._name === 'popup_base') return n;
    return null;
  };
  const worldPos = (node) => {
    try { return node.convertToWorldSpaceAR(cc.p(0, 0)); } catch (_) { return null; }
  };
  const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null);
  // Which pulldown belongs to which item is not given by the names, so each is
  // paired with the nearest item label. Distance is 2D: pairing on y alone tied
  // whenever the two items sit side by side and credited every pulldown to
  // Elixir (recorded live by the quest loop: text "Elixir 0 1 Half Elixir" read
  // as Elixir x1, Half Elixir x0, and the refill was declined). When positions
  // cannot tell them apart, tree order decides: first pulldown Elixir, second
  // Half Elixir, as the text order shows.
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
      // Half Elixir only (refillItemIds), within budget. An Elixir selected, or
      // nothing selected, is declined -- blue_btn would spend exactly that.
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
    // "Item used" names the item actually spent, which is the after-the-fact
    // check that the pulldown reading above picked the right one.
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

  /**
   * Press whichever refill or material popup is on screen.
   * Returns null when there is none, else { action, detail } where action is
   * 'refilled', 'material' or 'declined' -- declined meaning a refill popup this
   * run may not spend on, which is dismissed so the screen is not left stuck.
   */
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

      // Not about AP: the material-usage confirmation. Press its use button.
      if (pressWidget(uses[0].node)) {
        return { action: 'material', detail: `${uses[0].name} [${text.slice(0, 80)}]` };
      }
    }
    return null;
  };

  // Log each distinct popup once, with its buttons and a slice of its text --
  // how an unknown popup gets named.
  const notePopups = (seen) => {
    for (const popup of visiblePopupNodes()) {
      const buttons = popupButtons(popup).map((b) => b.name).join(', ');
      const key = `${popup._name || '(unnamed)'}|${buttons}`;
      if (seen.has(key)) continue;
      seen.add(key);
      log(`  popup: ${popup._name || '(unnamed)'} [${buttons}] "${nodeTexts(popup).join(' ').slice(0, 80)}"`);
    }
  };

  // Buttons that advance a FINISHED battle: the result "OK", the reward screens
  // and the quest-result screen behind them. Same allow-list-then-deny-list rule
  // as pressStartConfirm, for the same reason -- the in-battle menu lives under
  // popupLayer too and its btn_withdrawal would retire the quest.
  // Recorded live: btn_next is what the battle-end screen advances on. btn_red is
  // deliberately absent, and so is every unlisted name -- pressing any btn_* hit
  // btn_attack, spammed btn_stamp and then held btn_retry, the result screen's
  // "challenge again", which re-runs the quest.
  const ADVANCE_ORDER =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];

  /**
   * Press the best advance button on screen, or return null.
   *
   * Popups first, since they sit above everything, then the scene itself: the
   * battle-result "tap to continue" widget is part of the battle UI rather than
   * a popup, so a popup-only scan never finds it.
   *
   * `accept` lets the caller drop a button it has already pressed its fill of: a
   * screen that has not moved yet hands back the same widget every round.
   */
  const advanceButtons = (root, accept) => popupButtons(root)
    .filter((b) => b.enabled && ADVANCE_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name)
      && (!accept || accept(b.name)))
    .sort((x, y) => ADVANCE_ORDER.indexOf(x.name) - ADVANCE_ORDER.indexOf(y.name));

  const pressAdvance = (accept) => {
    for (const root of visiblePopupNodes().concat([runningScene()])) {
      for (const button of advanceButtons(root, accept)) {
        if (pressWidget(button.node)) return `${root?._name || 'scene'}/${button.name}`;
      }
    }
    return null;
  };

  // Last resort for a screen that advances on a tap ANYWHERE rather than through
  // a named button. The PC client registers mouse handlers only, so a synthetic
  // mousedown/up/click on the canvas is what a real tap looks like to it.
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

  // What is actually on screen right now, for pinning a popup whose node name is
  // unknown. Run khHost.dumpPopups() from the console while the popup is up.
  const dumpPopups = () => ({
    popupLayer: popupLayerNode()?._name ?? null,
    visible: visiblePopupNodes().map((p) => ({
      name: p._name ?? null,
      buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`)
    }))
  });

  // Debug aid: dump what the current screen exposes, so a widget name can be
  // corrected without guessing. Hidden popup templates are marked.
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

  /**
   * Begin a host from the raid list, the way a player does. Jumping straight to
   * the setup screen skips the q_011 chain, and the bulk-raid confirmation lives
   * inside it:
   *
   *   QuestPanelController._startQuest -> delegate.startCheckQuestState(scene, quest)
   *     -> selectQuest, whose popup table runs: unverified raid, rank limit,
   *        unlock request, group defeat, challenge limit, required item
   *        (<- q_raid_start_check_multiple, the bulk confirm), episode, AP short
   *     -> selectToStartQuest -> startQuest -> _navigate011To009
   *
   * So the raid setup screen the client really uses is q_009, not q_002, and
   * anything that jumps to q_002 hosts one element with no chance to bulk.
   * startCheckQuestState needs no panel widget.
   */
  const waitFor = async (pred, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (pred()) return true;
      await sleep(250);
    }
    return pred();
  };

  // Which element's list q_011 is showing, if the client says. The property's
  // owner is not pinned down, so both candidates are read.
  const visibleListElement = () => {
    const delegate = runningScene()?._delegate;
    const lists = delegate?._raidQuestListsController;
    return lists?._visibleQuestListElementType ?? delegate?._visibleQuestListElementType ?? null;
  };

  // q_011 draws element type 8 (phantom) in tab 6; every other element's tab
  // number is its element type.
  const tabNumberFor = (elementType) => (Number(elementType) === 8 ? 6 : Number(elementType));

  // The element tab BUTTON is list_node > tab_ui > tab_N (observed live: a tap on
  // tab_6 runs showQuestList(8) through the button's _touchEventSelector).
  // tab_N_node is NOT the button -- it is that element's list container, holding
  // listview_node and the raid panels, and only the shown element's container is
  // visible. Pressing it never switched anything and risked touching a panel
  // inside it, which starts that raid. Searched from list_node because tab_ui
  // is a name other screens reuse (the summon picker on setup has one).
  const findElementTab = (tabNumber) => {
    const listNode = findVisibleWidget('list_node');
    const tabUi = listNode && findVisibleWidget('tab_ui', listNode);
    return tabUi ? findVisibleWidget(`tab_${tabNumber}`, tabUi) : null;
  };

  let tabMissLogged = false;

  /**
   * Put the raid list on this element's tab the way a player does: land on
   * q_011, press the element's tab, and let its list draw. Falls back to the
   * list controller's showQuestList when the press did not switch the list (or
   * the tab widget is not where it is expected). Returns how it got there.
   */
  async function selectElementTab(elementType) {
    if (!onHostList()) {
      try { navigateToHostList(); } catch (_) { return 'no-raid-list'; }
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
    // Let the list draw before anything reads or touches it.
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

    // onTouchQuestPanel and the popup chain both read _visibleQuestListElementType.
    await selectElementTab(elementType);
    await sleep(CONFIG.walkStepDelayMs);

    lastConfirmPopup = null;
    delegate.startCheckQuestState(scene, quest);
    await sleep(CONFIG.walkStepDelayMs);

    // Confirm whatever the chain raises, then keep waiting: after the last
    // confirmation the client still has to run selectToStartQuest -> startQuest
    // -> _navigate011To009 and build that scene, which takes well longer than the
    // confirm wait. Giving up early drops us back onto the q_002 side door and
    // loses whatever the confirmation had set up.
    const deadline = Date.now() + CONFIG.setupWaitMs;
    const seen = new Set();
    while (Date.now() < deadline) {
      await sleep(250);
      if (onSetupScreen()) return 'on-setup';
      notePopups(seen);
      const resource = pressResourcePopup();
      if (resource) {
        log(`  ${resource.action}: ${resource.detail}`, resource.action === 'declined' ? 'err' : '');
        if (resource.action === 'declined') return `refill declined: ${resource.detail}`;
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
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

  /**
   * Start the quest from q_002, which is the support-eidolon LIST and not a
   * one-button confirm screen -- there is no btn_to_quest on it. The client's
   * real sequence is:
   *
   *   supporter row TOUCH_ENDED
   *     -> delegate.supportSummonTabElementType = listController.getSeletedTabIndex()
   *     -> delegate._touchSupportSummonPanel(row, row.getUserData())
   *        -> selectSupporter + showPartySelectPopup(remembered party)
   *   party_change/btn_blue ("Go to Quest") -> delegate.questStart
   *     -> apiAParties.changeDeck(party), _startQuest,
   *        POST /a_quests/{id}/start, navigate to the battle
   *
   * questStart picks _startQuest vs _startRaid off routerParams.target, which is
   * why navigateToSetup sets target:'quest' -- 'raid' would JOIN an existing
   * battle instead of hosting. Party, summon and element tab are whatever the
   * game restored, so nothing is chosen here.
   */
  async function startFromSetupScreen() {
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

    // Let the list finish settling before touching a row.
    await sleep(CONFIG.stepDelayMs);

    const panel = panels[CONFIG.supporterIndex] || panels[0];
    delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
    delegate._touchSupportSummonPanel(panel, panel.getUserData());
    await sleep(CONFIG.walkStepDelayMs);

    let pressedGo = false;
    for (let i = 0; i < 20; i += 1) {
      await sleep(500);
      const popup = findVisibleWidget('party_change');
      if (!popup) continue;
      // The popup is there, but it animates in; press into the animation and
      // the touch is swallowed.
      await sleep(CONFIG.stepDelayMs);
      if (pressWidget('btn_blue', popup)) { pressedGo = true; break; }
    }
    if (!pressedGo) return 'no-party-popup';

    await sleep(CONFIG.walkStepDelayMs);

    // From here the client either goes straight to the battle or raises one or
    // MORE confirmations: a party with off-element members gets
    // QuestRecommendElementCautionPopup ("About Enemy Attribute Resistance"),
    // which confirms on btn_ok (see pressStartConfirm). So keep pressing until
    // the start response lands.
    // lastConfirmPopup is deliberately NOT cleared: the raid-list path may have
    // recorded a confirmation the caller has not read yet.
    const deadline = Date.now() + CONFIG.confirmWaitMs;
    const chain = [];
    const seen = new Set();
    while (Date.now() < deadline) {
      await sleep(250);
      // Record every popup that shows up, pressed or not. A start that stalls
      // leaves its name here, which is the fastest way to pin an unknown one.
      notePopups(seen);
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
        // Let this popup finish dismissing before looking for the next link,
        // otherwise the same one is found again and pressed twice.
        await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
        continue;
      }
      // The start landed AND nothing is left on screen -- only then is the chain
      // really over. Breaking on the response alone dropped any popup the client
      // raises after it.
      if (lastStart.body && !visiblePopupNodes().length) break;
    }
    if (chain.length > 1) log(`  confirm chain: ${chain.join(' -> ')}`);
    // Only the start RESPONSE proves the chain got through. Returning 'started'
    // unconditionally made a confirm chain that timed out look like a success,
    // and the caller then blamed the missing battle on the server.
    if (!lastStart.body) {
      return seen.size
        ? `stuck on popup: ${[...seen].join(', ')}`
        : 'no start response';
    }
    return 'started';
  }

  /**
   * Walk a finished battle out to the raid list.
   *
   * Keep pressing OK/next while the battle scene is still up (each press is one
   * link of next_state -> result -> rewards), then a few more for the reward
   * screens that follow it, then navigate to q_011 outright. The ability script
   * presses the same buttons from its side; pressing whatever is currently on
   * screen is idempotent, so the two cannot fight each other.
   */
  async function leaveBattleToHostList(battleId) {
    setPhase(`leaving battle ${battleId}`, true);
    const deadline = Date.now() + CONFIG.leaveBattleMs;
    // A raid defeat the ability script gave up holding leaves the battle ALIVE.
    // Pressing next/OK inside a live battle would act in it, so that case only
    // navigates away. post.live is 2.0+; older scripts only set post.reloaded.
    const post = abilityResultFor(battleId)?.post;
    const live = post?.live ?? post?.reloaded === true;
    const used = new Map();
    let reported = false;
    let taps = 0;
    // Presses are capped per button and in total: the result screens keep handing
    // back the same widget until they are done animating.
    while (!live && Date.now() < deadline && !state.abort
      && used.size <= ADVANCE_ORDER.length) {
      if (!syncBattleFlag()) break;
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        const name = hit.split('/').pop();
        used.set(name, (used.get(name) || 0) + 1);
        log(`  ok: ${hit}`);
      } else {
        // Nothing left to press. Name what IS on screen once -- that is how the
        // allow list above gets corrected -- then tap, for a screen that advances
        // on a touch rather than a button.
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
    // After the battle scene the client opens the raid result screen on its own
    // (recorded live): an "MVP" popup with a lone blue_btn, then the result
    // scene's btn_back_top, "Return to raid quest", which lands on q_011 with the
    // SAME element tab showing. That is the way back: navigate('quest/q_011')
    // opens the default tab and the next start has to switch tabs again.
    // Stop as soon as a screen that STARTS something is reached: btn_blue on the
    // setup screen is "Go to Quest", and pressing it here would host blind.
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
      // Nothing yet: the result scene and its popup take a moment to build.
      await sleep(CONFIG.stepDelayMs);
    }
    if (state.abort) return false;
    if (!returned && !onHostList()) {
      setPhase('returning to raid list', true);
      log('  no return-to-raid-quest button - navigating to the raid list');
      try { navigateToHostList(); } catch (err) {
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

  // Single-button acknowledgement popups: a popup_base whose btn_node holds a
  // blue_btn and nothing else (the raid "MVP" result, "Item used"). With no
  // other choice on it, pressing is safe; anything with a second button (the
  // AP refill's black/blue pair) is left to its own handler.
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

  const css = `
    #kh-host { position: fixed; top: 12px; right: 12px; z-index: 2147483647;
      width: 274px; font: 12px/1.45 ui-sans-serif, system-ui, sans-serif;
      color: #e8eaf0; background: #14161cf2; border: 1px solid #2c3140;
      border-radius: 10px; box-shadow: 0 8px 28px #0009; user-select: none; }
    #kh-host * { box-sizing: border-box; }
    #kh-host .hd { display: flex; align-items: center; gap: 8px; padding: 9px 11px;
      border-bottom: 1px solid #262b38; cursor: move; }
    #kh-host .hd b { font-size: 12px; font-weight: 650; letter-spacing: .2px; flex: 1; }
    #kh-host .dot { width: 7px; height: 7px; border-radius: 50%; background: #4b5263; }
    #kh-host .dot.on { background: #3ddc91; box-shadow: 0 0 7px #3ddc91aa; }
    #kh-host .dot.busy { background: #f0b46a; box-shadow: 0 0 7px #f0b46aaa; }
    #kh-host .min { cursor: pointer; opacity: .55; padding: 0 3px; }
    #kh-host .min:hover { opacity: 1; }
    #kh-host .bd { padding: 10px 11px 11px; }
    #kh-host.collapsed .bd { display: none; }
    #kh-host .pts { display: flex; gap: 10px; font-variant-numeric: tabular-nums;
      color: #9aa3b5; margin-bottom: 4px; }
    #kh-host .pts b { color: #e8eaf0; font-weight: 600; }
    #kh-host .battle { font-size: 10px; padding: 1px 6px; border-radius: 4px;
      background: #232836; color: #79839a; margin-left: auto; }
    #kh-host .battle.on { background: #1d3327; color: #6fd39a; }
    #kh-host .phase { color: #79839a; font-size: 11px; margin-bottom: 8px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #kh-host .rows { max-height: 150px; overflow-y: auto; margin-bottom: 8px; }
    #kh-host .row { display: flex; align-items: center; gap: 7px; padding: 3px 0;
      border-bottom: 1px solid #1e222c; }
    #kh-host .row:last-child { border-bottom: 0; }
    #kh-host .nm { width: 54px; text-transform: capitalize; color: #c3cad8; }
    #kh-host .meta { flex: 1; color: #79839a; font-size: 11px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #kh-host .tag { font-size: 10px; padding: 1px 5px; border-radius: 4px;
      background: #232836; color: #9aa3b5; }
    #kh-host .tag.max { background: #3a2b18; color: #f0b46a; }
    #kh-host .tag.skip { background: #2a1e22; color: #d3808f; }
    #kh-host label.opt { display: flex; align-items: center; gap: 6px;
      color: #9aa3b5; font-size: 11px; margin-bottom: 8px; cursor: pointer; }
    #kh-host button { width: 100%; padding: 8px; border: 0; border-radius: 7px;
      font: inherit; font-weight: 650; cursor: pointer; background: #3b6df5; color: #fff; }
    #kh-host button:hover { filter: brightness(1.1); }
    #kh-host button.stop { background: #d3455b; }
    #kh-host button.leave { margin-top: 6px; background: #2b3242; font-weight: 550; }
    #kh-host button.copy { margin-top: 6px; background: #2b3242; font-weight: 550; }
    #kh-host .warn { margin-top: 8px; padding: 6px 7px; border-radius: 6px;
      background: #2a1e22; color: #e8879a; font-size: 11px; }
    #kh-host .log { margin-top: 9px; max-height: 96px; overflow-y: auto; user-select: text;
      font: 11px/1.5 ui-monospace, monospace; color: #8b94a8;
      background: #0f1116; border: 1px solid #21262f; border-radius: 6px; padding: 6px 7px; }
    #kh-host .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-host .log .err { color: #e8879a; }
    #kh-host .log .ok { color: #6fd39a; }
  `;

  function buildUI() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'kh-host';
    root.innerHTML = `
      <div class="hd">
        <span class="dot"></span><b>Raid Hoster</b><span class="min" title="Collapse">-</span>
      </div>
      <div class="bd">
        <div class="pts">AP <b class="ap">--</b> &nbsp; BP <b class="bp">--</b>
          &nbsp; Rank <b class="rank">--</b><span class="battle">not in battle</span></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt"><input type="checkbox" class="enter" checked>
          Walk the real screens (game picks party &amp; summon)</label>
        <button class="go">Start Hosting</button>
        <button class="leave">Leave battle -&gt; raid list</button>
        <button class="copy">Copy log</button>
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
      go: root.querySelector('.go'),
      leave: root.querySelector('.leave'),
      copy: root.querySelector('.copy'),
      warn: root.querySelector('.warn'),
      log: root.querySelector('.log')
    });

    root.querySelector('.min').onclick = () => root.classList.toggle('collapsed');
    els.go.onclick = () => (state.running ? stop() : start());
    // Manual walk-out, for a battle that finished while nothing was hosting.
    els.leave.onclick = () => leaveBattleToHostList(currentBattleId());
    els.copy.onclick = copyLog;
    els.enter.checked = CONFIG.useScreens;
    els.enter.onchange = () => { CONFIG.useScreens = els.enter.checked; checkWarning(); };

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
  }

  function checkWarning() {
    if ((CONFIG.useScreens || CONFIG.enterBattle) && !abilityInstalled()) {
      els.warn.textContent = 'Ability script not detected - battles will be entered '
        + 'but nothing will fight them.';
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

  // The game runs in a nested cross-origin iframe, where navigator.clipboard is
  // often refused by the permissions policy. execCommand('copy') on a hidden
  // textarea still works from a click there; failing both, select the log so
  // Ctrl+C does it by hand.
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
    // The ability script may install after this one did; re-evaluate rather than
    // leaving a warning up that stopped being true.
    checkWarning();
    const [pts, acct, payload] = await Promise.all([questPoints(), me(), raidQuests()]);
    const rank = acct?.rank ?? acct?.player_info?.rank ?? null;
    els.ap.textContent = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
    els.bp.textContent = `${pts.bp ?? '--'}/${pts.max_bp ?? '--'}`;
    els.rank.textContent = rank ?? '--';

    const list = buckets(payload);
    // With refill on, cost is not a reason to rule a raid out -- pass null so the
    // panel shows what will actually be attempted rather than "none usable".
    const apLimit = CONFIG.refillAp ? null : pts.ap;
    renderRows(list.map((b) => {
      const picks = pickQuests(b, rank, apLimit);
      const left = b.quests.filter((q) => q.limit_info?.remaining_challenge_count).length;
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

  /**
   * Wait for a hosted battle to be entered, fought and left.
   *
   * Coordination with kamihime_ability_priority.user.js: it polls every second and
   * engages any battle scene whose __instanceId it has not seen, so navigating is
   * enough to hand the fight over. It records the battle id in `lastBattleId` and
   * flips `status` to running -> complete/aborted/error; walking the finished
   * battle back out to the raid list is this script's job.
   */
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
      // Nothing is going to fight this. Give the UI a moment, then move on and
      // leave the raid open.
      setPhase('no fighter; leaving raid open', true);
      await sleep(CONFIG.unattendedGraceMs);
      syncBattleFlag();
      return 'unattended';
    }

    setPhase(`fighting battle ${battleId}`, true);
    // The ability script polls once a second and claims any battle scene it has
    // not seen. If it has not claimed THIS one well after that, it is not going
    // to -- waiting out the full battle timeout for that is twelve silent
    // minutes, so give up early and say why.
    const engageBy = Date.now() + CONFIG.engageWaitMs;
    let engaged = false;
    let lastNote = 0;
    let goneSince = null;
    let holdLogged = false;
    while (Date.now() < deadline) {
      if (state.abort) return 'aborted';

      const st = abilityState();
      const holding = st?.lastBattleId === battleId && st.status === 'holding';
      if (holding) {
        // Wiped party waiting out the raid. The ability script caps this itself,
        // so keep pushing our own deadline out for as long as it says so.
        deadline = Math.max(deadline, Date.now() + CONFIG.battleTimeoutMs);
        if (!holdLogged) {
          holdLogged = true;
          log(`  party down in battle ${battleId} - staying until the raid ends`);
        }
      }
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
        // Finished. Click it out through the result and reward screens and come
        // back to the raid list, rather than waiting on a scene reload: reload
        // re-POSTs /start, which a finished battle rejects.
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

      // A fight can run for minutes. Say so periodically, or a working run is
      // indistinguishable from a hung one.
      if (Date.now() - lastNote > CONFIG.fightNoteMs) {
        lastNote = Date.now();
        const secs = Math.round((Date.now() - startedAt) / 1000);
        const reloads = st?.holding?.reloads;
        setPhase(holding
          ? `holding battle ${battleId} for the raid to end (${secs}s, ${reloads ?? 0} reloads)`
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
    state.completed = null;
    state.remaining = null;

    if (syncBattleFlag()) {
      log(`already in battle ${state.battleId} - waiting for it to finish first`);
      await waitForBattle(state.battleId);
    }

    // Shared across the run so maxRefillsPerRun is a real ceiling.
    refillBudget = { left: CONFIG.refillAp ? CONFIG.maxRefillsPerRun : 0 };

    // Raids that cannot be hosted this run: a start that failed, was refused or
    // never produced a battle. Without this a broken raid is retried every pass
    // and the run spends itself walking screens. A raid that hosted needs no
    // entry -- its remaining_challenge_count drops and it stops being picked.
    // quest_id -> { element, rank, reason }, so the end of the run can say which
    // raids were given up on and why.
    const blocked = new Map();
    const block = (bucket, quest, reason) => {
      blocked.set(quest.quest_id, { element: bucket.name, rank: quest.limit_info?.rank, reason });
    };
    // Why the run ended, or null if it ran itself out.
    let stopReason = null;
    // Set when the stop leaves a quest OPEN on the account. The raid list cannot
    // be called cleared then, however empty it reads: the attempt is already
    // spent, so the raid is gone from the list while its battle is unresolved.
    let unresolved = false;
    const halt = (reason, leavesQuestOpen = false) => {
      stopReason = reason;
      unresolved = unresolved || leavesQuestOpen;
      return true;
    };
    let stopRun = false;

    // Elements in tab order, each DRAINED before the next -- host.py's walk:
    // take the lowest raid still available, fight it, come back to the raid
    // list, re-read it, and take the lowest again. When the lowest has no
    // attempts left it drops out of the queue and the one above it is next.
    // Only an empty queue moves the walk to the next element.
    //
    // The list is re-read after every host. The four lowest raids (no
    // required_item) support a bulk start, which spends that raid's attempt in
    // EVERY element at once, so a list captured up front would send us to host
    // raids with no attempt left. No knowledge of which popup did it is needed:
    // whatever the bulk start consumed comes back with
    // remaining_challenge_count 0 and is skipped as nothing hostable.
    const order = list.map((b) => b.key);
    for (const key of order) {
      if (stopRun) break;
      let hostedHere = 0;

      // Show this element's raid list before working it, the way a player
      // clicks the next element's tab once the last one is done.
      const shown = list.find((b) => b.key === key);
      if (shown && CONFIG.useScreens && !state.abort) {
        setPhase(`${shown.name}: opening its raid list`, true);
        let how;
        try { how = await selectElementTab(shown.elementType); } catch (err) {
          how = `failed: ${String(err).slice(0, 80)}`;
        }
        log(`${shown.name}: raid list (${how})`);
      }

      // Every `continue` below retries this element; each path that gives up on
      // a raid puts it in `blocked` first, so the retry picks the next one up.
      while (!stopRun) {
        if (state.abort) { stopRun = halt('stopped by you'); break; }
        if (state.hosted >= CONFIG.maxHostsPerRun) {
          stopRun = halt(`reached maxHostsPerRun (${CONFIG.maxHostsPerRun})`);
          break;
        }

        const bucket = list.find((b) => b.key === key);
        if (!bucket) break;

        setPhase(`${bucket.name}: checking`);

        // Ask before spending a screen walk on a start the server will refuse.
        // If this lookup fails, fall through and let the refusal detection catch it.
        // An unclaimed result can hold the quest open, so claim first and ask
        // again before giving up.
        let open = null;
        try { open = await questInProgress(); } catch (_) { open = null; }
        if (open && await claimPendingResults()) {
          try { open = await questInProgress(); } catch (_) { open = null; }
        }
        // Still sitting in a battle -- most likely the one this run just started
        // and failed to recognise. Fight it out, then look again.
        if (open && syncBattleFlag()) {
          const inBattle = state.battleId;
          log(`  quest ${open.a_quest_id} is open and battle ${inBattle} is up - finishing it first`);
          const outcome = await waitForBattle(inBattle);
          log(`  battle ${inBattle}: ${outcome}`, outcome === 'win' ? 'ok' : '');
          if (state.abort) { stopRun = halt('stopped by you'); break; }
          await claimPendingResults();
          // A raid blocked as "no battle appeared" most likely WAS that battle;
          // its start worked, so it deserves another turn.
          for (const [id, b] of blocked) {
            if (b.reason.startsWith('no battle appeared')) blocked.delete(id);
          }
          try { ({ rank, ap, list } = await refresh()); } catch (_) { /* keep the old view */ }
          try { open = await questInProgress(); } catch (_) { open = null; }
          // The raid it was blocked for may have been this very battle.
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

        // Top up before walking the screens, so a refusal is never just "not
        // enough AP" discovered three navigations later.
        ap = await ensureAp(quest.quest_ap ?? 0, refillBudget);
        if (quest.quest_ap != null && ap < quest.quest_ap) {
          log(`  need ${quest.quest_ap} AP, have ${ap} - skipping`, 'err');
          block(bucket, quest, 'not enough AP');
          continue;
        }

        let battleId = null;

        if (CONFIG.useScreens) {
          // Walk the real screens. The setup screen restores the party and the
          // support-summon element this account used last, so nothing here picks
          // either of them.
          // Already on the raid list (the tab was just selected): stay, so the
          // element's tab is not reset by a fresh navigation.
          setPhase(`${bucket.name}: raid list`, true);
          if (!onHostList()) {
            try { navigateToHostList(); } catch (err) {
              log(`  q_011 failed: ${String(err).slice(0, 120)}`, 'err');
              block(bucket, quest, 'raid list navigation failed'); continue;
            }
            await sleep(CONFIG.screenDwellMs + CONFIG.walkStepDelayMs);
          }
          if (state.abort) { stopRun = halt('stopped by you'); break; }

          // Preferred: go through the raid list itself, so the client raises the
          // bulk-raid confirmation for the low-tier raids that support it.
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
          // The setup-screen side door would only raise the same refill popup.
          if (reached.startsWith('refill declined')) {
            block(bucket, quest, reached);
            continue;
          }

          // Fallback: jump straight to the generic setup screen. This still hosts,
          // but it bypasses the bulk-raid confirmation entirely.
          if (reached !== 'on-setup') {
            setPhase(`${bucket.name}: party / summon setup`, true);
            try { navigateToSetup(quest); } catch (err) {
              log(`  q_002 failed: ${String(err).slice(0, 120)}`, 'err');
              block(bucket, quest, 'setup navigation failed'); continue;
            }
            await sleep(CONFIG.screenDwellMs + CONFIG.walkStepDelayMs);
          }
          if (state.abort) { stopRun = halt('stopped by you'); break; }

          setPhase(`${bucket.name}: starting`, true);
          await sleep(CONFIG.stepDelayMs + CONFIG.walkStepDelayMs);
          // Every navigation re-runs kh.dictx.injectDependent, which rebuilds the
          // api singletons and throws away any hook on the previous instance. The
          // client resolves apiAQuests at call time too, so re-arm here rather than
          // once at startup.
          watchQuestStarts();
          resetLastStart();
          const pressed = await startFromSetupScreen();
          if (pressed !== 'started') {
            log(`  could not start from q_002: ${pressed}`, 'err');
            log('  run khHost.inspectScene() here and share the widget list', 'err');
            block(bucket, quest, `start failed: ${pressed}`);
            continue;
          }

          // The game does changeDeck + startQuest + navigate itself. Wait for the
          // battle the START RESPONSE named, not merely any battle id, or a
          // refusal hands us the already-open one and it counts as a host.
          // Ids are compared as strings: the response carries a number, and the
          // scene's getBattleId() is not guaranteed to.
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
          // No refusal, yet the named battle never matched. A refusal is the only
          // way to be handed someone else's battle, so a battle scene up now is
          // the one this start opened.
          if (!refused && battleId == null && syncBattleFlag()) {
            log(`  start named battle ${lastStart.body?.next_info?.id ?? '?'}`
              + `, scene is ${state.battleId} - taking it`);
            battleId = state.battleId;
          }
          if (refused) {
            log(`  refused: ${refused.data?.reason || refused.type}`, 'err');
            if (refused.type === 'has_quest_in_progress') {
              // Only one quest may be open at a time, so every later element would
              // be refused too. Stop instead of burning the list.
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
          // Direct-API fallback: we must supply party and summon ourselves.
          const episode = (quest.episodes || [{}])[0];
          const supList = await supporters(
            episode.previous_support_summon_element_type ?? bucket.elementType);
          const p = hostParams(quest, supList, partyIds, bucket.elementType);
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
          // Outcomes that leave the quest OPEN on the account. Any of them
          // blocks every later start, so the run has to stop rather than
          // collect has_quest_in_progress refusals.
          const stuck = ['unattended', 'timeout', 'never-entered',
                         'not-engaged', 'stalled'].includes(outcome);
          log(`  battle ${battleId}: ${outcome}`,
              outcome === 'win' ? 'ok' : (stuck ? 'err' : ''));
          if (state.abort) { stopRun = halt('stopped by you'); break; }
          if (stuck) {
            // The raid is hosted but its battle never reached an outcome, and an
            // open quest blocks every other start. Carrying on would just collect
            // has_quest_in_progress refusals.
            stopRun = halt(`battle ${battleId} never finished (${outcome})`
              + ' - its quest stays open and blocks every other start', true);
            break;
          }
          // A battle walked out of before its result screen leaves the result
          // unclaimed; claim it now rather than on the next start check.
          await claimPendingResults();
        }

        // AP changed, the battle may have taken minutes, and a bulk start spends
        // this raid's attempt across every element: re-read the whole list.
        try {
          ({ rank, ap, list } = await refresh());
          // State of the element just fought, which the raid list is back on.
          const here = list.find((b) => b.key === key);
          if (here) {
            const next = pickQuests(here, rank, CONFIG.refillAp ? null : ap)
              .filter((q) => !blocked.has(q.quest_id));
            log(`  ${here.name}: ${next.length ? `${next.length} still to host` : 'done'}`
              + ` (${here.quests.filter((q) => q.limit_info?.remaining_challenge_count).length}`
              + ' raids with attempts left)');
          }
        } catch (_) { /* keep the previous view; `blocked` stops a tight retry */ }

        setPhase('waiting');
        await sleep(jitter(CONFIG.delayMs));
      }
    }

    setPhase('idle');

    // `done` means the LIST is done, not that the loop exited. Re-read it and
    // count what this policy would still take: a run that was aborted, capped or
    // blocked leaves raids behind and must not claim otherwise. A raid in
    // `blocked` is counted separately -- it is still hostable, just not by this
    // run, so it keeps the run from being complete without being a live target.
    let left = null;
    let openNames = [];
    try {
      const { rank: finalRank, list: finalList } = await refresh();
      left = remainingRaids(finalList, finalRank, blocked);
      // Raids the policy would still take and nothing gave up on. The walk
      // looked at every element, so any of these means it saw a different list.
      openNames = finalList.flatMap((b) => pickQuests(b, finalRank, null)
        .filter((q) => !blocked.has(q.quest_id))
        .map((q) => `${b.name} rank ${q.limit_info?.rank}`));
    } catch (err) {
      log(`could not verify what is left: ${String(err).slice(0, 120)}`, 'err');
    }

    // Cleared is a fact about the list, not about how the loop exited: a run cut
    // short with nothing left to host still cleared it. The one exception is a
    // stop that left a quest open -- see `unresolved`.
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
      // A throw is its own stop reason: the run did not reach hostAll's own
      // verdict, so nothing may be claimed about the list.
      state.completed = false;
      log(String(err).slice(0, 200), 'err');
    } finally {
      state.running = false;
      state.abort = false;
      els.go.textContent = 'Start Hosting';
      els.go.classList.remove('stop');
      els.dot.classList.remove('on', 'busy');
      // hostAll already set the phase to its verdict; only clear a failed run.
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
    // kh.createInstance exists well before the game registers its api classes;
    // asking for one early throws "ReferenceError: apiABattles is not defined".
    // Wait for them rather than logging that on every page load.
    setPhase('waiting for the game to load');
    while (!apiReady()) await sleep(2000);
    setPhase('idle');
    try { watchQuestStarts(); } catch (err) {
      log(`could not watch quest starts: ${String(err).slice(0, 120)}`, 'err');
    }
    window.khHost = {
      start, stop, refresh, CONFIG, state, pickQuest, pickQuests, usableQuests,
      remainingRaids,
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
