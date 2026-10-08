// ==UserScript==
// @name         Kamihime Ability Script
// @namespace    local.kamihime.tools
// @version      1.11.3
// @description  Auto (color priority), Script (line by line from a panel), or Off. REC turns a hand-played battle into a script.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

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

  if (window.__kamihimeAbilityPriorityInstalled) return;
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
    let root = null;
    let ui = null;
    const lines = [];
    const status = { text: '', error: false };

    const build = () => {
      root = el('div', 'position:fixed;top:8px;right:8px;z-index:2147483647;width:400px;'
        + 'max-height:92vh;display:flex;flex-direction:column;background:rgba(0,0,0,.88);'
        + 'color:#ddd;font:11px/1.35 Consolas,monospace;border:1px solid #555;border-radius:4px;');
      // Keys typed into the panel must not reach the game's keyboard handlers.
      ['keydown', 'keyup', 'keypress'].forEach((type) =>
        root.addEventListener(type, (event) => event.stopPropagation()));

      const head = el('div', 'display:flex;gap:4px;align-items:center;padding:3px 6px;'
        + 'background:#222;user-select:none;cursor:move;touch-action:none;');
      head.title = 'Kéo để di chuyển, double-click để về góc phải';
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
        if (event.target.closest('button')) return;
        resetPlace();
      });
      head.append(el('span', 'flex:1;', 'Kamihime'));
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
      const toggle = el('button', BUTTON, '–');
      head.append(toggle);

      const body = el('div', 'display:flex;flex-direction:column;min-height:0;');
      toggle.onclick = () => {
        const hidden = body.style.display === 'none';
        body.style.display = hidden ? 'flex' : 'none';
        toggle.textContent = hidden ? '–' : '+';
      };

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
      body.append(scriptBox, partyEl, logEl);
      root.append(head, body);
      document.body.appendChild(root);
      ui = { head, recButton, modeButtons, scriptBox, editor, lineInput, recPick, statusEl, partyEl, logEl };
      fillRecordings();
      const saved = (() => {
        try { return JSON.parse(store.get(PANEL_POS_KEY, 'null')); } catch (_) { return null; }
      })();
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) place(saved.left, saved.top);
    };

    // Panel position, kept across page loads. Clamped so the header always
    // stays on screen; the default is the top-right corner (CSS right:8px).
    const PANEL_POS_KEY = 'khAbility.panelPos';
    const place = (left, top) => {
      if (!root || !ui) return;
      const x = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - root.offsetWidth));
      const y = Math.min(Math.max(0, top), Math.max(0, window.innerHeight - ui.head.offsetHeight));
      root.style.left = `${x}px`;
      root.style.top = `${y}px`;
      root.style.right = 'auto';
    };
    const savePlace = () => {
      if (!root || root.style.right !== 'auto') return;
      store.set(PANEL_POS_KEY, JSON.stringify(
        { left: parseFloat(root.style.left), top: parseFloat(root.style.top) }));
    };
    const resetPlace = () => {
      if (!root) return;
      Object.assign(root.style, { left: 'auto', top: '8px', right: '8px' });
      try { localStorage.removeItem(PANEL_POS_KEY); } catch (_) {}
    };
    // A smaller window must not strand the panel off screen.
    window.addEventListener('resize', () => {
      if (root && root.style.right === 'auto') {
        place(parseFloat(root.style.left), parseFloat(root.style.top));
      }
    });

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
    };

    const ensure = () => {
      if (!CONFIG.overlay || !document.body) return false;
      if (!root || !document.body.contains(root)) { build(); refresh(); }
      return true;
    };

    // Put the cursor on a script line, so a pause lands on the thing to fix.
    const selectLine = (index) => {
      if (!ensure()) return;
      const all = ui.editor.value.split('\n');
      const start = all.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
      ui.editor.focus();
      ui.editor.setSelectionRange(start, start + (all[index] || '').length);
      ui.editor.scrollTop = Math.max(0, (index - 3) * 15);
    };

    return {
      ensure, refresh, selectLine, recordings: fillRecordings,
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
    const scene = activeScene();
    overlay.ensure();
    if (control.mode !== 'off' && engageable(scene)) {
      const token = scene.__instanceId;
      const battleId = scene.getBattleId();
      if (self.lastSceneToken !== token && !settled.has(battleId)) {
        self.lastSceneToken = token;
        self.lastBattleId = battleId;
        self.status = CONFIG.execute ? 'running' : 'dry-run';
        try {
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
