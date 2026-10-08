// ==UserScript==
// @name         Kamihime Panel
// @namespace    local.kamihime.tools
// @version      1.1.1
// @description  Ability script (Auto / Script / Off + REC), raid hoster and quest loop in one panel with three tabs.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

// Three scripts in one file, each its own section with its own logic, joined
// only by the shared panel (khPanel) and the window globals they already used
// to talk to each other (__kamihimeAbilityPriority, khHost, khQuestLoop):
//   ability    kamihime_ability_script.user.js 1.11.2
//   hoster     kamihime_host.user.js 1.13.1
//   quest loop kamihime_quest_loop.user.js 1.1.0
// Install this INSTEAD of those: each section keeps its standalone install
// guard, so a standalone copy that loads first takes the page and this
// section's tab says so.

// ============================================================== panel shell ==
//
// One panel for the three sections below: the header (title, the ability
// section's REC + mode buttons, collapse), a tab row and one pane per tab. The
// look is the ability script's panel. Each section fills its own pane through
// window.khPanel and keeps its own logic; the tabs' dots are the old panels'
// status dots (green = on, orange = busy).
(() => {
  'use strict';
  if (window.khPanel) return;

  const POS_KEY = 'khPanel.pos';
  const TAB_KEY = 'khPanel.tab';
  const COLLAPSED_KEY = 'khPanel.collapsed';
  // Storage can throw (private window, blocked site data).
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };

  // Rules only for what the sections build with class names (the hoster's and
  // quest loop's innerHTML, the tabs). The ability section styles inline.
  const CSS = `
    #kh-panel { position: fixed; top: 8px; right: 8px; z-index: 2147483647; width: 400px;
      max-height: 92vh; display: flex; flex-direction: column; background: rgba(0,0,0,.88);
      color: #ddd; font: 11px/1.35 Consolas, monospace; border: 1px solid #555;
      border-radius: 4px; }
    #kh-panel * { box-sizing: border-box; }
    #kh-panel button { background: #444; color: #ddd; border: 1px solid #666;
      border-radius: 3px; padding: 1px 7px; cursor: pointer; font: inherit; }
    #kh-panel button:hover { filter: brightness(1.2); }
    #kh-panel input, #kh-panel select, #kh-panel textarea { background: #111; color: #eee;
      border: 1px solid #555; font: inherit; }
    #kh-panel .kh-head { display: flex; gap: 4px; align-items: center; padding: 3px 6px;
      background: #222; user-select: none; cursor: move; touch-action: none; }
    #kh-panel .kh-controls { display: flex; gap: 4px; align-items: center; }
    #kh-panel .kh-body { display: flex; flex-direction: column; min-height: 0; }
    #kh-panel.collapsed .kh-body { display: none; }
    #kh-panel .kh-tabs { display: flex; gap: 2px; padding: 3px 6px 0; background: #181818;
      border-bottom: 1px solid #444; user-select: none; }
    #kh-panel .kh-tab { display: flex; align-items: center; gap: 5px; color: #999;
      background: #262626; border-bottom: 0; border-radius: 3px 3px 0 0; padding: 2px 9px; }
    #kh-panel .kh-tab.active { background: #3a3a3a; color: #eee; }
    #kh-panel .kh-dot { width: 7px; height: 7px; border-radius: 50%; background: #555; }
    #kh-panel .kh-dot.on { background: #2a6; }
    #kh-panel .kh-dot.busy { background: #e93; }
    #kh-panel .kh-pane { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
    #kh-panel .kh-note { padding: 6px; color: #aaa; white-space: pre-wrap; }
    #kh-panel .kh-note.err { color: #f77; }

    #kh-panel .kh-sec { display: flex; flex-direction: column; gap: 4px; padding: 4px 6px; }
    #kh-panel .kh-sec .pts { display: flex; gap: 10px; align-items: center; color: #aaa; }
    #kh-panel .kh-sec .pts b { color: #eee; font-weight: normal; }
    #kh-panel .kh-sec .battle { margin-left: auto; padding: 0 5px; border: 1px solid #555;
      border-radius: 3px; color: #888; }
    #kh-panel .kh-sec .battle.on { color: #9f9; border-color: #2a6; }
    #kh-panel .kh-sec .phase { color: #9f9; white-space: nowrap; overflow: hidden;
      text-overflow: ellipsis; }
    #kh-panel .kh-sec .rows { max-height: 150px; overflow-y: auto; border-top: 1px solid #333;
      border-bottom: 1px solid #333; }
    #kh-panel .kh-sec .row { display: flex; align-items: center; gap: 7px; padding: 1px 0; }
    #kh-panel .kh-sec .nm { width: 60px; text-transform: capitalize; color: #ddd; }
    #kh-panel .kh-sec .meta { flex: 1; color: #888; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; }
    #kh-panel .kh-sec .tag { color: #aaa; }
    #kh-panel .kh-sec .tag.max { color: #e93; }
    #kh-panel .kh-sec .tag.skip { color: #f77; }
    #kh-panel .kh-sec label.opt, #kh-panel .kh-sec label.cfg { display: flex; align-items: center;
      gap: 6px; color: #aaa; cursor: pointer; }
    #kh-panel .kh-sec .cfg input { width: 64px; }
    #kh-panel .kh-sec small { color: #777; }
    #kh-panel .kh-sec .btns { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
    #kh-panel .kh-sec button.go { background: #2a6; }
    #kh-panel .kh-sec button.go.stop { background: #a33; }
    #kh-panel .kh-sec .warn { color: #f77; }
    #kh-panel .kh-sec .log { min-height: 60px; max-height: 25vh; overflow: auto; color: #9cf;
      border-top: 1px solid #444; padding-top: 4px; user-select: text; }
    #kh-panel .kh-sec .log div { white-space: pre-wrap; word-break: break-word; }
    #kh-panel .kh-sec .log .err { color: #f77; }
    #kh-panel .kh-sec .log .ok { color: #9f9; }
  `;

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const style = el('style');
  style.textContent = CSS;
  (document.head || document.documentElement).appendChild(style);

  const root = el('div');
  root.id = 'kh-panel';
  // Keys typed into the panel must not reach the game's keyboard handlers.
  ['keydown', 'keyup', 'keypress'].forEach((type) =>
    root.addEventListener(type, (event) => event.stopPropagation()));

  const head = el('div', 'kh-head');
  head.title = 'Kéo để di chuyển, double-click để về góc phải';
  const controls = el('span', 'kh-controls');
  const toggle = el('button', '', '–');
  head.append(el('span', '', 'Kamihime'), el('span', '', ''), controls, toggle);
  head.children[1].style.flex = '1';
  const tabsRow = el('div', 'kh-tabs');
  const body = el('div', 'kh-body');
  body.append(tabsRow);
  root.append(head, body);

  const setCollapsed = (collapsed) => {
    root.classList.toggle('collapsed', collapsed);
    toggle.textContent = collapsed ? '+' : '–';
    store.set(COLLAPSED_KEY, collapsed ? '1' : '');
  };
  toggle.onclick = () => setCollapsed(!root.classList.contains('collapsed'));
  setCollapsed(store.get(COLLAPSED_KEY) === '1');

  // Position, kept across page loads. Clamped so the header always stays on
  // screen; the default is the top-right corner (CSS right:8px).
  const place = (left, top) => {
    const x = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - root.offsetWidth));
    const y = Math.min(Math.max(0, top), Math.max(0, window.innerHeight - head.offsetHeight));
    root.style.left = `${x}px`;
    root.style.top = `${y}px`;
    root.style.right = 'auto';
  };
  const savePlace = () => {
    if (root.style.right !== 'auto') return;
    store.set(POS_KEY, JSON.stringify(
      { left: parseFloat(root.style.left), top: parseFloat(root.style.top) }));
  };
  const resetPlace = () => {
    Object.assign(root.style, { left: 'auto', top: '8px', right: '8px' });
    store.del(POS_KEY);
  };
  // Drag by the header (its buttons still click). Pointer capture keeps the
  // moves coming to the header even when the cursor outruns it over the canvas.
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
  // A smaller window must not strand the panel off screen.
  window.addEventListener('resize', () => {
    if (root.style.right === 'auto') place(parseFloat(root.style.left), parseFloat(root.style.top));
  });

  const tabs = new Map();
  // Read once: registering the first tab must not overwrite the remembered one
  // before that one has been registered.
  const wanted = store.get(TAB_KEY);
  const show = (id, { remember = true } = {}) => {
    if (!tabs.has(id)) return;
    tabs.forEach((entry, key) => {
      entry.button.classList.toggle('active', key === id);
      entry.pane.style.display = key === id ? '' : 'none';
    });
    if (remember) store.set(TAB_KEY, id);
  };
  // Idempotent: a section asks for its tab by id and gets the same one back.
  const tab = (id, label) => {
    if (tabs.has(id)) return tabs.get(id);
    const button = el('button', 'kh-tab');
    const dot = el('span', 'kh-dot');
    button.append(dot, label ?? id);
    button.onclick = () => show(id);
    const pane = el('div', 'kh-pane');
    pane.append(el('div', 'kh-note', 'đang chờ game load...'));
    tabsRow.append(button);
    body.append(pane);
    const entry = { button, dot, pane };
    tabs.set(id, entry);
    show(tabs.has(wanted) ? wanted : tabs.keys().next().value, { remember: false });
    return entry;
  };
  // Shown in a tab whose section did not start (its standalone script got the
  // page first).
  const notice = (id, text) => tab(id).pane.replaceChildren(el('div', 'kh-note err', text));

  // The page may drop the panel (the ability script's old overlay guarded for
  // it); put the same node back, contents and all.
  const ensure = () => {
    if (!document.body) return false;
    if (!document.body.contains(root)) {
      document.body.appendChild(root);
      let saved = null;
      try { saved = JSON.parse(store.get(POS_KEY) || 'null'); } catch (_) {}
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) place(saved.left, saved.top);
    }
    return true;
  };

  // Fixed order, whichever section gets going first.
  tab('ability', 'Ability');
  tab('host', 'Host');
  tab('loop', 'Quest loop');
  ensure();

  window.khPanel = { tab, show, notice, ensure, controls, root };
})();

