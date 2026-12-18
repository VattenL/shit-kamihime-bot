// ==UserScript==
// @name         Kamihime Story Runner
// @namespace    local.kamihime.tools
// @version      1.6.0
// @description  Through the API: skips every unread character/support harem episode or every locked or unfinished epic quest (unlocked element by element, story chapters, battle chapters before the epilogue fought by the ability script); runs main quests screen-by-screen (ability script off until support pick); limit breaks characters to a per-rarity target and levels them to their current cap.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';

  if (window.__khStoryInstalled) return;
  window.__khStoryInstalled = true;

  const CONFIG = {
    // Random wait before each API step; the client took 2-8 s per skip, 2-5 s per upgrade.
    stepDelayMs: [600, 1400],
    readDelayMs: [150, 400],
    apiTimeoutMs: 20000,
    screenWaitMs: 15000,
    settleMs: 600,
    harem: {
      // Same list the Episodes screen draws, with the player's saved filter.
      displayFilter: 'episode_chara'
    },
    support: {
      // Same list the Support tab draws, with the player's saved filter.
      displayFilter: 'episode_summ'
    },
    epic: {
      // Element types in the hoster's order. Tab N shows element N, tab 6 shows 8.
      elements: [0, 1, 2, 3, 4, 5, 8],
      // Also enter unlocked epics whose next open chapter is a story one (one chapter GET each).
      alsoUnlocked: true,
      // Never unlock below this many gems.
      gemReserve: 0,
      // Fight epic_battle chapters that block the story (selected party, first supporter);
      // the ability script does the fighting. Battles after the epilogue are left alone.
      fightBattles: true,
      // Story-blocking battles cost 0-15 AP; Advent battles (no epilogue after them) 20/30/40,
      // post-epilogue ones 25. Pricier battle chapters are left alone.
      maxBattleAp: 15,
      engageWaitMs: 30000,
      battleTimeoutMs: 15 * 60000,
      // Wait for the cleared flag after the fight, claiming unverified results meanwhile.
      resultWaitMs: 90000
    },
    main: {
      // 0 = own support, 1 = first friend.
      supporterIndex: 0,
      stepDelayMs: 700,
      walkStepDelayMs: 700,
      settleMs: 500,
      repressMs: 2500,
      setupWaitMs: 15000,
      confirmWaitMs: 15000,
      engageWaitMs: 30000,
      battleTimeoutMs: 15 * 60000,
      resultWaitMs: 30000,
      // true = press Use on AP refill popups; false = stop when out of AP.
      autoRefill: false,
      // true = use AP items through the API before each episode that needs AP (hoster's refill).
      refillAp: true,
      // Half Elixir (7, +81 AP) only; Elixir (6) is too scarce.
      refillItemIds: [7],
      maxRefills: 1000
    },
    upgrade: {
      // Same list the Characters screen draws, with the player's saved filter and sort.
      displayFilter: 'book_chara',
      // Target overlimit per rarity, capped at max_overlimit_count; 'max' = full.
      // The 81-90 exceed track needs a different break and is never touched.
      breakTarget: { SSR: 3, SR: 3, R: 'max' },
      // When the spheres can't reach the cap, put the rest into that character and stop.
      spendPartial: false,
      // Give up after this many characters fail in a row.
      maxFailStreak: 3
    }
  };

  const ELEMENT_NAMES = {
    0: 'fire', 1: 'water', 2: 'wind', 3: 'thunder', 4: 'dark', 5: 'light', 8: 'phantom'
  };

  const state = window.__khStory = {
    mode: null, // harem | support | epic | main | break | level
    status: 'idle', // idle | running | stopping | done | error
    progress: '', done: 0, unlocked: 0, skipped: 0, failed: 0, error: null
  };
  let stopRequested = false;
  const stopped = () => new Error('stopped');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const between = ([lo, hi]) => sleep(lo + Math.random() * (hi - lo));
  const pause = () => between(CONFIG.stepDelayMs);
  const readPause = () => between(CONFIG.readDelayMs);
  const waitFor = async (pred, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (pred()) return true;
      await sleep(250);
    }
    return pred();
  };

  // ------------------------------------------------------------------ api --

  const api = () => kh.createInstance('apiABattles');
  const unwrap = (res) => res?.body ?? res;
  const timed = (promise, what) => Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(
      new Error(`${what}: no answer in ${CONFIG.apiTimeoutMs / 1000}s`)), CONFIG.apiTimeoutMs))
  ]);
  const httpGet = async (url, json) =>
    unwrap(await timed(api()._http.get(json ? { url, json } : { url }), url));
  const httpPost = async (url, json) =>
    unwrap(await timed(api()._http.post(json ? { url, json } : { url }), url));
  const httpPut = async (url, json) =>
    unwrap(await timed(api()._http.put(json ? { url, json } : { url }), url));

  // One story quest: start -> talk (scenario) -> [H scene] -> episode_result -> result.
  // Harem and epic differ only in the type field and the start body.
  // next_kind battle: handed to onBattle(battleId, start), which owns the rest of the quest.
  // next_kind finish (client: _gotoTop, sends nothing): start handed back an a_quest already
  // over, e.g. a won battle whose result was never claimed; returns 'finish'.
  async function playQuest(type, questId, startBody, onBattle) {
    const start = await httpPost(`/a_quests/${questId}/start`, { type, ...startBody });
    if (!start?.a_quest_id) {
      throw new Error(`start ${questId}: ${JSON.stringify(start?.cannot_progress_info || start)}`);
    }
    const aQuestId = start.a_quest_id;
    let next = start.next_info;
    for (let guard = 0; guard < 20; guard++) {
      await pause();
      const kind = next?.next_kind;
      if (kind === 'episode_result') {
        // harem: id is the a_quest_id; epic: "epic_story_<a_quest_id>".
        await httpPost(`/a_battles/${next.id}/result`, { quest_type: type });
        return;
      }
      if (kind === 'battle' && onBattle) {
        await onBattle(next.id, start);
        return;
      }
      if (kind === 'finish') return 'finish';
      if (kind === 'talk') {
        await httpGet(`/scenarios/${next.id}`);
        await httpGet(`/a_episode_play/${next.id}/skip`, {});
      } else if (kind === 'harem-character' || kind === 'harem-summon') {
        await httpGet(`/harem_scenes/${next.id}`);
        await httpGet(`/a_episode_play/${next.id}/skip`, { tap: 1 });
      } else {
        throw new Error(`quest ${aQuestId}: unexpected ${JSON.stringify(next)}`);
      }
      next = (await httpPost(`/a_quests/${aQuestId}/next_state`, { type }))?.next_info;
    }
    throw new Error(`quest ${aQuestId}: no episode_result after 20 steps`);
  }

  // ---------------------------------------------------------------- screen --

  const router = () => kh.createInstance('router');
  const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
  const fragment = () => {
    try { return String(router().getCurrentFragment?.() || ''); } catch (_) { return ''; }
  };

  const visibleChain = (node) => {
    for (let n = node; n; n = n.getParent?.()) {
      if (n.isVisible && !n.isVisible()) return false;
    }
    return true;
  };
  const findWidget = (name, root, visibleOnly = true) => {
    let hit = null;
    const walk = (node) => {
      if (!node || hit) return;
      if (node._name === name && (!visibleOnly || visibleChain(node))) { hit = node; return; }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(root || runningScene());
    return hit;
  };
  // Same press path as the hoster.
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

  // ----------------------------------------------------------------- harem --

  const HAREM = 'harem-character';
  const SUPPORT = 'harem-summon';

  // Response order is the grid order (left to right, top to bottom).
  const libraryList = async (endpoint, displayFilter) => (await httpGet(endpoint, {
    harem: true, page: 1, per_page: 100000, display_filter_name: displayFilter
  }))?.data || [];

  const episodeQuests = async (type, param) =>
    (await httpGet('/a_quests', { type, ...param }))?.data || [];

  // Episodes unlock one after another ("reason":"episode"), so the list is
  // re-read after every clear.
  const nextHarem = (list) => list.find((q) => q.is_opened && !q.is_cleared && !q.is_restricted);

  async function runEpisodeList({ type, noun, fetchList, fetchQuests, idsFor, dryRun = false }) {
    const items = (await fetchList()).filter((c) => c.unread_episode);
    log(`${items.length} ${noun} with unread episodes`);
    for (const [i, item] of items.entries()) {
      for (const id of idsFor(item)) {
        let finished = null;
        for (;;) {
          if (stopRequested) throw stopped();
          let q;
          try {
            q = nextHarem(await fetchQuests(id));
          } catch (e) {
            log(`#${i + 1} ${id}: episode list failed (${e.message}), skipped`, 'err');
            break;
          }
          if (!q) break;
          const who = q.harem_episode_info?.heroines?.[0]?.name || id;
          state.progress = `${i + 1}/${items.length} ${who}`;
          render();
          if (dryRun) {
            log(`[dry] ${who}: "${q.title}"`);
            break;
          }
          if (await playQuest(type, q.quest_id, { a_party_id: null, support_a_summon_id: null }) === 'finish') {
            if (q.quest_id === finished) {
              log(`${who}: "${q.title}" stays finished but uncleared, skipped`, 'err');
              break;
            }
            finished = q.quest_id;
            await claimPendingResults();
            continue;
          }
          state.done++;
          log(`${who}: "${q.title}" done`);
        }
      }
    }
    return `${state.done} episodes`;
  }

  const runHarem = ({ dryRun = false } = {}) => runEpisodeList({
    type: HAREM,
    noun: 'characters',
    fetchList: () => libraryList('/a_library/character_episodes', CONFIG.harem.displayFilter),
    fetchQuests: (id) => episodeQuests(HAREM, { character_id: id }),
    // Aroused / fused forms carry their own episodes.
    idsFor: (c) => [...new Set([c.character_id, c.aroused_character_id, c.fused_character_id])].filter((id) => id > 0),
    dryRun
  });

  const runSupport = ({ dryRun = false } = {}) => runEpisodeList({
    type: SUPPORT,
    noun: 'summons',
    fetchList: () => libraryList('/a_library/summon_episodes', CONFIG.support.displayFilter),
    fetchQuests: (id) => episodeQuests(SUPPORT, { summon_id: id }),
    idsFor: (s) => (s.summon_id > 0 ? [s.summon_id] : []),
    dryRun
  });

  // ------------------------------------------------------------------ epic --

  // { "<element>": [{ epic_id, event_id, event_name, prologue_quest_id, is_unlocked,
  //   first_access, required_item: { amount, possession_amount } }] }
  const epicList = async () => (await httpGet('/a_epic_subject')) || {};
  // Only opened chapters are listed; the next one appears once this one clears.
  const epicChapters = async (eventId) =>
    (await httpGet('/a_quests', { type: 'epic', event_id: eventId }))?.data || [];

  const onEpicSelect = () => fragment() === 'epic/epic_select'
    && typeof runningScene()?._delegate?.tabCallbackTab0 === 'function'
    && !!findWidget('tab_ui');

  const tabNumberFor = (elementType) => (Number(elementType) === 8 ? 6 : Number(elementType));
  // tab_N_node is the list container of tab N; only the selected one is visible.
  const tabShown = (n) => {
    const node = findWidget(`tab_${n}_node`, null, false);
    return !!node && visibleChain(node);
  };

  // Navigating to the same fragment doesn't rebuild it, so a refresh goes via the portal.
  async function openEpicSelect(refresh) {
    if (refresh && onEpicSelect()) {
      router().navigate('quest/q_portal_top');
      await waitFor(() => fragment() === 'quest/q_portal_top', CONFIG.screenWaitMs);
      await sleep(CONFIG.settleMs);
    }
    if (!onEpicSelect()) {
      router().navigate('epic/epic_select');
      if (!await waitFor(onEpicSelect, CONFIG.screenWaitMs)) throw new Error('epic_select did not open');
      await sleep(CONFIG.settleMs);
    }
  }

  // Pressing the tab runs createBannerList, which also sends the client's mark_as_read.
  async function selectEpicTab(elementType) {
    const n = tabNumberFor(elementType);
    if (tabShown(n)) return;
    const tab = findWidget(`tab_${n}`, findWidget('tab_ui'));
    if (!tab || !rawPress(tab)) throw new Error(`tab_${n} not pressable`);
    if (!await waitFor(() => tabShown(n), CONFIG.screenWaitMs)) throw new Error(`tab_${n} did not switch`);
    await sleep(CONFIG.settleMs);
  }

  // Epic 7005: Prologue, stories, battle, Epilogue, battle. The last one unlocks no story.
  const EPILOGUE = /epilogue|エピローグ/i;
  // Next chapter worth playing: the first open, uncleared one, if it's a story, or a battle
  // still before the epilogue costing at most maxBattleAp (and fightBattles is on).
  const nextEpicChapter = (chapters) => {
    const open = chapters
      .filter((q) => q.is_opened && !q.is_cleared)
      .sort((a, b) => a.quest_id - b.quest_id)[0];
    if (!open) return { open: null, play: false };
    if (open.type === 'epic_story') return { open, play: true };
    const pastEpilogue = chapters.some((q) => q.is_cleared && q.type === 'epic_story' && EPILOGUE.test(q.title || ''));
    const cheap = Number(open.quest_ap ?? 0) <= CONFIG.epic.maxBattleAp;
    return { open, play: open.type === 'epic_battle' && CONFIG.epic.fightBattles && !pastEpilogue && cheap, pastEpilogue };
  };

  // a_epic_subject has no clear flag: an unlocked epic has story left when its prologue was
  // never started or nextEpicChapter has something to play.
  async function epicStoryLeft(epic) {
    if (epic.first_access) return 'prologue';
    await readPause();
    const { open, play } = nextEpicChapter(await epicChapters(epic.event_id));
    if (!play) return null;
    return open.type === 'epic_battle' ? `battle "${open.title}" (${open.quest_ap ?? '?'} AP)` : `"${open.title}"`;
  }

  // ---------------------------------------------------------- epic battle --

  // Same contract as the hoster: window.__kamihimeAbilityPriority { status, lastBattleId, result }.
  const abilityState = () => window.__kamihimeAbilityPriority || null;
  // result only moves when the fight returns; these statuses mean it hasn't yet.
  const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding', 'paused', 'stopped'];

  async function waitEpicBattle(battleId) {
    const cfg = CONFIG.epic;
    const id = String(battleId);
    const engageBy = Date.now() + cfg.engageWaitMs;
    const deadline = Date.now() + cfg.battleTimeoutMs;
    while (Date.now() < deadline) {
      if (stopRequested) throw stopped();
      const st = abilityState();
      if (st && String(st.lastBattleId) === id) {
        if (st.status === 'error' || st.status === 'stalled') return st.status;
        const res = st.result;
        if (st.status && !ABILITY_BUSY.includes(st.status) && res) {
          if (res.won) return 'win';
          if (res.defeated) return 'defeat';
          if (res.aborted) return 'aborted';
          if (st.status === 'complete') return 'complete';
        }
      } else if (Date.now() > engageBy && st?.mode !== 'off') {
        return `not engaged (ability script on ${st?.lastBattleId ?? 'nothing'}, ${st?.status ?? 'no status'})`;
      }
      await sleep(1000);
    }
    return 'timeout';
  }

  // An unfocused window can leave the client's next_state/result unsent: the result then sits
  // in the unverified list and the quest stays open.
  async function claimPendingResults() {
    const list = await httpGet('/a_battles', { kind: 'unverified' }).catch(() => null);
    if (!Array.isArray(list?.data) || !list.data.length) return;
    const inst = api();
    if (typeof inst.confirmAllBattleResults === 'function') {
      await timed(inst.confirmAllBattleResults(), 'claim results');
    } else await httpPost('/a_battles/results');
    log(`  claimed ${list.data.length} pending result(s)`);
  }

  async function waitChapterCleared(epic, chapter) {
    const until = Date.now() + CONFIG.epic.resultWaitMs;
    while (Date.now() < until) {
      if (stopRequested) throw stopped();
      await sleep(3000);
      const q = (await epicChapters(epic.event_id)).find((c) => c.quest_id === chapter.quest_id);
      if (q?.is_cleared) return true;
      await claimPendingResults();
    }
    return false;
  }

  async function fightEpicBattle(epic, chapter) {
    if (!window.__kamihimeAbilityPriorityInstalled) throw new Error('ability script not running: nothing to fight with');
    const episode = (chapter.episodes || [])[0] || {};
    const parties = await httpGet('/a_parties/list');
    const ids = parties?.a_party_ids || [];
    const partyId = ids[Number(parties?.selected_order_number)] || episode.previous_a_party_id || ids.find((p) => p);
    const element = episode.previous_support_summon_element_type ?? episode.recommended_element_type ?? 0;
    await readPause();
    const sup = (await httpGet('/a_summons/supporters', { element_type: element }))?.data || [];
    const summonId = sup[0]?.summon_info?.a_summon_id;
    if (!partyId || !summonId) throw new Error(`${chapter.title}: no party (${partyId}) or supporter (${summonId})`);
    await pause();
    await timed(kh.createInstance('apiAParties').changeDeck(partyId), 'party');
    await pause();
    return playQuest('epic', chapter.quest_id, {
      a_party_id: partyId,
      support_a_summon_id: summonId,
      support_summon_tab_element_type: element,
      episode_num: episode.num ?? 1
    }, async (battleId, start) => {
      // What the client does with next_info after /start (hoster's navigateToBattle).
      const params = {
        a_battle_id: battleId,
        option_id: start?.option_id ?? null,
        a_quest_id: start?.a_quest_id,
        quest_id: chapter.quest_id,
        quest_type: 'epic',
        is_own_raid: false
      };
      router().navigate('battle', params, Object.assign({ ignoreImplicitRoute: false }, params));
      log(`  battle ${battleId}: ${chapter.title} (${sup[0].summon_info.name ?? 'supporter'})`);
      const outcome = await waitEpicBattle(battleId);
      if (outcome !== 'win' && outcome !== 'complete') {
        throw new Error(`battle ${battleId} ${outcome}: the quest stays open, finish or retire it by hand`);
      }
      if (await waitChapterCleared(epic, chapter)) return;
      throw new Error(`battle ${battleId} ${outcome} but "${chapter.title}" never showed cleared`);
    });
  }

  // Story chapters in order until the epic ends or a battle chapter blocks the chain.
  async function runEpicChapters(epic, justUnlocked) {
    // As _touchBanner: a first access starts the prologue straight away (null ids).
    if (justUnlocked || epic.first_access) {
      await pause();
      await playQuest('epic', epic.prologue_quest_id, { a_party_id: null, support_a_summon_id: null });
      state.done++;
      log('  Prologue done');
    }
    for (;;) {
      if (stopRequested) throw stopped();
      const { open, play, pastEpilogue } = nextEpicChapter(await epicChapters(epic.event_id));
      if (!open) return 'complete';
      if (!play) {
        if (pastEpilogue) return 'story complete';
        return `stopped at ${open.type} "${open.title}"${open.quest_ap ? ` (${open.quest_ap} AP)` : ''}`;
      }
      state.progress = `${epic.event_name}: ${open.title}`;
      render();
      await pause();
      const how = open.type === 'epic_battle'
        ? await fightEpicBattle(epic, open)
        : await playQuest('epic', open.quest_id, { a_party_id: 0, support_a_summon_id: 0 });
      if (how === 'finish') {
        log(`  "${open.title}": already over, claiming its result`);
        if (!await waitChapterCleared(epic, open)) {
          throw new Error(`"${open.title}": quest finished but never showed cleared, claim its result in the game`);
        }
      }
      state.done++;
      log(`  "${open.title}" done`);
    }
  }

  async function runEpic({ dryRun = false } = {}) {
    const cfg = CONFIG.epic;
    let dirty = false;
    for (const el of cfg.elements) {
      if (stopRequested) throw stopped();
      const name = ELEMENT_NAMES[el];
      state.progress = name;
      render();
      await openEpicSelect(dirty);
      dirty = false;
      await selectEpicTab(el);
      const entries = (await epicList())[String(el)] || [];
      log(`${name}: ${entries.length} epics, ${entries.filter((e) => !e.is_unlocked).length} locked`);
      for (const epic of entries.filter((e) => !e.is_unlocked || cfg.alsoUnlocked)) {
        if (stopRequested) throw stopped();
        state.progress = `${name} ${epic.event_name}`;
        render();
        const left = epic.is_unlocked ? await epicStoryLeft(epic) : null;
        if (epic.is_unlocked && !left) continue;
        const cost = Number(epic.required_item?.amount) || 0;
        if (dryRun) {
          log(`  [dry] ${epic.is_unlocked ? `finish from ${left}` : `unlock (${cost} gems) +`} ${epic.event_name}`);
          continue;
        }
        let justUnlocked = false;
        if (!epic.is_unlocked) {
          const have = Number(epic.required_item?.possession_amount) || 0;
          if (have - cost < cfg.gemReserve) throw new Error(`not enough gems for ${epic.event_name} (${have})`);
          await pause();
          const res = await httpPost(`/a_epic_subject/${epic.epic_id}`);
          if (res?.result === false) throw new Error(`unlock ${epic.epic_id}: ${res.reason || 'refused'}`);
          justUnlocked = true;
          state.unlocked++;
          dirty = true;
          log(`  unlocked ${epic.event_name}`);
        }
        const how = await runEpicChapters(epic, justUnlocked);
        dirty = true;
        log(`  ${epic.event_name}: ${how}`);
      }
    }
    if (dirty) await openEpicSelect(true).catch(() => {});
    return `${state.unlocked} unlocked, ${state.done} chapters`;
  }

  // ------------------------------------------------------------------ main --

  const onSetupScreen = () =>
    typeof runningScene()?._delegate?._touchSupportSummonPanel === 'function';
  const onStoryScreen = () => /^(scenario|harem)\//.test(fragment())
    || typeof runningScene()?._getScenarioId === 'function'
    || typeof runningScene()?._getHaremSceneId === 'function';
  const onResultScreen = () => /^quest\/q_003/.test(fragment())
    || !!findWidget('btn_back_top') || !!findWidget('btn_retry');
  const onBattleScreen = () => {
    const id = Number(runningScene()?.getBattleId?.());
    return Number.isFinite(id) && !/^quest\/q_003/.test(fragment());
  };

  const MAIN_NEVER_PRESS =
    /cancel|black|close|back|return|no$|dismiss|delete|retire|withdrawal|restart|quit|exit/i;
  const MAIN_CONFIRM_ORDER = [
    'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
    'btn_yes', 'btn_decide', 'btn_execute'
  ];
  const MAIN_RESULT_BUTTONS = ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_back_top'];
  const MAIN_REFILL_USE = /^btn_(?:[a-z0-9]+_)*(use|consume|recover|refill)(?:_[a-z0-9]+)*$/i;

  const mainPressedAt = new WeakMap();
  const pressOnce = (target, root) => {
    const w = typeof target === 'string' ? findWidget(target, root) : target;
    if (!w) return false;
    if (typeof w.isEnabled === 'function' && w.isEnabled() === false) return false;
    if (Date.now() - (mainPressedAt.get(w) || 0) < CONFIG.main.repressMs) return false;
    if (!rawPress(w)) return false;
    mainPressedAt.set(w, Date.now());
    return true;
  };

  const popupLayerNode = () => {
    const scene = runningScene();
    if (!scene) return null;
    if (scene.popupLayer) return scene.popupLayer;
    if (scene._popupLayer) return scene._popupLayer;
    return findWidget('popupLayer', scene, false);
  };

  const visiblePopupNodes = () =>
    (popupLayerNode()?.getChildren?.() || []).filter((n) => visibleChain(n));

  const collectButtons = (root) => {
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

  const pressMainPopup = () => {
    const belt = findWidget('element_belt');
    const caution = belt?.getParent?.();
    if (caution && pressOnce('btn_ok', caution)) return 'element-caution/btn_ok';

    for (const popup of visiblePopupNodes()) {
      const buttons = collectButtons(popup).filter((b) => b.enabled);
      const useBtn = buttons.find((b) => MAIN_REFILL_USE.test(b.name));
      if (useBtn) {
        const text = nodeTexts(popup).join(' ');
        if (/elixir|recover|restore|\b(AP|BP)\b/i.test(text)) {
          if (!CONFIG.main.autoRefill) return 'refill-needed';
          if (pressOnce(useBtn.node)) return `refill/${useBtn.name}`;
        }
      }
      const confirm = buttons
        .filter((b) => MAIN_CONFIRM_ORDER.includes(b.name) && !MAIN_NEVER_PRESS.test(b.name))
        .sort((a, b) => MAIN_CONFIRM_ORDER.indexOf(a.name) - MAIN_CONFIRM_ORDER.indexOf(b.name));
      for (const b of confirm) {
        if (pressOnce(b.node)) return `${popup._name || 'popup'}/${b.name}`;
      }
    }
    return null;
  };

  const findSkipButton = () => {
    let hit = null;
    const walk = (node) => {
      if (!node || hit) return;
      const name = node._name;
      if (typeof name === 'string' && /skip/i.test(name) && !MAIN_NEVER_PRESS.test(name)
        && visibleChain(node) && (!node.isEnabled || node.isEnabled() !== false)) {
        hit = node;
        return;
      }
      (node.getChildren?.() || []).forEach(walk);
    };
    walk(runningScene());
    return hit;
  };

  const supporterPanels = () => {
    const controller = runningScene()?._delegate?._getSupporterListController?.();
    const inner = controller?._scrollContentNode?.getInnerContainer?.();
    const panels = (inner?.getChildren?.() || []).filter((n) => {
      try { return !!n.getUserData?.()?.summon_info; } catch (_) { return false; }
    });
    return { controller, panels };
  };

  async function mainStartFromSetup() {
    const cfg = CONFIG.main;
    const delegate = runningScene()?._delegate;
    if (typeof delegate?._touchSupportSummonPanel !== 'function') {
      throw new Error('not on setup screen');
    }

    let panels = [];
    let controller = null;
    for (let i = 0; i < 20; i++) {
      if (stopRequested) throw stopped();
      ({ controller, panels } = supporterPanels());
      if (panels.length) break;
      await sleep(500);
    }
    if (!panels.length) throw new Error('no supporters loaded on setup screen');

    await sleep(cfg.stepDelayMs);
    const pick = panels[cfg.supporterIndex] ? cfg.supporterIndex : 0;
    const panel = panels[pick];
    const info = panel.getUserData();
    delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
    delegate._touchSupportSummonPanel(panel, info);
    log(`  support #${pick}: ${info?.summon_info?.name || 'supporter'}`);
    await sleep(cfg.walkStepDelayMs);

    let pressedGo = false;
    for (let i = 0; i < 20; i++) {
      if (stopRequested) throw stopped();
      await sleep(400);
      const popup = findWidget('party_change');
      if (!popup) continue;
      await sleep(cfg.stepDelayMs);
      if (pressOnce('btn_blue', popup)) { pressedGo = true; break; }
    }
    if (!pressedGo) throw new Error('party_change popup did not appear');

    await sleep(cfg.walkStepDelayMs);
    const deadline = Date.now() + cfg.confirmWaitMs;
    while (Date.now() < deadline) {
      if (stopRequested) throw stopped();
      if (onStoryScreen() || onBattleScreen() || onResultScreen()) return;
      const act = pressMainPopup();
      if (act === 'refill-needed') throw new Error('out of AP (autoRefill is off)');
      await sleep(act ? cfg.stepDelayMs : 250);
    }
    if (!onStoryScreen() && !onBattleScreen() && !onResultScreen()) {
      throw new Error('quest did not start after setup confirm');
    }
  }

  async function driveMainEpisode(quest) {
    const cfg = CONFIG.main;
    let sawBattleOrStory = false;
    let resultSince = 0;
    let offScreenSince = 0;
    const deadline = Date.now() + cfg.battleTimeoutMs;

    while (Date.now() < deadline) {
      if (stopRequested) throw stopped();

      if (onBattleScreen()) {
        sawBattleOrStory = true;
        resultSince = 0;
        offScreenSince = 0;
        const battleId = runningScene()?.getBattleId?.();
        log(`  battle ${battleId}: waiting for ability script`);
        const outcome = await waitEpicBattle(battleId);
        if (outcome !== 'win' && outcome !== 'complete') {
          throw new Error(`battle ${battleId} ${outcome}`);
        }
        await sleep(cfg.settleMs);
        continue;
      }

      if (onStoryScreen()) {
        sawBattleOrStory = true;
        resultSince = 0;
        offScreenSince = 0;
        const pop = pressMainPopup();
        if (pop) {
          await sleep(cfg.stepDelayMs);
          continue;
        }
        // Story runs in TyranoScript (kh.scenario.Scene) or AnimPlayer (kh.harem.Scene),
        // not cocos2d widgets.
        const scene = runningScene();
        if (typeof scene?.skip === 'function' && !scene._destroyTyranoFiredFlag) {
          let kag = null;
          try { kag = scene._getKag?.(); } catch (_) { /* iframe not ready */ }
          if (kag) {
            scene.skip();
            await sleep(cfg.stepDelayMs);
            continue;
          }
        }
        if (typeof scene?._getHaremSceneId === 'function' && scene.ap?.talkSequencer) {
          const frame = document.getElementById(kh?.env?.scenarioFrame || 'scenarioFrame');
          if (frame) frame.style.transform = '';
          try { scene.ap.remove?.(); } catch (_) { /* ignore */ }
          scene._navigate(true);
          await sleep(cfg.stepDelayMs);
          continue;
        }
        const skipBtn = findSkipButton();
        if (skipBtn && pressOnce(skipBtn)) {
          await sleep(cfg.stepDelayMs);
          continue;
        }
        await sleep(250);
        continue;
      }

      if (onResultScreen()) {
        sawBattleOrStory = true;
        offScreenSince = 0;
        if (!resultSince) resultSince = Date.now();
        const pop = pressMainPopup();
        if (pop) {
          await sleep(cfg.stepDelayMs);
          continue;
        }
        for (const name of MAIN_RESULT_BUTTONS) {
          if (pressOnce(name)) {
            await sleep(cfg.stepDelayMs);
            break;
          }
        }
        if (Date.now() - resultSince > cfg.resultWaitMs) {
          router().navigate('quest/q_001');
          await sleep(cfg.walkStepDelayMs);
          return;
        }
        await sleep(300);
        continue;
      }

      if (sawBattleOrStory && !onSetupScreen()) {
        if (!offScreenSince) offScreenSince = Date.now();
        if (Date.now() - offScreenSince > 2500) return;
      } else {
        offScreenSince = 0;
      }

      const pop = pressMainPopup();
      if (pop) {
        await sleep(cfg.stepDelayMs);
        continue;
      }
      await sleep(300);
    }
    throw new Error(`${quest.title}: episode timed out`);
  }

  // ---- AP refill (from the hoster) ----
  const apGainItems = async () =>
    unwrap(await timed(kh.createInstance('apiAItems').getApGain(), 'AP items'))?.data || [];
  const useApItem = async (aItemId, num = 1) =>
    unwrap(await timed(kh.createInstance('apiAItems').useItem(aItemId, num), 'use item'));
  const questPoints = async () =>
    (await httpGet('/a_players/me/quest_points'))?.quest_points || {};
  // The client caches quest points; an item used through the API leaves its start check on the old AP.
  const clearApCache = () => {
    try { kh.createInstance('myselfInfoRepository').clearQuestPointCache(); } catch (_) {}
  };
  const refillBudget = { left: 0 };

  // Returns AP on hand afterwards; the caller decides.
  async function ensureAp(cost) {
    const cfg = CONFIG.main;
    let pts = await questPoints();
    if ((pts.ap ?? 0) >= cost || !cfg.refillAp) return pts.ap ?? 0;

    const items = (await apGainItems()).filter((i) => cfg.refillItemIds.includes(i.item_id));
    let refilled = false;
    while ((pts.ap ?? 0) < cost && refillBudget.left > 0) {
      if (stopRequested) throw stopped();
      const item = items.find((i) => i.num > 0);
      if (!item) { log('  no refill items of the allowed kind left'); break; }
      try {
        await useApItem(item.a_item_id);
      } catch (err) {
        log(`  refill failed: ${String(err).slice(0, 100)}`, 'err');
        break;
      }
      item.num -= 1;
      refillBudget.left -= 1;
      refilled = true;
      await sleep(cfg.stepDelayMs);
      const before = pts.ap ?? 0;
      pts = await questPoints();
      log(`  refill: ${item.name}, AP ${before} -> ${pts.ap ?? '?'}, ${item.num} left`);
    }
    if (refilled) clearApCache();
    return pts.ap ?? 0;
  }

  async function runMain({ dryRun = false } = {}) {
    if (!dryRun && !window.__kamihimeAbilityPriorityInstalled) {
      throw new Error('ability script not running: nothing to fight with');
    }
    const ab = abilityState();
    refillBudget.left = CONFIG.main.refillAp ? CONFIG.main.maxRefills : 0;
    const savedMode = ab?.mode || 'auto';
    const activeMode = savedMode === 'off' ? 'auto' : savedMode;
    const setAb = (m) => {
      if (dryRun) return;
      if (typeof abilityState()?.setMode === 'function') abilityState().setMode(m, { persist: false });
    };

    // Keep ability script off until the support pick screen (q_002) is up.
    setAb('off');
    try {
      for (;;) {
        if (stopRequested) throw stopped();
        await readPause();
        const world = await httpGet('/a_worlds/current');
        const areas = (world?.a_areas || []).filter((a) => a.is_released);
        const area = areas.find((a) => (a.not_clear_quest_info?.main_num ?? 0) > 0);
        if (!area) break;

        state.progress = area.area_name || `Area ${area.area_id}`;
        render();

        const info = await httpPut('/a_quest_info/me', { current_a_area_id: area.a_area_id });
        if (info?.current_a_area_id !== area.a_area_id) {
          throw new Error(`failed to switch to area ${area.area_name}`);
        }
        await readPause();
        const quests = (await httpGet('/a_areas/current/quests', { type: 'main' }))?.data || [];
        const quest = quests.find((q) => !q.is_cleared);
        if (!quest) {
          log(`${area.area_name}: no uncleared quests returned, stopping`);
          break;
        }

        const episodeNum = (Number(quest.now_progress) || 0) + 1;
        const episode = (quest.episodes || []).find((e) => e.num === episodeNum)
          || (quest.episodes || [])[0] || {};
        const tag = `${area.area_name} — ${quest.title} (${episodeNum}/${quest.max_progress})`;
        state.progress = tag;
        render();

        if (dryRun) {
          log(`[dry] ${tag}${episode.episode_only ? ' [story-only]' : ''}`);
          break;
        }

        log(tag);
        setAb('off');
        if (episode.episode_only) {
          const out = await playQuest('scenario_only_main', quest.quest_id, {
            a_party_id: null,
            support_a_summon_id: null,
            episode_num: episodeNum
          });
          if (out === 'finish') await claimPendingResults();
          state.done++;
          log(`  ${tag} done (story-only)`, 'ok');
          await pause();
          continue;
        }
        const params = {
          target: 'quest',
          quest_id: quest.quest_id,
          owner_account_id: quest.owner_account_id,
          quest_type: 'main',
          episode_num: episodeNum,
          recommended_element_type: episode.recommended_element_type ?? 0,
          returnQuestRoute: 'quest/q_001',
          is_cost_returnable: quest.isCostReturnable ?? quest.is_cost_returnable
        };
        const cost = Number(quest.quest_ap ?? episode.quest_ap ?? 0);
        if (cost > 0) {
          const ap = await ensureAp(cost);
          if (ap < cost) throw new Error(`${tag}: need ${cost} AP, have ${ap}`);
        }
        router().navigate('quest/q_002', { q_002: params });
        if (!await waitFor(onSetupScreen, CONFIG.main.setupWaitMs)) {
          throw new Error(`${tag}: setup screen (q_002) did not open`);
        }
        await sleep(CONFIG.main.settleMs);

        // Support pick screen is up: enable the ability script now.
        setAb(activeMode);
        await mainStartFromSetup();
        await driveMainEpisode(quest);

        // Back off until the next support pick screen.
        setAb('off');
        state.done++;
        log(`  ${tag} done`, 'ok');
        await pause();
      }
      return `${state.done} episodes`;
    } finally {
      setAb(savedMode);
    }
  }

  // --------------------------------------------------------------- upgrade --

  // List items carry rare as ssrare/srare/rare and no name, max_level or exp.
  const RARITY = { ssrare: 'SSR', srare: 'SR', rare: 'R', SSR: 'SSR', SR: 'SR', R: 'R' };

  const characterList = async () => (await httpGet('/a_characters/', {
    display_filter_name: CONFIG.upgrade.displayFilter, page: 1, per_page: 100000, from_tower: false
  }))?.data || [];
  const character = (id) => httpGet(`/a_characters/${id}`);
  const upgradeInfo = (id) => httpGet(`/a_characters/${id}/enhance_evolve_info`);
  const spheres = async (id) =>
    Number((await httpGet(`/a_characters/${id}/enhance_exp_spheres`))?.level_exp?.has_amount) || 0;
  // { data: { "<level>": { level, point } } }, point = total exp from level 1.
  // 81-90 restart from 0: that's the exceed track.
  const expTable = async (id) =>
    (await httpGet('/characters/experience_point_list', { a_character_id: id }))?.data || {};

  const breakTargetFor = (c) => {
    const want = CONFIG.upgrade.breakTarget[RARITY[c.rare]];
    const max = Number(c.max_overlimit_count) || 0;
    if (want == null) return 0;
    return want === 'max' ? max : Math.min(want, max);
  };

  // Each character is tried on its own; a run only ends on a streak of failures.
  // fn returns 'skip', 'end' (stop cleanly), or anything else for done.
  async function eachCharacter(list, fn) {
    let streak = 0;
    for (const [i, c] of list.entries()) {
      if (stopRequested) throw stopped();
      state.progress = `${i + 1}/${list.length}`;
      render();
      try {
        const out = await fn(c, i);
        if (out === 'end') return;
        if (out === 'skip') state.skipped++;
        else state.done++;
        streak = 0;
      } catch (e) {
        if (e.message === 'stopped') throw e;
        state.failed++;
        log(`#${i + 1} ${c.a_character_id}: ${e.message}`, 'err');
        if (++streak >= CONFIG.upgrade.maxFailStreak) {
          throw new Error(`${streak} failures in a row, last: ${e.message}`);
        }
      }
    }
  }

  // One star per call even though next_overlimit_count takes a jump (0 -> 2 worked):
  // evolvable only says the next step is affordable, so stepping stops where materials run out.
  async function runBreak({ dryRun = false } = {}) {
    const list = await characterList();
    log(`${list.length} characters`);
    await eachCharacter(list, async (c, i) => {
      const target = breakTargetFor(c);
      let have = Number(c.overlimit_count) || 0;
      if (have >= target) return 'skip';
      const tag = `#${i + 1} ${RARITY[c.rare] || c.rare} ${c.a_character_id}`;
      if (dryRun) {
        log(`[dry] ${tag}: ${have} -> ${target}`);
        return 'skip';
      }
      const from = have;
      let name = '';
      while (have < target) {
        if (stopRequested) throw stopped();
        await readPause();
        if (!(await upgradeInfo(c.a_character_id))?.evolvable) break;
        await pause();
        const res = await httpPost(`/a_characters/${c.a_character_id}/evolve`, { next_overlimit_count: have + 1 });
        if (res?.character?.overlimit_count !== have + 1) {
          throw new Error(`evolve to ${have + 1}: ${JSON.stringify(res).slice(0, 200)}`);
        }
        have++;
        name = res.character.name || name;
      }
      if (have === from) {
        log(`${tag}: not evolvable at ${have} (materials?), skipped`, 'err');
        return 'skip';
      }
      log(`${tag} ${name}: ${from} -> ${have}${have < target ? ` (wanted ${target})` : ''}`, 'ok');
    });
    return `${state.done} broken, ${state.skipped} skipped, ${state.failed} failed`;
  }

  // max_level follows the current overlimit (SSR: 40 + 10 per star), so the cap is read
  // per character right before levelling it.
  // exp is read as progress inside the current level: every capture had exp 0, and if it
  // were a running total this reading only undershoots, never spends extra spheres.
  async function runLevel({ dryRun = false } = {}) {
    const cfg = CONFIG.upgrade;
    const list = await characterList();
    log(`${list.length} characters`);
    let table = null;
    await eachCharacter(list, async (c, i) => {
      await readPause();
      const d = await character(c.a_character_id);
      const tag = `#${i + 1} ${d?.rare || RARITY[c.rare]} ${d?.name || c.a_character_id}`;
      if (!d || d.level >= d.max_level) return 'skip';
      table ??= await expTable(c.a_character_id);
      const point = (lv) => Number(table[String(lv)]?.point);
      const need = point(d.max_level) - point(d.level) - (Number(d.exp) || 0);
      if (!(need > 0)) throw new Error(`no exp table entry for ${d.level} -> ${d.max_level}`);
      const pool = await spheres(c.a_character_id);
      if (dryRun) {
        log(`[dry] ${tag}: ${d.level} -> ${d.max_level}, ${need} exp (have ${pool})`);
        return 'skip';
      }
      let use = need;
      if (pool < need) {
        if (!cfg.spendPartial || pool <= 0) {
          log(`${tag}: needs ${need} exp, only ${pool} left`, 'err');
          return 'end';
        }
        use = pool;
      }
      await pause();
      const res = await httpPost(`/a_characters/${c.a_character_id}/enhance_by_exp_sphere`, {
        use_exp_point: use, use_bonus_point: 0, use_exceed_exp_point: 0
      });
      const after = res?.result?.after;
      if (res?.result?.success_type !== 'success' || !after) {
        throw new Error(`enhance: ${JSON.stringify(res).slice(0, 200)}`);
      }
      const ups = (res.result.character_ability_upgrades || []).map((u) => u.ability_name_after);
      log(`${tag}: ${d.level} -> ${after.level}${after.max ? '' : ` (cap ${d.max_level})`}, ${use} exp`
        + (ups.length ? `, ${ups.join(', ')}` : ''), 'ok');
      if (use < need) {
        state.done++;
        return 'end';
      }
    });
    return `${state.done} levelled, ${state.skipped} skipped, ${state.failed} failed`;
  }

  // ------------------------------------------------------------------- run --

  const RUNNERS = { harem: runHarem, support: runSupport, epic: runEpic, main: runMain, break: runBreak, level: runLevel };
  const LABELS = { harem: 'Harem', support: 'Support', epic: 'Epic', main: 'Main', break: 'Limit break', level: 'Level up' };

  const els = {};
  function log(msg, cls = '') {
    console.log(`[story:${state.mode}]`, msg);
    if (!els.log) return;
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
    els.log.appendChild(line);
    els.log.scrollTop = els.log.scrollHeight;
    while (els.log.children.length > 300) els.log.removeChild(els.log.firstChild);
  }

  // dryRun lists what would be done without sending a write (epic still walks the tabs).
  async function start(mode, opts = {}) {
    if (!RUNNERS[mode] || state.status === 'running' || state.status === 'stopping') return;
    stopRequested = false;
    Object.assign(state, {
      mode, status: 'running', progress: '', done: 0, unlocked: 0, skipped: 0, failed: 0, error: null
    });
    render();
    try {
      const summary = await RUNNERS[mode](opts);
      state.status = 'done';
      log(`${LABELS[mode]} finished: ${summary}`, 'ok');
    } catch (e) {
      if (e.message === 'stopped') {
        state.status = 'idle';
        log(`${LABELS[mode]} stopped after ${state.done}`);
      } else {
        state.status = 'error';
        state.error = e.message;
        log(`error: ${e.message}`, 'err');
      }
    }
    state.progress = '';
    render();
  }

  // Stop lands between API calls, so no quest is left open and no upgrade is cut in half.
  const stop = () => {
    if (state.status !== 'running') return;
    stopRequested = true;
    state.status = 'stopping';
    render();
  };

  // ----------------------------------------------------------------- panel --

  // Same look as the ability script's panel.
  const css = `
    #kh-story { position: fixed; left: 8px; bottom: 40px; z-index: 2147483647; width: 280px;
      max-height: 92vh; display: flex; flex-direction: column; background: rgba(0,0,0,.88);
      color: #ddd; font: 11px/1.35 Consolas, monospace; border: 1px solid #555;
      border-radius: 4px; }
    #kh-story * { box-sizing: border-box; }
    #kh-story button { background: #444; color: #ddd; border: 1px solid #666;
      border-radius: 3px; padding: 1px 7px; cursor: pointer; font: inherit; }
    #kh-story button:hover { filter: brightness(1.2); }
    #kh-story button:disabled { opacity: .4; cursor: default; filter: none; }
    #kh-story .hd { display: flex; gap: 4px; align-items: center; padding: 3px 6px;
      background: #222; user-select: none; cursor: move; touch-action: none; }
    #kh-story .hd .title { flex: 1; }
    #kh-story .dot { width: 7px; height: 7px; border-radius: 50%; background: #555; }
    #kh-story .dot.on { background: #2a6; }
    #kh-story .dot.busy { background: #e93; }
    #kh-story .bd { display: flex; flex-direction: column; gap: 4px; padding: 4px 6px;
      min-height: 0; overflow: auto; }
    #kh-story.collapsed .bd { display: none; }
    #kh-story .stats { display: flex; gap: 10px; align-items: center; color: #aaa; }
    #kh-story .stats b { color: #eee; font-weight: normal; }
    #kh-story .phase { color: #9f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #kh-story .phase.err { color: #f77; }
    #kh-story .btns { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    #kh-story .btns .lbl { width: 52px; color: #888; }
    #kh-story button.go { background: #2a6; }
    #kh-story button.go.stop { background: #a33; }
    #kh-story .log { min-height: 60px; max-height: 25vh; overflow: auto; color: #9cf;
      border-top: 1px solid #444; padding-top: 4px; user-select: text; }
    #kh-story .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-story .log .err { color: #f77; }
    #kh-story .log .ok { color: #9f9; }
  `;

  const POS_KEY = 'khStory.panelPos';
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };

  // Kept across loads and fully on screen. Touching the bottom edge pins the panel
  // there, so expanding it opens upwards instead of running off the frame.
  function makePlaceable(root, head) {
    const HOME = { left: '8px', top: 'auto', right: 'auto', bottom: '40px' };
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
    root.id = 'kh-story';
    root.innerHTML = `
      <div class="hd" title="Drag to move, double-click to send back to the corner">
        <span class="dot"></span><span class="title">Story Runner</span><button class="min">–</button>
      </div>
      <div class="bd">
        <div class="stats">done <b class="done">0</b> skipped <b class="skipped">0</b>
          failed <b class="failed">0</b></div>
        <div class="phase">idle</div>
        <div class="btns"><span class="lbl">Story</span>
          <button class="go" data-mode="harem"></button><button class="go" data-mode="support"></button><button class="go" data-mode="epic"></button><button class="go" data-mode="main"></button></div>
        <div class="btns"><span class="lbl">Upgrade</span>
          <button class="go" data-mode="break"></button><button class="go" data-mode="level"></button>
          <span style="flex:1"></span><button class="copy">Copy log</button></div>
        <div class="log"></div>
      </div>`;
    document.body.appendChild(root);

    Object.assign(els, {
      root,
      dot: root.querySelector('.dot'),
      done: root.querySelector('.done'),
      skipped: root.querySelector('.skipped'),
      failed: root.querySelector('.failed'),
      phase: root.querySelector('.phase'),
      modes: [...root.querySelectorAll('button[data-mode]')],
      copy: root.querySelector('.copy'),
      log: root.querySelector('.log')
    });

    const toggle = root.querySelector('.min');
    toggle.onclick = () => {
      toggle.textContent = root.classList.toggle('collapsed') ? '+' : '–';
    };
    ['keydown', 'keyup', 'keypress'].forEach((type) =>
      root.addEventListener(type, (event) => event.stopPropagation()));
    makePlaceable(root, root.querySelector('.hd'));
    for (const b of els.modes) {
      const mode = b.dataset.mode;
      b.onclick = () => (state.mode === mode && state.status === 'running' ? stop() : start(mode));
    }
    els.copy.onclick = copyLog;
    render();
  }

  function render() {
    if (!els.root) return;
    const busy = state.status === 'running' || state.status === 'stopping';
    for (const b of els.modes) {
      const mine = busy && state.mode === b.dataset.mode;
      b.textContent = mine ? (state.status === 'stopping' ? 'Stopping…' : `■ ${LABELS[b.dataset.mode]}`)
        : `▶ ${LABELS[b.dataset.mode]}`;
      b.classList.toggle('stop', mine);
      b.disabled = busy && !mine;
    }
    els.dot.classList.toggle('busy', busy);
    els.dot.classList.toggle('on', state.status === 'done');
    els.done.textContent = state.mode === 'epic' ? `${state.done} (${state.unlocked} unlocked)` : state.done;
    els.skipped.textContent = state.skipped;
    els.failed.textContent = state.failed;
    const label = LABELS[state.mode] || '';
    let text = 'idle';
    if (state.status === 'running') text = `${label}: ${state.progress}`;
    else if (state.status === 'stopping') text = `${label}: stopping…`;
    else if (state.status === 'done') text = `${label}: finished`;
    else if (state.status === 'error') text = `${label}: ${state.error}`;
    else if (state.mode) text = `${label}: stopped`;
    els.phase.textContent = text;
    els.phase.classList.toggle('err', state.status === 'error');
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

  buildUI();

  state.start = start;
  state.stop = stop;
  state.config = CONFIG;
})();
