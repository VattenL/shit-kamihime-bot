// ==UserScript==
// @name         Kamihime Story Runner
// @namespace    local.kamihime.tools
// @version      1.1.0
// @description  Skips through story through the API: every unread character harem episode, or every locked epic quest (unlocked element by element, story chapters up to the first battle).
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
    // Random wait before each API step; the client took 2-8 s per skip.
    stepDelayMs: [1500, 3500],
    apiTimeoutMs: 20000,
    screenWaitMs: 15000,
    settleMs: 1200,
    harem: {
      // Same list the Episodes screen draws, with the player's saved filter.
      displayFilter: 'episode_chara'
    },
    epic: {
      // Element types in the hoster's order. Tab N shows element N, tab 6 shows 8.
      elements: [0, 1, 2, 3, 4, 5, 8],
      // Also finish story chapters of epics that are already unlocked.
      alsoUnlocked: false,
      // Never unlock below this many gems.
      gemReserve: 0
    }
  };

  const ELEMENT_NAMES = {
    0: 'fire', 1: 'water', 2: 'wind', 3: 'thunder', 4: 'dark', 5: 'light', 8: 'phantom'
  };

  const state = window.__khStory = {
    mode: null, // harem | epic
    status: 'idle', // idle | running | stopping | done | error
    progress: '', done: 0, unlocked: 0, failed: null, log: []
  };
  let stopRequested = false;
  const stopped = () => new Error('stopped');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pause = () => {
    const [lo, hi] = CONFIG.stepDelayMs;
    return sleep(lo + Math.random() * (hi - lo));
  };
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
  async function playQuest(type, questId, startBody) {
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
        for (;;) {
          if (stopRequested) throw stopped();
          let q;
          try {
            q = nextHarem(await haremQuests(id));
          } catch (e) {
            log(`#${i + 1} ${id}: episode list failed (${e.message}), skipped`);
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
          await playQuest(HAREM, q.quest_id, { a_party_id: null, support_a_summon_id: null });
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
      const open = (await epicChapters(epic.event_id))
        .filter((q) => q.is_opened && !q.is_cleared)
        .sort((a, b) => a.quest_id - b.quest_id)[0];
      if (!open) return 'complete';
      if (open.type !== 'epic_story') return `stopped at ${open.type} "${open.title}"`;
      state.progress = `${epic.event_name}: ${open.title}`;
      render();
      await pause();
      await playQuest('epic', open.quest_id, { a_party_id: 0, support_a_summon_id: 0 });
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
        const cost = Number(epic.required_item?.amount) || 0;
        if (dryRun) {
          log(`  [dry] ${epic.is_unlocked ? 'finish' : `unlock (${cost} gems) +`} ${epic.event_name}`);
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

  // ------------------------------------------------------------------- run --

  const RUNNERS = { harem: runHarem, epic: runEpic };

  const log = (msg) => {
    state.log.push(`${new Date().toLocaleTimeString()} ${msg}`);
    if (state.log.length > 300) state.log.shift();
    console.log(`[story:${state.mode}]`, msg);
    render();
  };

  // dryRun lists what would be played (epic also walks the tabs) without starting anything.
  async function start(mode, opts = {}) {
    if (!RUNNERS[mode] || state.status === 'running' || state.status === 'stopping') return;
    stopRequested = false;
    Object.assign(state, { mode, status: 'running', progress: '', done: 0, unlocked: 0, failed: null });
    render();
    try {
      const summary = await RUNNERS[mode](opts);
      state.status = 'done';
      log(`finished: ${summary}`);
    } catch (e) {
      if (e.message === 'stopped') {
        state.status = 'idle';
        log(`stopped after ${state.done}`);
      } else {
        state.status = 'error';
        state.failed = e.message;
        log(`error: ${e.message}`);
      }
    }
    state.progress = '';
    render();
  }

  // Stop lands between quests, so none is left open.
  const stop = () => {
    if (state.status !== 'running') return;
    stopRequested = true;
    state.status = 'stopping';
    render();
  };

  // ----------------------------------------------------------------- panel --

  const UI_KEY = 'khStoryPanel';
  const loadUi = () => {
    try { return JSON.parse(localStorage.getItem(UI_KEY)) || {}; } catch (_) { return {}; }
  };
  const saveUi = () => {
    try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch (_) {}
  };
  const ui = Object.assign({ x: null, y: null, minimized: false }, loadUi());

  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'fixed', zIndex: 2147483647,
    font: '12px sans-serif', color: '#fff',
    background: 'rgba(0,0,0,.65)', border: '1px solid #888', borderRadius: '4px',
    userSelect: 'none', width: '230px'
  });

  // Header: drag handle, live summary when minimized, minimize toggle.
  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 6px',
    cursor: 'move', font: 'bold 11px sans-serif', background: 'rgba(255,255,255,.08)'
  });
  const title = document.createElement('div');
  Object.assign(title.style, { flex: '1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
  const minBtn = document.createElement('div');
  Object.assign(minBtn.style, { cursor: 'pointer', padding: '0 4px', font: 'bold 13px sans-serif' });
  header.append(title, minBtn);

  const body = document.createElement('div');
  Object.assign(body.style, { padding: '4px 6px' });
  const row = document.createElement('div');
  Object.assign(row.style, { display: 'flex', gap: '4px' });
  const status = document.createElement('div');
  Object.assign(status.style, {
    marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: '.85'
  });

  const buttons = {};
  for (const [mode, label] of [['harem', 'Harem'], ['epic', 'Epic']]) {
    const b = document.createElement('div');
    Object.assign(b.style, {
      flex: '1', textAlign: 'center', padding: '2px 0', font: 'bold 12px sans-serif',
      border: '1px solid #888', borderRadius: '3px', cursor: 'pointer'
    });
    b.dataset.label = label;
    b.addEventListener('click', () => {
      if (state.mode === mode && state.status === 'running') stop();
      else start(mode);
    });
    buttons[mode] = b;
    row.appendChild(b);
  }
  body.append(row, status);
  panel.append(header, body);

  // Kept fully on screen; with no saved spot it sits above the speed button.
  const place = () => {
    const w = panel.offsetWidth || 230;
    const h = panel.offsetHeight || 60;
    if (ui.x == null || ui.y == null) {
      ui.x = 6;
      ui.y = window.innerHeight - h - 30;
    }
    ui.x = Math.max(0, Math.min(ui.x, window.innerWidth - w));
    ui.y = Math.max(0, Math.min(ui.y, window.innerHeight - h));
    panel.style.left = `${ui.x}px`;
    panel.style.top = `${ui.y}px`;
  };

  let drag = null;
  header.addEventListener('pointerdown', (e) => {
    if (e.target === minBtn || e.button !== 0) return;
    drag = { dx: e.clientX - ui.x, dy: e.clientY - ui.y };
    header.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  header.addEventListener('pointermove', (e) => {
    if (!drag) return;
    ui.x = e.clientX - drag.dx;
    ui.y = e.clientY - drag.dy;
    place();
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    saveUi();
  };
  header.addEventListener('pointerup', endDrag);
  header.addEventListener('pointercancel', endDrag);
  minBtn.addEventListener('click', () => {
    ui.minimized = !ui.minimized;
    saveUi();
    render();
    place();
  });
  window.addEventListener('resize', place);

  function render() {
    const busy = state.status === 'running' || state.status === 'stopping';
    for (const [mode, b] of Object.entries(buttons)) {
      const mine = busy && state.mode === mode;
      b.textContent = mine ? (state.status === 'stopping' ? 'Stopping…' : `■ ${b.dataset.label}`) : `▶ ${b.dataset.label}`;
      b.style.borderColor = mine ? '#f80' : '#888';
      b.style.opacity = busy && !mine ? '.4' : '1';
      b.style.pointerEvents = busy && !mine ? 'none' : 'auto';
    }
    const counts = state.mode === 'epic' ? `${state.unlocked} unlocked, ${state.done} ch` : `${state.done} ep`;
    let text = 'idle';
    if (state.status === 'running') text = `${counts} | ${state.progress}`;
    else if (state.status === 'stopping') text = `stopping… ${counts}`;
    else if (state.status === 'done') text = `✓ ${state.mode}: ${counts}`;
    else if (state.status === 'error') text = `✗ ${state.failed}`;
    else if (state.mode) text = `stopped ${state.mode}: ${counts}`;
    status.textContent = text;
    status.style.color = state.status === 'error' ? '#f88' : '#fff';

    body.style.display = ui.minimized ? 'none' : 'block';
    panel.style.width = ui.minimized ? '150px' : '230px';
    minBtn.textContent = ui.minimized ? '▢' : '–';
    minBtn.title = ui.minimized ? 'Expand' : 'Minimize';
    title.textContent = ui.minimized && busy ? `Story ■ ${state.mode} ${state.done}` : 'Story';
    title.style.color = state.status === 'error' ? '#f88' : busy ? '#fb4' : '#fff';
    panel.style.borderColor = busy ? '#f80' : state.status === 'error' ? '#f44' : '#888';
    panel.title = state.log.slice(-8).join('\n');
  }
  render();
  document.body.appendChild(panel);
  place();

  state.start = start;
  state.stop = stop;
  state.config = CONFIG;
})();
