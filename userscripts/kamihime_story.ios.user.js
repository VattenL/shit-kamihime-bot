// ==UserScript==
// @name         Kamihime Story Runner (iOS)
// @namespace    local.kamihime.tools
// @version      1.4.2
// @description  Through the API: skips every unread character harem episode or every locked or unfinished epic quest (unlocked element by element, story chapters, battle chapters before the epilogue fought by the ability script); limit breaks characters to a per-rarity target and levels them to their current cap.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/game/app.html*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

// Built from kamihime_story.user.js 1.4.2 by
// tools/build_userscripts_ios.py for Safari + Userscripts on the SP client.
// Edit the source and rebuild; changes made here are overwritten.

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
    mode: null, // harem | epic | break | level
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
      } else if (kind === 'harem-character') {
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

  // Response order is the grid order (left to right, top to bottom).
  const haremCharacters = async () => (await httpGet('/a_library/character_episodes', {
    harem: true, page: 1, per_page: 100000, display_filter_name: CONFIG.harem.displayFilter
  }))?.data || [];

  const haremQuests = async (characterId) =>
    (await httpGet('/a_quests', { type: HAREM, character_id: characterId }))?.data || [];

  // Episodes unlock one after another ("reason":"episode"), so the list is
  // re-read after every clear.
  const nextHarem = (list) => list.find((q) => q.is_opened && !q.is_cleared && !q.is_restricted);

  async function runHarem({ dryRun = false } = {}) {
    const chars = (await haremCharacters()).filter((c) => c.unread_episode);
    log(`${chars.length} characters with unread episodes`);
    for (const [i, c] of chars.entries()) {
      // Aroused / fused forms carry their own episodes.
      const ids = [...new Set([c.character_id, c.aroused_character_id, c.fused_character_id])]
        .filter((id) => id > 0);
      for (const id of ids) {
        let finished = null;
        for (;;) {
          if (stopRequested) throw stopped();
          let q;
          try {
            q = nextHarem(await haremQuests(id));
          } catch (e) {
            log(`#${i + 1} ${id}: episode list failed (${e.message}), skipped`, 'err');
            break;
          }
          if (!q) break;
          const who = q.harem_episode_info?.heroines?.[0]?.name || id;
          state.progress = `${i + 1}/${chars.length} ${who}`;
          render();
          if (dryRun) {
            log(`[dry] ${who}: "${q.title}"`);
            break;
          }
          if (await playQuest(HAREM, q.quest_id, { a_party_id: null, support_a_summon_id: null }) === 'finish') {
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

  const RUNNERS = { harem: runHarem, epic: runEpic, break: runBreak, level: runLevel };
  const LABELS = { harem: 'Harem', epic: 'Epic', break: 'Limit break', level: 'Level up' };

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
          <button class="go" data-mode="harem"></button><button class="go" data-mode="epic"></button></div>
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