// =================================================================== ability ==

(async () => {
  'use strict';

  const CONFIG = {
    execute: true,
    maxCycles: 100,
    maxAbilitiesPerCycle: 99,
    pollMs: 1100,
    abilityDelayMs: 1100,
    afterAttackDelayMs: 2200,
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
    // A run that ends without a win or a defeat (turn guard, cycle cap) performs
    // no reload, so the scene token never changes and the main loop would never
    // re-enter. Re-arm instead, bounded per battle.
    resumeOnStall: true,
    resumeDelayMs: 4000,
    maxResumesPerBattle: 30,
    // Consecutive request failures that retire a battle instead of re-arming it.
    // Without this, a battle that is already over gets re-entered every
    // resumeDelayMs and every rejected request pops the client's error dialog.
    maxErrorsPerBattle: 3,
    // On-screen panel: party, every ability slot, and a log of each action.
    overlay: true,
    overlayLogLines: 80,
    // Party block on the panel (every member and slot). Hidden for now; the
    // console still gets it from khAbility.party().
    overlayParty: false,
    // Script mode: hard cap on lines run in one battle, pauses included.
    maxScriptSteps: 1000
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
  // status.party_members carries the whole party, 7 entries: the soul/job + 4
  // kamihime on the field (0-4) and the 2 reserves (5-6), reserves with hp and 0-cooldown
  // ability_turns like anyone else (captured /start). Nothing in the payload
  // marks who is on the field, so slot order does: a reserve that comes in takes
  // the fallen member's slot. Casting or targeting 5-6 is a sub's skill.
  const FIELD_SLOTS = 5;
  const onField = (pos) => Number(pos) < FIELD_SLOTS;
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

  // The standalone ability (or priority) script got the page first.
  if (window.__kamihimeAbilityPriorityInstalled) {
    window.khPanel?.notice('ability', 'Ability script khác đang chạy (bản lẻ).'
      + ' Tắt nó trong Tampermonkey để dùng tab này.');
    return;
  }
  window.__kamihimeAbilityPriorityInstalled = true;
  window.__kamihimeAbilityPriority = { status: 'waiting-for-battle', config: CONFIG };
  const self = window.__kamihimeAbilityPriority;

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

  // Party view. Positions and slots are shown 1-based, as they read on screen
  // (P1 S2); the API and the rest of this file are 0-based (pos 0, slot 1).
  const colorName = (raw) => (typeof raw === 'number'
    ? COLOR_NAMES[raw] || String(raw)
    : String(raw || '').toLowerCase() || '-');

  // "[Deep Diving Beauty] Adele" -> "Adele", "Amon[Heavenly Awakening]" -> "Amon".
  const shortName = (name) => String(name ?? '?').replace(/\[[^\]]*\]/g, '').trim() || '?';

  const abilityDataFor = (state, pos, slot) => {
    const fromState = state?.ability?.[pos]?.[slot];
    if (fromState) return fromState;
    try {
      return battleWorld().characterAbilityList?.[pos]?.[slot]?.getAbilityData?.() || null;
    } catch (_) { return null; }
  };

  const describeParty = (state) => {
    const status = state?.status || {};
    return (status.party_members || []).map((member, pos) => {
      const bans = status.ability_bans?.[pos] || [];
      const unmet = status.ability_not_satisfied?.[pos] || [];
      return {
        pos, id: member.id, name: member.name ?? null, isJob: Boolean(member.is_job),
        hp: member.hp, maxHp: member.max_hp, burst: member.burst,
        abilities: (status.ability_turns?.[pos] || []).map((cooldown, slot) => {
          const data = abilityDataFor(state, pos, slot);
          return {
            slot, name: data?.name ?? null, color: colorName(data?.color),
            cooldown: Number(cooldown), banned: bans.includes(slot), unmet: unmet.includes(slot),
            targetType: data?.party_member_selectable
              ? (data.party_member_selectable_type || 'member') : null
          };
        })
      };
    });
  };

  const slotStatus = (ability) => {
    if (ability.banned) return 'banned';
    if (ability.unmet) return 'cond';
    return ability.cooldown === 0 ? 'ready' : `cd ${ability.cooldown}`;
  };

  const partyText = (state) => {
    const out = [`turn ${state?.turn?.number ?? '?'}`];
    describeParty(state).forEach((member) => {
      const dead = Number(member.hp) <= 0 ? '  DEAD' : '';
      out.push(`P${member.pos + 1} ${member.name ?? '?'}${member.isJob ? ' (job)' : ''}`
        + `  HP ${member.hp}/${member.maxHp}  BU ${member.burst ?? '-'}${dead}`);
      member.abilities.forEach((ability) => out.push(
        `  S${ability.slot + 1} ${ability.name ?? '?'} [${ability.color}] ${slotStatus(ability)}`
        + (ability.targetType ? ` -> ${ability.targetType}` : '')));
    });
    const summons = state?.status?.summon_turns || [];
    if (summons.length) {
      out.push(`Summon ${summons.map((turns, index) =>
        `U${index + 1}:${Number(turns) === 0 ? 'ready' : `cd ${turns}`}`).join('  ')}`);
    }
    return out.join('\n');
  };

  // Flat rows for console.table: one per ability slot.
  const partyRows = (state) => describeParty(state).flatMap((member) =>
    member.abilities.map((ability) => ({
      P: member.pos + 1, S: ability.slot + 1,
      character: `${member.name ?? '?'}${member.isJob ? ' (job)' : ''}`,
      ability: ability.name, color: ability.color, status: slotStatus(ability),
      target: ability.targetType
    })));

  // Panel state, kept across page loads. Storage can throw (private window,
  // blocked site data), so every access is wrapped.
  const store = {
    get(key, fallback) {
      try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} }
  };

  // auto = colour priority (the original behaviour), script = the panel's script
  // line by line, off = hands off, the battle is played by hand.
  const MODES = ['auto', 'script', 'off'];
  // pointer is the index of the next script line; a battle that ends in a win or
  // a loss sends it back to the top, a Stop or a hand-finished battle keeps its
  // place. While a run waits on a line,
  // paused is {index, message} and waiter resolves the wait ('resume' | 'stop').
  const control = {
    mode: MODES.includes(store.get('khAbility.mode')) ? store.get('khAbility.mode') : 'auto',
    text: store.get('khAbility.script', ''),
    pointer: 0, active: false, paused: null, waiter: null, stopRequested: false
  };

  // Script format, one action per line, numbered 1-based as on the panel:
  //   P2 S1         ability: character 2, slot 1
  //   P3 S2 > P1    ability that targets an ally (heal, revive, single buff)
  //   U5            summon slot 5
  //   U             any summon that is ready (last slot first, as auto does)
  //   attack        normal attack, ends the turn (burst as CONFIG.forceBurst)
  //   attack burst  /  attack noburst
  //   end auto      script done, auto mode plays the rest of the battle
  //   end attack    script done, attack every turn until the battle ends
  // `#` starts a comment. Without an `end`, running out of lines pauses the run.
  // Summon lines never pause: the supporter's eidolon changes from run to run,
  // and with it the cooldown of its slot, so a U line that can't go is skipped.
  const parseLine = (raw) => {
    const text = String(raw).replace(/#.*/, '').trim();
    if (!text) return null;
    const bad = { kind: 'error', message: `không hiểu "${text}"` };
    let m = /^p(\d+)\s*s(\d+)(?:\s*>\s*p(\d+))?$/i.exec(text);
    if (m) {
      const [pos, slot, target] = [m[1], m[2], m[3]].map((n) => (n == null ? null : Number(n) - 1));
      if (pos < 0 || slot < 0 || target < 0) return { ...bad, message: `đánh số từ 1: "${text}"` };
      return { kind: 'skill', pos, slot, target };
    }
    m = /^u(\d+)?$/i.exec(text);
    if (m) {
      if (m[1] == null) return { kind: 'summon', pos: null };
      return Number(m[1]) < 1 ? bad : { kind: 'summon', pos: Number(m[1]) - 1 };
    }
    m = /^attack(?:\s+(burst|noburst))?$/i.exec(text);
    if (m) return { kind: 'attack', burst: m[1] ? m[1].toLowerCase() === 'burst' : null };
    m = /^end\s+(auto|attack)$/i.exec(text);
    if (m) return { kind: 'end', then: m[1].toLowerCase() };
    return bad;
  };

  const scriptLines = () => control.text.split(/\r?\n/);
  const firstScriptError = () => {
    const lines = scriptLines();
    for (let i = 0; i < lines.length; i += 1) {
      const cmd = parseLine(lines[i]);
      if (cmd?.kind === 'error') return { index: i, message: cmd.message };
    }
    return null;
  };
  // Next runnable line at or after the pointer; null past the last one. Parsed
  // on every call, so edits made while paused take effect on Resume.
  const nextStep = () => {
    const lines = scriptLines();
    for (let i = control.pointer; i < lines.length; i += 1) {
      const cmd = parseLine(lines[i]);
      if (cmd) { control.pointer = i; return { index: i, cmd, raw: lines[i].trim() }; }
    }
    control.pointer = lines.length;
    return null;
  };

  const el = (tag, css, text) => {
    const node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (text != null) node.textContent = text;
    return node;
  };
  const BUTTON = 'background:#444;color:#ddd;border:1px solid #666;border-radius:3px;'
    + 'padding:1px 7px;cursor:pointer;font:inherit;';
  const FIELD = 'background:#111;color:#eee;border:1px solid #555;font:inherit;';

  const download = (text, name) => {
    const link = el('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  // Recorder state; the recorder itself sits next to the main loop. Declared
  // here because the panel draws it. lines is the script being written, turn
  // the T number of its next `# === T<n> ===` header.
  const RECORDINGS_KEY = 'khAbility.recordings';
  const rec = {
    armed: false, battleId: null, header: null, stage: null, roster: [], lines: [],
    actions: 0, turn: 1, turnOpen: false, prevMode: null, flash: null
  };
  // Saved recordings, { id: { name, recordedAt, endedBy, text } }.
  const loadRecordings = () => {
    try { return JSON.parse(store.get(RECORDINGS_KEY, '{}')) || {}; } catch (_) { return {}; }
  };
  const saveRecordings = (all) => {
    try { localStorage.setItem(RECORDINGS_KEY, JSON.stringify(all)); return true; } catch (_) { return false; }
  };

  // Panel over the canvas. textContent only: names come from the server.
  const overlay = (() => {
    let ui = null;
    const lines = [];
    const status = { text: '', error: false };

    // Draws into the shared panel (shell at the top of this file): REC and the
    // mode buttons in its header, the script box and log in the Ability tab.
    // Dragging, position and collapse belong to the shell.
    const build = () => {
      const panel = window.khPanel;
      const head = panel.controls;
      const recButton = el('button', BUTTON, 'REC');
      recButton.onclick = () => toggleRecording();
      head.append(recButton);
      const modeButtons = {};
      MODES.forEach((mode) => {
        const button = el('button', BUTTON, { auto: 'Auto', script: 'Script', off: 'Off' }[mode]);
        button.onclick = () => setMode(mode);
        modeButtons[mode] = button;
        head.append(button);
      });
      const body = panel.tab('ability', 'Ability').pane;

      const scriptBox = el('div', 'display:flex;flex-direction:column;gap:4px;padding:4px 6px;'
        + 'border-bottom:1px solid #444;');
      const editor = el('textarea', `${FIELD}width:100%;box-sizing:border-box;height:150px;`
        + 'resize:vertical;');
      editor.spellcheck = false;
      editor.placeholder = '# turn 1\nU5\nP1 S2\nP3 S2 > P1\nattack\n# ...\nend auto';
      editor.value = control.text;
      editor.oninput = () => {
        control.text = editor.value;
        store.set('khAbility.script', control.text);
      };

      const file = el('input');
      file.type = 'file';
      file.accept = '.txt,text/plain';
      file.style.display = 'none';
      file.onchange = async () => {
        const picked = file.files?.[0];
        if (!picked) return;
        editor.value = await picked.text();
        editor.oninput();
        file.value = '';
        // Also kept in the recordings list, so it can be loaded again after the
        // editor is overwritten. Re-importing a file of the same name replaces
        // its entry instead of piling up copies.
        const name = picked.name.replace(/\.txt$/i, '');
        const all = loadRecordings();
        const id = Object.keys(all).find((key) => all[key].name === name) || String(Date.now());
        all[id] = { name, recordedAt: Date.now(), endedBy: 'import', text: editor.value };
        const ok = saveRecordings(all);
        fillRecordings(id);
        logLine(`import ${picked.name}${ok ? '' : ' (không lưu được vào bản ghi)'}`);
      };
      const importButton = el('button', BUTTON, 'Import');
      importButton.onclick = () => file.click();
      const exportButton = el('button', BUTTON, 'Export');
      exportButton.onclick = () => download(control.text, 'kamihime-script.txt');

      // Saved recordings: Load puts one in the editor, Xóa forgets it.
      const recPick = el('select', `${FIELD}flex:1;min-width:0;`);
      const loadButton = el('button', BUTTON, 'Load');
      loadButton.onclick = () => {
        const picked = loadRecordings()[recPick.value];
        if (!picked) return;
        if (editor.value.trim() && editor.value !== picked.text
          && !window.confirm(`Thay script đang có bằng "${picked.name}"?`)) return;
        editor.value = picked.text;
        editor.oninput();
        if (!control.active) control.pointer = 0;
        logLine(`load ${picked.name}`);
        refresh();
      };
      const dropButton = el('button', BUTTON, 'Xóa');
      dropButton.onclick = () => {
        const all = loadRecordings();
        const picked = all[recPick.value];
        if (!picked || !window.confirm(`Xóa bản ghi "${picked.name}"?`)) return;
        delete all[recPick.value];
        saveRecordings(all);
        fillRecordings();
      };
      const recRow = el('div', 'display:flex;gap:4px;align-items:center;');
      recRow.append(el('span', '', 'bản ghi'), recPick, loadButton, dropButton);

      const lineInput = el('input', `${FIELD}width:44px;`);
      lineInput.type = 'number';
      lineInput.min = '1';
      const resumeButton = el('button', BUTTON, 'Resume');
      resumeButton.onclick = () => scriptRun(Math.max(0, (Number(lineInput.value) || 1) - 1));
      const restartButton = el('button', BUTTON, 'Từ đầu');
      restartButton.onclick = () => scriptRun(0);
      const stopButton = el('button', BUTTON, 'Stop');
      stopButton.onclick = () => scriptStop();
      const controls = el('div', 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;');
      controls.append(el('span', '', 'dòng'), lineInput, resumeButton, restartButton, stopButton,
        el('span', 'flex:1;'), importButton, exportButton, file);

      const statusEl = el('div', 'min-height:15px;white-space:pre-wrap;');
      scriptBox.append(editor, controls, recRow, statusEl);

      const pre = 'margin:0;padding:4px 6px;white-space:pre-wrap;overflow:auto;';
      const partyEl = el('pre', `${pre}border-bottom:1px solid #444;max-height:35vh;`
        + (CONFIG.overlayParty ? '' : 'display:none;'));
      const logEl = el('pre', `${pre}flex:1;min-height:60px;max-height:25vh;color:#9cf;`);
      logEl.textContent = lines.join('\n');
      body.replaceChildren(scriptBox, partyEl, logEl);
      ui = { recButton, modeButtons, scriptBox, editor, lineInput, recPick, statusEl, partyEl, logEl };
      fillRecordings();
    };

    // Newest first; `select` picks one by id (a fresh save).
    function fillRecordings(select) {
      if (!ui) return;
      const keep = select ?? ui.recPick.value;
      const all = Object.entries(loadRecordings())
        .sort(([, a], [, b]) => (b.recordedAt || 0) - (a.recordedAt || 0));
      ui.recPick.replaceChildren(...(all.length
        ? all.map(([id, entry]) => {
          const option = el('option', '', entry.name || id);
          option.value = id;
          return option;
        })
        : [el('option', '', '(chưa có)')]));
      if (all.some(([id]) => id === keep)) ui.recPick.value = keep;
    }

    const refresh = () => {
      if (!ui) return;
      MODES.forEach((mode) => {
        ui.modeButtons[mode].style.background = control.mode === mode ? '#2a6' : '#444';
      });
      if (rec.flash) {
        ui.recButton.textContent = rec.flash;
        ui.recButton.style.background = rec.flash === 'SAVED' ? '#1f5c34' : '#5a2a2a';
      } else {
        ui.recButton.textContent = rec.armed ? `● ${rec.actions}` : 'REC';
        ui.recButton.style.background = rec.armed ? '#b01c1c' : '#444';
      }
      ui.recButton.title = rec.armed
        ? 'Đang ghi trận này. Bấm để dừng và lưu (thắng thì tự lưu).'
        : 'Ghi trận tiếp theo đánh tay thành script.';
      ui.scriptBox.style.display = control.mode === 'script' ? 'flex' : 'none';
      if (document.activeElement !== ui.lineInput) ui.lineInput.value = String(control.pointer + 1);
      ui.statusEl.textContent = status.text;
      ui.statusEl.style.color = status.error ? '#f77' : '#9f9';
      syncDot();
    };

    // Tab dot: green while the bot may act (Auto / Script), orange while it is
    // on a battle.
    const syncDot = () => {
      const dot = window.khPanel?.tab('ability').dot;
      if (!dot) return;
      dot.classList.toggle('on', control.mode !== 'off');
      dot.classList.toggle('busy', ['running', 'resuming', 'paused'].includes(self.status));
    };

    const ensure = () => {
      if (!CONFIG.overlay || !window.khPanel?.ensure()) return false;
      if (!ui) { build(); refresh(); }
      return true;
    };

    // Put the cursor on a script line, so a pause lands on the thing to fix.
    const selectLine = (index) => {
      if (!ensure()) return;
      window.khPanel.show('ability');
      const all = ui.editor.value.split('\n');
      const start = all.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
      ui.editor.focus();
      ui.editor.setSelectionRange(start, start + (all[index] || '').length);
      ui.editor.scrollTop = Math.max(0, (index - 3) * 15);
    };

    return {
      ensure, refresh, selectLine, recordings: fillRecordings, dot: syncDot,
      // Script by difficulty swaps the editor's text without a confirm.
      loadScript(text) {
        control.text = text;
        store.set('khAbility.script', text);
        if (ui) ui.editor.value = text;
        refresh();
      },
      status(text, error = false) {
        status.text = text;
        status.error = error;
        if (ensure()) refresh();
      },
      party(text) { if (CONFIG.overlayParty && ensure()) ui.partyEl.textContent = text; },
      log(text) {
        lines.push(text);
        if (lines.length > CONFIG.overlayLogLines) lines.shift();
        if (!ensure()) return;
        ui.logEl.textContent = lines.join('\n');
        ui.logEl.scrollTop = ui.logEl.scrollHeight;
      }
    };
  })();

  const logLine = (text) => {
    console.log(`[Kamihime] ${text}`);
    overlay.log(text);
  };

  const release = (how) => {
    const waiter = control.waiter;
    control.waiter = null;
    control.paused = null;
    if (waiter) waiter(how);
  };

  // A run in flight sees the change through stale() and aborts; clearing the
  // scene token lets the main loop re-enter the battle under the new mode.
  // `persist: false` is the recorder's temporary Off, which must not outlive it.
  const setMode = (mode, { persist = true } = {}) => {
    if (control.mode === mode) return;
    control.mode = mode;
    if (persist) store.set('khAbility.mode', mode);
    if (control.waiter) release('stop');
    self.lastSceneToken = null;
    if (mode === 'off') self.status = 'off';
    overlay.status(mode === 'off' ? 'off: đánh tay' : '');
    logLine(`mode -> ${mode}`);
  };

  // Resume from a line and restart share this: a paused run continues in place,
  // anything else re-enters the current battle on the next poll.
  const scriptRun = (index) => {
    if (control.mode !== 'script') return;
    const bad = firstScriptError();
    if (bad) {
      overlay.status(`✗ L${bad.index + 1}: ${bad.message}`, true);
      overlay.selectLine(bad.index);
      return;
    }
    if (control.active && !control.paused) {
      overlay.status('đang chạy, bấm Stop trước', true);
      return;
    }
    control.pointer = index;
    control.stopRequested = false;
    overlay.status(`▶ từ L${index + 1}`);
    if (control.waiter) release('resume');
    else self.lastSceneToken = null;
  };

  const scriptStop = () => {
    if (control.waiter) release('stop');
    else if (control.active) control.stopRequested = true;
    overlay.status('■ stopped');
  };

  // Script by difficulty, set in the Host tab: { enabled, map: { difficulty:
  // recordingId } }. The Host tab writes it, this reads it fresh per battle, so
  // the key is shared by name only (see DIFFICULTY_SCRIPTS_KEY in the hoster).
  // A new battle whose quest difficulty has a recording mapped loads it and
  // switches to Script; any other difficulty switches to Auto. Off is never
  // touched: the main loop does not engage under Off (nor under REC's Off).
  const DIFFICULTY_SCRIPTS_KEY = 'khPanel.difficultyScripts';
  const readDifficultySetup = () => {
    try {
      const raw = JSON.parse(store.get(DIFFICULTY_SCRIPTS_KEY, '{}')) || {};
      return { enabled: raw.enabled === true, map: raw.map || {} };
    } catch (_) { return { enabled: false, map: {} }; }
  };

  // The battle scene answers getQuestType() but not which quest it is. The
  // client's navigation into the battle route carries quest_id / quest_type
  // (the hoster's navigateToBattle mirrors it), so it is recorded per battle id.
  // Hooked on the router's PROTOTYPE: the instance may be rebuilt per
  // navigation like the api singletons, the class is not.
  const battleQuests = new Map();
  const watchBattleRoute = () => {
    let router = null;
    try { router = kh.createInstance('router'); } catch (_) { return; }
    const proto = router && Object.getPrototypeOf(router);
    if (!proto || typeof proto.navigate !== 'function' || proto.__khAbilityRouteWatch) return;
    proto.__khAbilityRouteWatch = true;
    const navigate = proto.navigate;
    proto.navigate = function (route, params, ...rest) {
      try {
        if (route === 'battle' && params?.a_battle_id != null && params.quest_id != null) {
          battleQuests.set(String(params.a_battle_id),
            { questId: Number(params.quest_id), questType: params.quest_type });
        }
      } catch (_) { /* never break the client's navigation */ }
      return navigate.call(this, route, params, ...rest);
    };
  };

  // quest_id -> difficulty ('standard', 'expert', 'ultimate', 'ragnarok',
  // 'malicious', 'cataclysm', ... as the quest data spells it). A quest's
  // difficulty never changes, so one read per quest is enough. The raid list
  // (/a_quests?type=raid) holds every raid in one payload, the ones joined from
  // the request list included; other quest types are read one by one the way
  // the setup screen reads them (GET /a_quests/{id} with type + account_id).
  const questDifficulty = new Map();
  const difficultyMisses = new Set();
  let raidListReadAt = 0;
  let myAccountId = null;
  const noteDifficulties = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) { node.forEach((item) => noteDifficulties(item, depth + 1)); return; }
    if (node.quest_id != null && typeof node.difficulty === 'string') {
      questDifficulty.set(Number(node.quest_id), node.difficulty.toLowerCase());
    }
    Object.values(node).forEach((value) => noteDifficulties(value, depth + 1));
  };
  const questGet = async (url, json) =>
    unwrap(await kh.createInstance('apiABattles')._http.get({ url, json }));
  const readRaidList = async () => {
    if (Date.now() - raidListReadAt < 60000) return;
    raidListReadAt = Date.now();
    const body = await questGet('/a_quests', { type: 'raid' });
    noteDifficulties(body);
    // Own raids only, so their owner is this account.
    const own = Object.values(body?.raid_quest_lists || {})
      .flatMap((list) => list?.data || []).find((q) => q?.owner_account_id != null);
    if (own) myAccountId = own.owner_account_id;
  };
  const battleDifficulty = async (scene) => {
    const params = scene.routerParams || {};
    const nav = battleQuests.get(String(scene.getBattleId())) || {};
    const questId = Number(params.quest_id ?? nav.questId);
    if (!Number.isFinite(questId)) return null;
    const questType = String(params.quest_type ?? nav.questType ?? scene.getQuestType() ?? '');
    if (questDifficulty.has(questId)) return questDifficulty.get(questId);
    try { await readRaidList(); } catch (_) { /* fall through to the quest read */ }
    // A failed request can raise the client's error dialog, so each quest is
    // tried once per page load.
    if (!questDifficulty.has(questId) && !/raid/i.test(questType)
      && myAccountId != null && !difficultyMisses.has(questId)) {
      difficultyMisses.add(questId);
      try {
        noteDifficulties(await questGet(`/a_quests/${questId}`,
          { type: questType, account_id: myAccountId }));
      } catch (_) { /* unknown: leave the mode alone */ }
    }
    return questDifficulty.get(questId) ?? null;
  };

  // Once per battle id: a reload keeps the id, and a mode picked by hand
  // mid-battle must survive it.
  const difficultyApplied = new Set();
  const applyDifficultyScript = async (scene, battleId) => {
    if (difficultyApplied.has(battleId)) return;
    difficultyApplied.add(battleId);
    const setup = readDifficultySetup();
    if (!setup.enabled) return;
    const difficulty = await battleDifficulty(scene).catch(() => null);
    self.difficulty = difficulty;
    if (!difficulty) {
      logLine('độ khó: không đọc được, giữ mode');
      return;
    }
    const id = setup.map[difficulty];
    if (!id) {
      if (control.mode !== 'auto') logLine(`độ khó ${difficulty}: không gán script -> auto`);
      setMode('auto');
      return;
    }
    const all = loadRecordings();
    const picked = all[id];
    if (!picked) {
      logLine(`độ khó ${difficulty}: script đã gán không còn, giữ mode`);
      return;
    }
    if (control.text !== picked.text) {
      // The editor may hold work never saved as a recording; keep one copy of it
      // in the list instead of dropping it.
      const unsaved = control.text.trim()
        && !Object.values(all).some((entry) => entry.text === control.text);
      if (unsaved) {
        const name = '(editor trước khi đổi)';
        const key = Object.keys(all).find((k) => all[k].name === name) || String(Date.now());
        all[key] = { name, recordedAt: Date.now(), endedBy: 'backup', text: control.text };
        saveRecordings(all);
        overlay.recordings();
      }
      overlay.loadScript(picked.text);
    }
    control.pointer = 0;
    setMode('script');
    logLine(`độ khó ${difficulty} -> script "${picked.name}"`);
  };

  const errorText = (error) => {
    if (error instanceof Error) return error.message;
    try { return JSON.stringify(error?.body ?? error).slice(0, 200); } catch (_) { return String(error); }
  };

  // Party snapshot on demand: khAbility.party() from the console.
  const showParty = async () => {
    const scene = activeScene();
    if (!scene) return { skipped: 'no-scene' };
    const state = unwrap(await new kh.Api.InABattles().getStart(scene.getQuestType()));
    overlay.party(partyText(state));
    console.table(partyRows(state));
    return describeParty(state);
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

  // Terminal battles. A raid defeat keeps the battle open for the rescue flow, so
  // that one rebuilds the scene; everything else walks out for real.
  const finishBattle = async (outcome, questType) => {
    const out = { outcome, support: null };
    if (outcome === 'defeat' && CONFIG.supportRequestOnDefeat) {
      try { out.support = await sendSupportRequest(); } catch (e) { out.support = { error: String(e) }; }
    }
    await sleep(CONFIG.reloadDelayMs);
    if (!activeScene()) { out.left = 'scene-already-gone'; return out; }
    if (outcome === 'defeat' && /raid/i.test(String(questType))) {
      try { doReload(); out.reloaded = true; } catch (e) { out.reloadError = String(e); }
      return out;
    }
    if (CONFIG.exitOnFinish) out.exit = await exitBattle();
    return out;
  };

  const runBattle = async (scene) => {
    const battleId = scene.getBattleId();
    const questType = scene.getQuestType();
    // Snapshot the scene this run belongs to. A reload replaces it, and every
    // await below is a point where that can happen mid-flight.
    const startedOn = scene.__instanceId;
    // A mode switch on the panel also retires this run.
    const runMode = control.mode;
    const stale = () => sceneToken() !== startedOn || isRebuilding() || control.mode !== runMode;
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
      const done = !(current != null && max != null && current < max);
      if (!done) logLine(`stage clear -> stage ${current}/${max}`);
      return { done, state: fresh };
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
    // the top-level `ability` definitions and `fallen`, which are carried forward.
    // That is NOT safe for every field: `ready` / `is_condition_satisfy` inside the
    // definitions go stale when a skill resets another skill's cooldown, so a
    // "not usable" verdict on merged state is re-checked against a full read.
    // `fallen` is refreshed only when someone has died and a revive target might
    // be needed.
    const mergeStatus = (previous, body) => (!body?.status ? previous
      : { ...previous, status: body.status, can_action: body.can_action });
    const needsFallenRefresh = (state) =>
      (state?.status?.party_members || []).some((member) => Number(member.hp) <= 0)
      && (state?.fallen || []).length === 0;
    // A cooldown that went back to 0 between two reads within a turn: something
    // just reset it. Logged so resets can be read off the panel.
    const logResets = (before, after) => {
      const was = before?.status?.ability_turns || [];
      (after?.status?.ability_turns || []).forEach((turns, pos) => (turns || []).forEach((cd, slot) => {
        if (Number(cd) === 0 && Number(was[pos]?.[slot]) > 0) {
          logLine(`  ↺ P${pos + 1} S${slot + 1} reset (was cd ${was[pos][slot]})`);
        }
      }));
    };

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
        .filter((member) => onField(member.index) && !isNotSelectable(abilityData, member));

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
      if (!data || !member || !onField(position) || Number(member.hp) <= 0) return out;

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
    logLine(`=== battle ${battleId} (${questType}) ===`);
    overlay.party(partyText(initial));
    console.table(partyRows(initial));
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

    // Script mode: one line, one request, in order. Everything the server would
    // reject is checked first, and a failed line pauses the run in place until
    // the panel's Resume (re-read state, re-check the line) or Stop.
    const pickTarget = (state, abilityData, pos) => {
      const member = state?.status?.party_members?.[pos];
      if (!member || isNotSelectable(abilityData, member)) return null;
      if (abilityData.party_member_selectable_type === 'revive') {
        const fallen = (state?.fallen || [])
          .map((entry, index) => (entry ? { ...entry, index: entry.index ?? index } : null))
          .find((entry) => entry && (entry.index === pos || entry.id === member.id));
        return fallen ? { pos: fallen.index, isJob: Boolean(fallen.is_job), id: fallen.id } : null;
      }
      if (!onField(pos) || Number(member.hp) <= 0) return null;
      return { pos, isJob: Boolean(member.is_job), id: member.id };
    };

    const checkSkill = (state, cmd) => {
      const status = state?.status || {};
      const who = `P${cmd.pos + 1}`;
      const member = status.party_members?.[cmd.pos];
      if (!member) return { error: `${who} không có trong party` };
      if (!onField(cmd.pos)) return { error: `${who} ${shortName(member.name)} đang ở sub` };
      if (Number(member.hp) <= 0) return { error: `${who} ${shortName(member.name)} đã chết` };
      const turns = status.ability_turns?.[cmd.pos] || [];
      const label = `${who} S${cmd.slot + 1}`;
      if (cmd.slot >= turns.length) return { error: `${who} không có S${cmd.slot + 1}` };
      const data = state?.ability?.[cmd.pos]?.[cmd.slot] || abilityDataAt(cmd.pos, cmd.slot);
      const cooldown = Number(turns[cmd.slot]);
      if (cooldown !== 0) return { error: `${label} còn hồi ${cooldown} lượt` };
      if ((status.ability_bans?.[cmd.pos] || []).includes(cmd.slot)) {
        return { error: `${label} đang bị khóa` };
      }
      if ((status.ability_not_satisfied?.[cmd.pos] || []).includes(cmd.slot)
        || data?.ready === false || data?.is_condition_satisfy === false) {
        return { error: `${label} chưa đủ điều kiện` };
      }
      let target = null;
      if (data?.party_member_selectable) {
        target = cmd.target == null
          ? resolveMemberTarget(state, data).target
          : pickTarget(state, data, cmd.target);
        if (!target) {
          return { error: `${label}: không có mục tiêu hợp lệ`
            + (cmd.target == null ? '' : ` P${cmd.target + 1}`) };
        }
      } else if (cmd.target != null) {
        return { error: `${label} không chọn mục tiêu, bỏ "> P${cmd.target + 1}"` };
      }
      return { member, data, target };
    };

    const checkSummon = (state, cmd) => {
      const turns = state?.status?.summon_turns || [];
      if (cmd.pos >= turns.length) return `U${cmd.pos + 1} không tồn tại`;
      const cooldown = Number(turns[cmd.pos]);
      return cooldown === 0 ? null : `U${cmd.pos + 1} còn hồi ${cooldown} lượt`;
    };

    // Who stands where, and alive or not. A death, or a reserve taking a slot,
    // breaks every later `P<n>` line, so the script stops on either.
    const rosterOf = (state) => (state?.status?.party_members || [])
      .map((member) => ({ id: member.id, name: member.name, alive: Number(member.hp) > 0 }));
    const rosterChanges = (was, now) => now.flatMap((member, pos) => {
      const before = was[pos];
      if (!before) return [];
      if (before.id !== member.id) {
        return [`P${pos + 1} ${shortName(before.name)} -> ${shortName(member.name)}`];
      }
      return before.alive && !member.alive ? [`P${pos + 1} ${shortName(member.name)} đã chết`] : [];
    });

    // A turn went by: the turn counter moved, or a new stage started (which
    // restarts it). Unreadable numbers count as moved -- nothing to compare.
    const turnPassed = (before, after) => {
      const beforeStage = stageNo(before);
      const afterStage = stageNo(after);
      if (beforeStage != null && afterStage != null && afterStage !== beforeStage) return true;
      const beforeTurn = Number(before?.turn?.number);
      const afterTurn = Number(after?.turn?.number);
      return !(Number.isFinite(beforeTurn) && Number.isFinite(afterTurn)) || afterTurn > beforeTurn;
    };
    // Did a step the client saw fail reach the server anyway (timeout, dropped
    // connection)? Its mark is in the fresh state: the turn moved for an attack,
    // the cooldown started for a skill or summon.
    const stepLanded = (cmd, before, after) => {
      if (cmd.kind === 'attack') return turnPassed(before, after);
      const cooldownOf = (state) => Number(cmd.kind === 'skill'
        ? state?.status?.ability_turns?.[cmd.pos]?.[cmd.slot]
        : state?.status?.summon_turns?.[cmd.pos]);
      return cooldownOf(before) === 0 && cooldownOf(after) > 0;
    };

    const pauseAt = async (index, message) => {
      control.paused = { index, message };
      control.pointer = index;
      self.status = 'paused';
      logLine(`✗ L${index + 1}: ${message}`);
      overlay.status(`✗ L${index + 1}: ${message}\nsửa script rồi bấm Resume`, true);
      overlay.selectLine(index);
      const how = await new Promise((resolve) => {
        control.waiter = resolve;
        // The battle can end or reload while paused (played out by hand, manual
        // reload). Let go then, or the main loop would sit here and never pick
        // up the next battle. No requests: polling a finished battle errors.
        const watch = setInterval(() => {
          if (control.waiter !== resolve) clearInterval(watch);
          else if (stale()) { clearInterval(watch); release('stale'); }
        }, CONFIG.pollMs);
      });
      if (how === 'stale') {
        logLine(`L${index + 1}: trận đã đổi trong lúc pause, bỏ lượt chạy này`);
        overlay.status('trận đã đổi, script nhả pause');
      }
      self.status = 'running';
      return how;
    };

    // Returns 'auto' when the script hands the battle over (`end auto`).
    const scriptLoop = async () => {
      // A Stop that landed after the last run had already finished is stale here.
      control.stopRequested = false;
      let liveState = initial;
      let known = rosterOf(initial);
      // Pause on a line; false on Stop or when the battle moved on. On Resume the
      // state is re-read, since the battle may have been played on by hand, and
      // whatever the roster is now counts as acknowledged. A failed read pauses
      // again rather than throwing: a throw would spend the main loop's error
      // budget and pop the client's error dialog on every re-entry.
      const hold = async (index, message) => {
        let reason = message;
        for (;;) {
          const how = await pauseAt(index, reason);
          if (how === 'stale') { result.aborted = 'scene-reloaded'; return false; }
          if (how === 'stop') { result.stopped = true; return false; }
          try {
            liveState = await getState();
          } catch (error) {
            reason = `đọc state lỗi: ${errorText(error)}`;
            continue;
          }
          known = rosterOf(liveState);
          overlay.party(partyText(liveState));
          return true;
        }
      };
      logLine(`--- turn ${liveState?.turn?.number ?? '?'} ---`);
      for (let steps = 0; steps < CONFIG.maxScriptSteps; steps += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; return null; }
        if (control.stopRequested) {
          control.stopRequested = false;
          result.stopped = true;
          return null;
        }
        if (isDefeated(liveState)) {
          result.failed = true;
          result.defeated = true;
          result.failureReason = 'all party members are defeated';
          return null;
        }
        if (liveState?.can_action === false) {
          const outcome = await settleWin();
          if (outcome.done) { result.stalled = 'can_action-false'; return null; }
          result.stagesCleared += 1;
          liveState = outcome.state;
          continue;
        }
        const now = rosterOf(liveState);
        const changes = rosterChanges(known, now);
        known = now;
        if (changes.length) {
          if (!await hold(control.pointer, changes.join(', '))) return null;
          continue;
        }

        const step = nextStep();
        if (!step) {
          if (!await hold(control.pointer, 'hết script: thêm dòng rồi Resume')) return null;
          continue;
        }
        let { cmd } = step;
        const line = `L${step.index + 1}`;
        if (cmd.kind === 'error') {
          if (!await hold(step.index, cmd.message)) return null;
          continue;
        }
        if (cmd.kind === 'end' && cmd.then === 'auto') { logLine(`${line} end -> auto`); return 'auto'; }
        // `end attack` keeps the pointer on itself and attacks until the battle ends.
        const repeat = cmd.kind === 'end';
        if (repeat) cmd = { kind: 'attack', burst: null };
        overlay.status(`▶ ${line}: ${step.raw}`);

        // 'send' once the request is out: a failure before that sent nothing.
        let phase = 'read';
        let sentFrom = liveState;
        let body = null;
        try {
          if (cmd.kind === 'skill') {
            if (needsFallenRefresh(liveState)) liveState = await getState();
            let check = checkSkill(liveState, cmd);
            if (check.error) {
              // Merged state may be stale (see mergeStatus): re-read before giving up.
              const fresh = await getState();
              logResets(liveState, fresh);
              liveState = fresh;
              check = checkSkill(liveState, cmd);
            }
            if (check.error) {
              if (!await hold(step.index, check.error)) return null;
              continue;
            }
            const caster = { isJob: Boolean(check.member.is_job), id: check.member.id, pos: cmd.pos };
            const enemyTarget = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
            phase = 'send';
            sentFrom = liveState;
            const response = await api.postAbilityJson(
              questType, caster, cmd.slot, enemyTarget, check.target);
            body = unwrap(response);
            result.executed.push({
              line: step.index + 1, caster, abilityPos: cmd.slot,
              target: check.target ?? enemyTarget, abilityName: check.data?.name ?? null,
              scenarioCommands: commandsOf(body)
            });
            logLine(`${line} P${cmd.pos + 1} S${cmd.slot + 1} ${shortName(check.member.name)}`
              + (check.target ? ` -> P${check.target.pos + 1}` : ''));
          } else if (cmd.kind === 'summon') {
            // Skipped, never paused (see parseLine): the eidolon on this run need
            // not be the one the script was written or recorded with.
            const skip = (why) => {
              control.pointer = step.index + 1;
              result.summons.push({ line: step.index + 1, summonPos: cmd.pos, skipped: why });
              logLine(`${line} ${step.raw} bỏ qua: ${why}`);
            };
            const pos = cmd.pos ?? readySummon(liveState)?.summonPos ?? null;
            const error = pos == null ? 'không có summon nào sẵn sàng' : checkSummon(liveState, { pos });
            if (error) { skip(error); continue; }
            phase = 'send';
            try {
              body = unwrap(await api.postAttackSummonJson(questType, pos));
            } catch (error) {
              skip(`server từ chối: ${errorText(error)}`);
              continue;
            }
            result.summons.push({ line: step.index + 1, summonPos: pos, scenarioCommands: commandsOf(body) });
            logLine(`${line} summon U${pos + 1}`);
          } else {
            const target = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
            const burst = cmd.burst ?? (CONFIG.forceBurst || (
              typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
                ? world.battleUI.isFlgUseSpecialAttack() : false));
            phase = 'send';
            body = unwrap(await api.postAttack(questType, burst, target));
            result.attacks.push({
              line: step.index + 1, target, burstEnabled: burst,
              turn: body?.turn ?? null, scenarioCommands: commandsOf(body)
            });
            logLine(`${line} attack${burst ? ' (burst on)' : ''}`);
          }
        } catch (error) {
          const sent = phase === 'send';
          if (!await hold(step.index, `${sent ? 'request' : 'đọc state'} lỗi: ${errorText(error)}`)) {
            return null;
          }
          // Resending a step that did land would cast twice, or for an attack
          // play an extra turn. Skip it when its mark is already in the fresh
          // state -- unless Resume was pointed at another line on purpose.
          if (sent && control.pointer === step.index && stepLanded(cmd, sentFrom, liveState)) {
            if (!repeat) control.pointer = step.index + 1;
            logLine(`${line} server đã nhận lệnh này trước khi lỗi, không gửi lại`);
          }
          continue;
        }
        if (!repeat) control.pointer = step.index + 1;
        overlay.refresh();

        const commands = commandsOf(body);
        if (commands.includes('win')) {
          const outcome = await settleWin();
          if (outcome.done) { result.won = true; return null; }
          result.stagesCleared += 1;
          liveState = outcome.state;
          overlay.party(partyText(liveState));
          continue;
        }
        if (hasFailure(commands)) {
          result.failed = true;
          result.defeated = true;
          result.failureReason = `${line} scenario reported defeat`;
          return null;
        }
        if (cmd.kind === 'attack') {
          await sleep(CONFIG.afterAttackDelayMs);
          if (stale()) continue;
          try {
            liveState = await getState();
          } catch (error) {
            if (!await hold(control.pointer, `đọc state sau attack lỗi: ${errorText(error)}`)) return null;
            continue;
          }
          logLine(`--- turn ${liveState?.turn?.number ?? '?'} ---`);
          // Turn guard, as in auto mode: an attack the server took without moving
          // the turn would otherwise repeat forever under `end attack`.
          if (!turnPassed(sentFrom, liveState)) {
            if (!await hold(control.pointer,
              `attack không qua lượt (turn ${liveState?.turn?.number ?? '?'})`)) return null;
            continue;
          }
        } else {
          liveState = mergeStatus(liveState, body);
          logResets(sentFrom, liveState);
          await sleep(CONFIG.abilityDelayMs);
        }
        overlay.party(partyText(liveState));
      }
      result.stalled = 'script-step-cap';
      return null;
    };

    result.mode = runMode === 'script' ? 'script' : 'execute';
    let pendingState = initial;
    let handoff = null;
    if (runMode === 'script') {
      control.active = true;
      try { handoff = await scriptLoop(); } finally { control.active = false; overlay.refresh(); }
      pendingState = null;
    }
    for (let cycle = 0; (runMode === 'auto' || handoff === 'auto') && cycle < CONFIG.maxCycles;
      cycle += 1) {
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
      overlay.party(partyText(state));
      logLine(`--- turn ${state?.turn?.number ?? '?'} ---`);

      // Use the first summon that is ready before any character abilities.
      const summon = readySummon(state);
      if (summon) {
        try {
          // The API client derives /v1/a_battles/{activeBattleId}/summon_attack
          // from the current scene; no battle ID is hardcoded here.
          const body = unwrap(await api.postAttackSummonJson(questType, summon.summonPos));
          const before = liveState;
          liveState = mergeStatus(liveState, body);
          const commands = commandsOf(body);
          cycleResult.summon = { summonPos: summon.summonPos, scenarioCommands: commands };
          result.summons.push(cycleResult.summon);
          logLine(`summon U${summon.summonPos + 1}`);
          logResets(before, liveState);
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
      // True while liveState is a full read; a cast leaves it merged (see mergeStatus).
      let fullRead = true;
      for (let used = 0; used < CONFIG.maxAbilitiesPerCycle; used += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        let choice = pickNextAbility(liveState);
        if (!choice && !fullRead) {
          // Nothing usable on merged state: a reset may be hiding. Re-read once.
          const fresh = await getState();
          logResets(liveState, fresh);
          liveState = fresh;
          fullRead = true;
          if (stale()) { result.aborted = 'scene-reloaded'; break; }
          choice = pickNextAbility(liveState);
        }
        if (!choice) break;
        const caster = {
          isJob: Boolean(choice.member.is_job), id: choice.member.id, pos: choice.position
        };
        const enemyTarget = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        try {
          const response = await api.postAbilityJson(
            questType, caster, choice.slot, enemyTarget, choice.target);
          const body = unwrap(response);
          const before = liveState;
          liveState = mergeStatus(liveState, body);
          fullRead = false;
          const commands = commandsOf(body);
          const entry = {
            caster, abilityPos: choice.slot, target: choice.target ?? enemyTarget,
            status: response?.status ?? null, color: choice.data?.color ?? null,
            abilityName: choice.data?.name ?? null, priorityScore: choice.score,
            scenarioCommands: commands
          };
          cycleResult.executed.push(entry);
          result.executed.push(entry);
          logLine(`P${choice.position + 1} S${choice.slot + 1} ${shortName(choice.member.name)}`
            + ` [${colorName(choice.data?.color)}]`
            + (choice.target ? ` -> P${choice.target.pos + 1}` : ''));
          logResets(before, liveState);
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
        // A revive target just became possible: take a full read.
        if (needsFallenRefresh(liveState)) { liveState = await getState(); fullRead = true; }
      }
      if (result.won || result.failed || result.aborted) break;

      try {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        const target = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        const burstEnabled = CONFIG.forceBurst || (
          typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
            ? world.battleUI.isFlgUseSpecialAttack() : false);
        const body = unwrap(await api.postAttack(questType, burstEnabled, target));
        const commands = commandsOf(body);
        cycleResult.attack =
          { target, burstEnabled, turn: body?.turn ?? null, scenarioCommands: commands };
        result.attacks.push(cycleResult.attack);
        logLine(`attack${burstEnabled ? ' (burst on)' : ''}`);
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

    logLine(result.won ? '=== WIN ==='
      : result.defeated ? '=== DEFEAT ==='
        : result.stopped ? '=== stopped ==='
          : result.aborted ? `=== aborted: ${result.aborted} ===`
            : result.failed ? `=== ERROR: ${result.failureReason} ===`
              : `=== stopped: ${result.stalled || (result.turnGuard ? 'turn-guard' : 'cycle cap')} ===`);

    if (result.aborted || result.stopped) {
      console.info('[Kamihime] aborted:', result.aborted || 'stopped', result);
      return result;
    }
    // A finished battle, won or lost, sends the script back to the top.
    // can_action-false with no stage left is a win whose `win` command never
    // showed up (walked out below).
    if (runMode === 'script'
      && (result.won || result.defeated || result.stalled === 'can_action-false')) {
      control.pointer = 0;
      overlay.refresh();
    }
    if (result.won) result.post = await finishBattle('win', questType);
    else if (result.defeated) result.post = await finishBattle('defeat', questType);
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

  // ----------------------------------------------------------- recorder --
  //
  // REC turns a battle played by hand into a script in the panel's format (one
  // `# === T<n> ===` block per turn, ending in `end auto`). Every manual tap goes
  // through the same kh.Api.InABattles methods this script calls (checked live
  // for the ability priority script's macro recorder: the call counts match the
  // network log one for one), so wrapping the prototype sees all of them. Lines
  // come from successful responses only. Recording switches the panel to Off so
  // the bot's own requests stay out of it; the previous mode comes back on stop.
  //
  // Positions are taken from the request itself (the client sends chara_pos
  // 0-based, see data/fight_api_calls_*.json), so a recording replays on the
  // same party in the same order. A member target that carries no position is
  // looked up by id in the last party the server reported.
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
    (Array.isArray(body?.scenario) ? body.scenario.map((step) => step.cmd) : []);
  const onResponse = (promise, handle) => {
    if (promise && typeof promise.then === 'function') {
      promise.then((res) => { try { handle(unwrap(res)); } catch (_) {} }, () => {});
    }
    return promise;
  };
  // Same reading as runBattle's stageNo/stageMax.
  const stageOf = (body) => {
    const stage = body?.stage;
    if (stage == null || typeof stage !== 'object') return null;
    const current = Number(stage.number ?? stage.no ?? stage.current ?? stage.stage);
    const max = Number(stage.max ?? stage.max_number ?? stage.total ?? stage.last);
    return Number.isFinite(current) && Number.isFinite(max) ? { current, max } : null;
  };
  const noteBody = (body) => {
    const members = body?.status?.party_members;
    if (Array.isArray(members)) {
      rec.roster = members.map((m) => (m ? { id: m.id, isJob: Boolean(m.is_job) } : null));
    }
    const stage = stageOf(body);
    if (stage) rec.stage = stage;
  };
  const noteStart = (body) => {
    noteBody(body);
    const members = body?.status?.party_members;
    if (rec.header || !Array.isArray(members)) return;
    rec.header = {
      enemies: (body.enemy || []).map((e) => e?.name).filter(Boolean),
      team: members.map((m, pos) => (m
        ? `P${pos + 1} ${shortName(m.name)}${m.is_job ? ' (job)' : ''}` : null)).filter(Boolean)
    };
  };
  const posOf = (who) => {
    const pos = Number(who?.pos);
    if (who?.pos != null && Number.isInteger(pos) && pos >= 0) return pos;
    const index = rec.roster.findIndex((m) => m && Number(m.id) === Number(who?.id)
      && m.isJob === Boolean(who?.isJob));
    return index >= 0 ? index : null;
  };
  const closeTurn = () => {
    rec.lines.push('');
    rec.turn += 1;
    rec.turnOpen = false;
  };
  const addLine = (text, body, { action = true, endsTurn = false } = {}) => {
    if (!rec.turnOpen) {
      rec.lines.push(`# === T${rec.turn} ===`);
      rec.turnOpen = true;
    }
    rec.lines.push(text);
    if (action) rec.actions += 1;
    if (endsTurn) closeTurn();
    if (scenarioOf(body).includes('win')) {
      // `win` closes every stage, not only the last one (see settleWin).
      if (rec.stage && rec.stage.current < rec.stage.max) {
        rec.lines.push(`# --- stage ${rec.stage.current}/${rec.stage.max} clear ---`);
        if (rec.turnOpen) closeTurn();
        rec.stage = null;
      } else {
        stopRecording('win');
        return;
      }
    }
    overlay.refresh();
  };

  let recorderInstalled = false;
  const installRecorder = () => {
    if (recorderInstalled) return true;
    const proto = hasGame() ? kh.Api?.InABattles?.prototype : null;
    if (!proto) return false;
    recorderInstalled = true;
    // Own flag: the priority script's macro recorder marks the prototype with
    // __khRecorder, and the two must not take each other for installed.
    if (proto.__khScriptRecorder) return true;
    proto.__khScriptRecorder = true;
    const wrap = (name, after) => {
      const original = proto[name];
      if (typeof original !== 'function') return;
      proto[name] = function (...args) {
        const promise = original.apply(this, args);
        if (recording()) onResponse(promise, (body) => { if (rec.armed) after(args, body); });
        return promise;
      };
    };
    wrap('getStart', (_args, body) => noteStart(body));
    // (questType, caster {isJob,id,pos}, slot, enemyTarget, memberTarget|null, ...)
    wrap('postAbilityJson', ([, caster, slot, , member], body) => {
      noteBody(body);
      const pos = posOf(caster);
      if (pos == null) {
        addLine(`# ${caster?.isJob ? 'job' : 'chara'} ${caster?.id} S${Number(slot) + 1}: `
          + 'không rõ vị trí', body, { action: false });
        return;
      }
      let text = `P${pos + 1} S${Number(slot) + 1}`;
      if (member) {
        const target = posOf(member);
        text += target == null ? `  # mục tiêu id ${member.id} không rõ vị trí` : ` > P${target + 1}`;
      }
      addLine(text, body);
    });
    // (questType, summonPos, ...)
    wrap('postAttackSummonJson', ([, pos], body) => {
      noteBody(body);
      addLine(`U${Number(pos) + 1}`, body);
    });
    // (questType, itemName e.g. 'cure-medic', arg). The script format has no
    // item line, so it goes in as a comment to redo by hand.
    wrap('postUseItem', ([, item], body) => {
      noteBody(body);
      addLine(`# item ${item}: script không tự dùng item`, body, { action: false });
    });
    // (questType, burstEnabled, target). Plain `attack` when the burst matches
    // CONFIG.forceBurst, as a script written by hand would have it.
    wrap('postAttack', ([, burst], body) => {
      noteBody(body);
      const on = Boolean(burst);
      addLine(on === CONFIG.forceBurst ? 'attack' : `attack ${on ? 'burst' : 'noburst'}`,
        body, { endsTurn: true });
    });
    return true;
  };

  const startRecording = () => {
    if (!installRecorder()) {
      logLine('REC: game chưa load xong');
      return;
    }
    Object.assign(rec, {
      armed: true, battleId: null, header: null, stage: null, roster: [], lines: [],
      actions: 0, turn: 1, turnOpen: false, prevMode: control.mode, flash: null
    });
    setMode('off', { persist: false });
    // Already in the battle: pull the header and party now instead of waiting
    // for the client's next /start.
    const scene = activeScene();
    if (scene && recording()) {
      try {
        Promise.resolve(new kh.Api.InABattles().getStart(scene.getQuestType())).catch(() => {});
      } catch (_) {}
    }
    logLine('● REC: đánh tay, thắng thì tự lưu');
    overlay.refresh();
  };

  function stopRecording(reason) {
    if (!rec.armed) return;
    rec.armed = false;
    if (rec.actions) {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
        + ` ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const name = `${(rec.header?.enemies || []).join(' + ') || 'battle'} ${stamp}`;
      const lines = rec.lines.slice();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      const text = [
        `# ${name} (${reason === 'win' ? 'thắng' : 'dừng tay'})`,
        ...(rec.header?.team?.length ? [`# party: ${rec.header.team.join(', ')}`] : []),
        '', ...lines, 'end auto', ''
      ].join('\n');
      const all = loadRecordings();
      const id = String(now.getTime());
      all[id] = { name, recordedAt: now.getTime(), endedBy: reason, text };
      const ok = saveRecordings(all);
      download(text, `kamihime-rec-${name.replace(/[^\w-]+/g, '_')}.txt`);
      rec.flash = ok ? 'SAVED' : 'FAILED';
      overlay.recordings(id);
      logLine(`REC ${ok ? 'lưu' : 'KHÔNG lưu được'}: ${name} (${rec.actions} lệnh)`);
    } else {
      rec.flash = 'EMPTY';
      logLine(`REC dừng, không có gì để lưu${rec.header ? '' : ' (chưa thấy trận nào)'}`);
    }
    // The battle was fought by hand; the bot has no business re-entering it.
    // A win settles it, and a stop keeps the restored mode off the scene on
    // screen until it reloads (Resume / Từ đầu or a mode switch re-arms it).
    if (reason === 'win' && rec.battleId != null) settled.add(rec.battleId);
    if (control.mode === 'off' && rec.prevMode && rec.prevMode !== 'off') {
      setMode(rec.prevMode, { persist: false });
      if (activeScene()) self.lastSceneToken = sceneToken();
    }
    overlay.refresh();
    setTimeout(() => { rec.flash = null; overlay.refresh(); }, 2500);
  }

  function toggleRecording() {
    if (rec.armed) stopRecording('stopped'); else startRecording();
  }

  // Console handles: khAbility.exit() walks the current battle out by hand,
  // khAbility.buttons() lists what this script can see to press, khAbility.party()
  // prints every character and ability slot of the current battle,
  // khAbility.record.start() / .stop() / .list() drive the recorder.
  window.khAbility = {
    party: showParty,
    exit: exitBattle, press: pressAdvance, tap: clickCanvas,
    buttons: screenButtons, advance: () => advanceButtons().map((n) => n._name),
    record: {
      start: startRecording, stop: () => stopRecording('stopped'), state: rec,
      list: loadRecordings
    },
    config: CONFIG, state: self
  };

  while (true) {
    installRecorder();
    if (hasGame()) watchBattleRoute();
    const scene = activeScene();
    overlay.ensure();
    overlay.dot();
    if (control.mode !== 'off' && engageable(scene)) {
      const token = scene.__instanceId;
      const battleId = scene.getBattleId();
      if (self.lastSceneToken !== token && !settled.has(battleId)) {
        self.lastSceneToken = token;
        self.lastBattleId = battleId;
        // Drop the PREVIOUS battle's result before claiming this one, as the
        // priority script does. The hoster and the quest loop read lastBattleId
        // and result as a pair, and would otherwise see the last battle's win on
        // a fight that has just started.
        self.result = null;
        self.status = CONFIG.execute ? 'running' : 'dry-run';
        try {
          await applyDifficultyScript(scene, battleId);
          // setMode clears the token to re-enter under the new mode; this run
          // already is that entry.
          self.lastSceneToken = token;
          if (control.mode === 'off') continue;
          const result = await runBattle(scene);
          self.result = result;
          // Aborted runs stay eligible, so the rebuilt scene re-enters them. That
          // is what makes a manual reload re-arm the bot.
          if (result.won || result.defeated || result.ended) {
            settled.add(battleId);
            self.status = 'complete';
          } else if (result.aborted || result.stopped) {
            // Stop stays put until the panel's Resume / Từ đầu re-arms it.
            self.status = result.stopped ? 'stopped' : 'aborted';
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

// =============================================================== raid hoster ==

(() => {
  'use strict';

  // The standalone hoster got the page first.
  if (window.__khHosterInstalled) {
    window.khPanel?.notice('host', 'Raid Hoster is already running from its standalone'
      + ' script. Disable that one in Tampermonkey to use this tab.');
    return;
  }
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

  // Drawn into the Host tab of the shared panel (shell at the top of this
  // file). The class names and `els` keys are the standalone hoster's, so
  // nothing outside this section changed; the tab's dot is the old header dot.
  function buildUI() {
    const { pane, dot } = window.khPanel.tab('host', 'Host');
    pane.innerHTML = `
      <div class="kh-sec">
        <div class="pts">AP <b class="ap">--</b> BP <b class="bp">--</b>
          Rank <b class="rank">--</b><span class="battle">not in battle</span></div>
        <div class="phase">idle</div>
        <div class="rows"></div>
        <label class="opt"><input type="checkbox" class="enter" checked>
          Walk the real screens (game picks party &amp; summon)</label>
        <label class="opt"><input type="checkbox" class="diff-on">
          Script by difficulty (the rest -&gt; Auto)</label>
        <div class="diff-rows"></div>
        <div class="btns"><button class="go">Start Hosting</button>
          <button class="leave">Leave battle -&gt; raid list</button>
          <span style="flex:1"></span><button class="copy">Copy log</button></div>
        <div class="warn" style="display:none"></div>
        <div class="log"></div>
      </div>`;

    Object.assign(els, {
      root: pane,
      dot,
      ap: pane.querySelector('.ap'),
      bp: pane.querySelector('.bp'),
      rank: pane.querySelector('.rank'),
      battle: pane.querySelector('.battle'),
      phase: pane.querySelector('.phase'),
      rows: pane.querySelector('.rows'),
      enter: pane.querySelector('.enter'),
      go: pane.querySelector('.go'),
      leave: pane.querySelector('.leave'),
      copy: pane.querySelector('.copy'),
      warn: pane.querySelector('.warn'),
      log: pane.querySelector('.log')
    });

    els.go.onclick = () => (state.running ? stop() : start());
    // Manual walk-out, for a battle that finished while nothing was hosting.
    els.leave.onclick = () => leaveBattleToHostList(currentBattleId());
    els.copy.onclick = copyLog;
    els.enter.checked = CONFIG.useScreens;
    els.enter.onchange = () => { CONFIG.useScreens = els.enter.checked; checkWarning(); };
    buildDifficultyScripts(pane);
  }

  // Script by difficulty: one dropdown per raid difficulty picking a saved
  // recording of the Ability tab (or Auto). The ability section reads this per
  // battle and switches mode itself, so a battle entered by hand follows it too.
  // Shared with the ability section by key name only (DIFFICULTY_SCRIPTS_KEY
  // there); the recordings are its `khAbility.recordings`.
  const DIFFICULTY_SCRIPTS_KEY = 'khPanel.difficultyScripts';
  // The raid list's `difficulty` values, easiest first (rank 15 / 30 / 50 /
  // 80-90 / 120 / 160). Daily quests use some of the same names, so a mapping
  // applies to them as well.
  const DIFFICULTIES = ['standard', 'expert', 'ultimate', 'ragnarok', 'malicious', 'cataclysm'];
  const readJson = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (_) { return fallback; }
  };

  function buildDifficultyScripts(pane) {
    const toggle = pane.querySelector('.diff-on');
    const rows = pane.querySelector('.diff-rows');
    const setup = () => {
      const raw = readJson(DIFFICULTY_SCRIPTS_KEY, {});
      return { enabled: raw.enabled === true, map: raw.map || {} };
    };
    const save = (next) => {
      try { localStorage.setItem(DIFFICULTY_SCRIPTS_KEY, JSON.stringify(next)); } catch (_) { /* private mode */ }
    };

    const selects = {};
    // Recordings are added and removed in the Ability tab, so the options are
    // rebuilt whenever a dropdown is about to open. A mapped recording that has
    // since been deleted stays listed as missing until it is changed.
    const fill = () => {
      const recordings = Object.entries(readJson('khAbility.recordings', {}))
        .sort(([, a], [, b]) => (b.recordedAt || 0) - (a.recordedAt || 0));
      const { map } = setup();
      for (const difficulty of DIFFICULTIES) {
        const select = selects[difficulty];
        if (document.activeElement === select) continue;
        const options = [['', 'Auto'], ...recordings.map(([id, entry]) => [id, entry.name || id])];
        const want = map[difficulty] || '';
        if (want && !recordings.some(([id]) => id === want)) options.push([want, '(missing script)']);
        select.replaceChildren(...options.map(([value, text]) => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          return option;
        }));
        select.value = want;
      }
    };

    rows.style.cssText = 'display:flex;flex-direction:column;gap:2px;padding-left:18px;';
    for (const difficulty of DIFFICULTIES) {
      const row = document.createElement('div');
      row.className = 'row';
      const name = document.createElement('span');
      name.className = 'nm';
      name.style.width = '72px';
      name.textContent = difficulty;
      const select = document.createElement('select');
      select.style.cssText = 'flex:1;min-width:0;';
      select.onmousedown = fill;
      select.onfocus = fill;
      select.onchange = () => {
        const next = setup();
        if (select.value) next.map[difficulty] = select.value;
        else delete next.map[difficulty];
        save(next);
        log(`${difficulty}: ${select.value ? select.selectedOptions[0]?.textContent : 'Auto'}`);
      };
      selects[difficulty] = select;
      row.append(name, select);
      rows.append(row);
    }

    toggle.checked = setup().enabled;
    rows.style.display = toggle.checked ? 'flex' : 'none';
    toggle.onchange = () => {
      save({ ...setup(), enabled: toggle.checked });
      rows.style.display = toggle.checked ? 'flex' : 'none';
      if (toggle.checked) fill();
    };
    fill();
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
    // Both walk the screens; the quest loop already refuses to start under us.
    if (window.khQuestLoop?.state?.running) {
      log('the quest loop is running - stop it first', 'err');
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

// ================================================================ quest loop ==

(() => {
  'use strict';

  // The standalone quest loop got the page first.
  if (window.__khQuestLoopInstalled) {
    window.khPanel?.notice('loop', 'Quest Loop is already running from its standalone'
      + ' script. Disable that one in Tampermonkey to use this tab.');
    return;
  }
  window.__khQuestLoopInstalled = true;

  // ---------------------------------------------------------------- config --

  const CONFIG = {
    // One screen action per tick, like elem.py's main loop: look at what is up,
    // press the one thing that moves it along, wait, look again.
    tickMs: 700,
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
    maxRefills: 5,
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
    // Nothing pressable for this long, off battle: go back to the quest's setup
    // screen with the params recorded from the last real navigation there.
    stallMs: 30000,
    // Resume after a page reload if the loop was running when the page went.
    resumeAfterReload: true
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
  const currentBattleId = () => {
    const s = runningScene();
    const id = s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
    return id != null && onResultScreen() ? null : id;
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
  const lastStart = { seq: 0, seen: 0, questId: null, body: null };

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
        Promise.resolve(out).then((res) => {
          lastStart.questId = questId;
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
        if (route === 'quest/q_002' && params?.q_002?.quest_id != null) {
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
  const pressRetry = () => {
    const w = findVisibleWidget('btn_retry');
    if (!w || !enabled(w)) return null;
    return pressWidget(w) ? 'btn_retry' : null;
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
    log(`run ${state.runs}: quest ${lastStart.questId} -> battle ${lastStart.body?.next_info?.id ?? '?'}`, 'ok');
    renderStats();
  }

  // Count a battle's outcome once, if the ability script has one for it.
  function recordOutcome(battleId) {
    const outcome = battleOutcome(battleId);
    if (!outcome || counted.has(String(battleId))) return outcome;
    counted.add(String(battleId));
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
    try { watchQuestStarts(); } catch (_) { /* not ready on this screen */ }
    try { watchRouter(); } catch (_) { /* not ready on this screen */ }
    noteStart();

    const battleId = currentBattleId();
    if (battleId != null) return battleStep(battleId);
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
      setPhase(`waiting for battle ${lastBattleId}'s outcome`, true);
      return null;
    }
    const why = shouldStop();
    if (why) { halt(why); return null; }

    const confirmed = pressStartConfirm();
    if (confirmed) return confirmed;

    if (onSetupScreen()) {
      if (!setupParams) setupParams = setupParamsFromScene();
      setPhase('setup: supporter / party', true);
      return setupStep();
    }

    const retry = pressRetry();
    if (retry) { setPhase('result: retry', true); return retry; }

    return pressAdvance(Date.now() - lastBattleEndAt < CONFIG.rewardWindowMs);
  }

  // Nothing pressable for stallMs, off battle. Take the quest's setup screen
  // directly if its params were recorded; otherwise say what is on screen once.
  function onStall() {
    if (setupParams) {
      log(`  nothing to press for ${Math.round(CONFIG.stallMs / 1000)}s - back to the quest's setup screen`);
      try { navigateToSetup(setupParams); } catch (err) {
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
      await sleep(CONFIG.tickMs);
    }
  }

  function halt(reason) {
    if (state.abort) return;
    state.stopReason = reason;
    state.abort = true;
    store.del(RUN_KEY);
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
    if (!setupParams) setupParams = onSetupScreen() ? setupParamsFromScene() : null;
    const target = CONFIG.maxRuns > 0 ? `${CONFIG.maxRuns} run(s)` : 'until Stop';
    log(`loop started (${target})${abilityInstalled() ? '' : ' - no ability script, battles are yours to fight'}`);
    try {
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

  // Drawn into the Quest loop tab of the shared panel (shell at the top of
  // this file). The class names and `els` keys are the standalone script's, so
  // nothing outside this section changed; the tab's dot is the old header dot.
  function buildUI() {
    const { pane, dot } = window.khPanel.tab('loop', 'Quest loop');
    pane.innerHTML = `
      <div class="kh-sec">
        <div class="pts">AP <b class="ap">--</b> Runs <b class="runs">0</b></div>
        <label class="cfg">Runs to do
          <input class="max" type="number" min="0" step="1" value="0">
          <small>0 = until Stop</small></label>
        <div class="phase">idle</div>
        <div class="btns"><button class="go">Start loop</button>
          <span style="flex:1"></span><button class="copy">Copy log</button></div>
        <div class="log"></div>
      </div>`;

    Object.assign(els, {
      root: pane,
      dot,
      ap: pane.querySelector('.ap'),
      runs: pane.querySelector('.runs'),
      max: pane.querySelector('.max'),
      phase: pane.querySelector('.phase'),
      go: pane.querySelector('.go'),
      copy: pane.querySelector('.copy'),
      log: pane.querySelector('.log')
    });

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
