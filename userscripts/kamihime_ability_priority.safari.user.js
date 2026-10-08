// ==UserScript==
// @name         Kamihime Ability Priority (Safari/iOS)
// @namespace    local.kamihime.tools
// @version      1.0.0
// @description  Use ready abilities by color priority, then attack each turn. On-screen HUD for the iOS Userscripts app.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// ==/UserScript==

(async () => {
  'use strict';

  if (window.__kamihimeAbilityPriorityInstalled) return;
  window.__kamihimeAbilityPriorityInstalled = true;

  const CONFIG = {
    // The HUD toggles this at runtime; this is only the mode the panel starts on.
    execute: true,
    maxCycles: 100,
    maxAbilitiesPerCycle: 99,
    pollMs: 1000,
    abilityDelayMs: 1000,
    afterAttackDelayMs: 2000,
    forceBurst: true,
    // Screen Wake Lock keeps iOS from sleeping, which would freeze the timers.
    keepAwake: true
  };

  // Auto mode priority: blue -> green -> yellow -> red -> cooldown reduction.
  const AUTO_PRIORITY_FALLBACK = {
    blue: 5,
    green: 4,
    yellow: 3,
    red: 2,
    cooldown_reduction: 1,
    black: 0
  };
  const COLOR_NAMES = {
    1400: 'green',
    1500: 'blue',
    1300: 'yellow',
    1200: 'red',
    1100: 'black',
    540: 'cooldown_reduction',
    530: 'cooldown_reduction',
    520: 'cooldown_reduction',
    510: 'cooldown_reduction'
  };
  const POSITION_PRIORITY = [0, 1, 2, 3, 4, 5, 6];
  const MAX_LOG_LINES = 80;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const state = {
    status: 'idle',
    running: false,
    stopRequested: false,
    config: CONFIG,
    lastBattleId: null,
    battles: 0,
    result: null,
    logs: []
  };
  window.__kamihimeAbilityPriority = state;

  // ---------------------------------------------------------------- HUD ----

  const ui = {};

  const renderControls = () => {
    if (!ui.runBtn) return;
    ui.runBtn.textContent = state.running ? 'STOP' : 'RUN';
    ui.runBtn.style.background = state.running ? '#7a2230' : '#1f5c34';
    ui.modeBtn.textContent = CONFIG.execute ? 'EXEC' : 'DRY';
    ui.modeBtn.style.background = CONFIG.execute ? '#7a5a10' : '#2f3140';
  };

  const renderStatus = () => {
    if (!ui.status) return;
    ui.status.textContent = state.status;
    ui.counters.textContent = `battles:${state.battles}  id:${state.lastBattleId ?? '-'}`;
  };

  const renderLog = () => {
    if (!ui.logBox) return;
    ui.logBox.textContent = state.logs.join('\n');
    ui.logBox.scrollTop = ui.logBox.scrollHeight;
  };

  const setStatus = (text) => {
    state.status = text;
    renderStatus();
  };

  const log = (message) => {
    const time = new Date().toTimeString().slice(0, 8);
    state.logs.push(`${time} ${message}`);
    if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
    console.info('[Kamihime]', message);
    renderLog();
  };

  const buildHud = () => {
    const root = document.createElement('div');
    root.id = 'kh-ability-hud';
    root.style.cssText = [
      'position:fixed',
      'top:calc(env(safe-area-inset-top, 0px) + 6px)',
      'right:6px',
      'z-index:2147483647',
      'width:190px',
      'font:11px/1.35 -apple-system,BlinkMacSystemFont,sans-serif',
      'color:#e8e8e8',
      'background:rgba(16,16,22,0.92)',
      'border:1px solid #444',
      'border-radius:8px',
      'padding:6px',
      'box-shadow:0 2px 10px rgba(0,0,0,0.5)',
      'touch-action:manipulation',
      '-webkit-user-select:none',
      'user-select:none'
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:4px;';
    const title = document.createElement('span');
    title.textContent = 'KH Ability';
    title.style.cssText = 'font-weight:700;';
    const collapse = document.createElement('button');
    collapse.textContent = '−';
    header.appendChild(title);
    header.appendChild(collapse);

    const status = document.createElement('div');
    status.style.cssText = 'margin:4px 0;color:#9fd0ff;word-break:break-word;';

    const counters = document.createElement('div');
    counters.style.cssText = 'margin-bottom:4px;color:#9a9a9a;';

    const buttons = document.createElement('div');
    buttons.style.cssText = 'display:flex;gap:4px;margin-bottom:4px;';
    const runBtn = document.createElement('button');
    const modeBtn = document.createElement('button');
    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'RE-ARM';
    buttons.appendChild(runBtn);
    buttons.appendChild(modeBtn);
    buttons.appendChild(resetBtn);

    const logBox = document.createElement('pre');
    logBox.style.cssText = [
      'margin:0',
      'max-height:150px',
      'overflow:auto',
      'white-space:pre-wrap',
      'word-break:break-word',
      'font:10px/1.3 ui-monospace,Menlo,monospace',
      'color:#c8c8c8',
      'background:rgba(0,0,0,0.35)',
      'border-radius:4px',
      'padding:4px',
      '-webkit-overflow-scrolling:touch'
    ].join(';');

    const body = document.createElement('div');
    body.appendChild(status);
    body.appendChild(counters);
    body.appendChild(buttons);
    body.appendChild(logBox);

    root.appendChild(header);
    root.appendChild(body);

    for (const button of [collapse, runBtn, modeBtn, resetBtn]) {
      button.style.cssText = [
        'flex:1',
        'padding:5px 4px',
        'font:600 10px/1 -apple-system,sans-serif',
        'color:#fff',
        'background:#2f3140',
        'border:1px solid #55596b',
        'border-radius:5px',
        'touch-action:manipulation',
        '-webkit-appearance:none'
      ].join(';');
      // Keep the cocos canvas from swallowing the tap.
      button.addEventListener('touchstart', (event) => event.stopPropagation(), { passive: true });
    }
    collapse.style.flex = '0 0 auto';
    collapse.style.padding = '2px 8px';

    collapse.addEventListener('click', () => {
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      collapse.textContent = hidden ? '−' : '+';
    });
    runBtn.addEventListener('click', () => (state.running ? stopLoop() : startLoop()));
    modeBtn.addEventListener('click', () => {
      CONFIG.execute = !CONFIG.execute;
      log(`mode = ${CONFIG.execute ? 'EXECUTE' : 'DRY RUN'}`);
      renderControls();
    });
    resetBtn.addEventListener('click', () => {
      state.lastBattleId = null;
      log('re-armed: the current battle will run again');
    });

    document.body.appendChild(root);
    Object.assign(ui, { root, status, counters, runBtn, modeBtn, logBox });
    renderControls();
    renderStatus();
  };

  // ---------------------------------------------------------- wake lock ----

  let wakeLock = null;
  const acquireWakeLock = async () => {
    if (!CONFIG.keepAwake || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch (error) {
      log(`wake lock unavailable: ${String(error)}`);
    }
  };
  const releaseWakeLock = () => {
    try {
      wakeLock?.release?.();
    } catch (_) {
      // ignore
    }
    wakeLock = null;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (state.running && !wakeLock) acquireWakeLock();
    } else if (state.running) {
      log('tab hidden: iOS will throttle the timers');
    }
  });

  // --------------------------------------------------------------- game ----

  const hasGame = () => typeof cc !== 'undefined' && typeof kh !== 'undefined';
  const activeScene = () => {
    if (!hasGame()) return null;
    const scene = cc.director.getRunningScene();
    return scene && typeof scene.getBattleId === 'function' ? scene : null;
  };
  const unwrap = (response) => response?.body || response;

  const runBattle = async (scene) => {
    const battleId = scene.getBattleId();
    const questType = scene.getQuestType();
    const api = new kh.Api.InABattles();
    const world = typeof kh.createInstance === 'function'
      ? kh.createInstance('battleWorld')
      : null;
    const getState = async () => unwrap(await api.getStart(questType));
    const abilityObjectAt = (position, slot) => {
      try {
        return world?.characterAbilityList?.[position]?.[slot]
          || null;
      } catch (_) {
        return null;
      }
    };
    const abilityDataAt = (position, slot) =>
      abilityObjectAt(position, slot)?.getAbilityData?.() || null;
    const isDefeated = (battleState) => {
      const members = battleState?.status?.party_members || [];
      return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
    };
    const hasFailure = (commands) => commands.some((command) =>
      ['lose', 'defeat', 'failed', 'game_over', 'party_wipe']
        .includes(String(command).toLowerCase())
    );
    const makeTeam = (battleState) => {
      const party = battleState?.status?.party_members || [];
      const turns = battleState?.status?.ability_turns || [];
      return party.map((member, position) => ({
        position,
        id: member.id,
        name: member.name,
        isJob: Boolean(member.is_job),
        hp: member.hp,
        maxHp: member.max_hp,
        burst: member.burst,
        abilityCooldowns: turns[position] || []
      }));
    };
    const readySummon = (battleState) => {
      const turns = battleState?.status?.summon_turns || [];
      for (let summonPos = turns.length - 1; summonPos >= 0; summonPos -= 1) {
        if (Number(turns[summonPos]) === 0) {
          return { summonPos, cooldown: 0 };
        }
      }
      return null;
    };
    const candidatesFor = (team) => {
      const candidates = [];
      const seen = new Set();
      for (const member of team) {
        member.abilities = member.abilityCooldowns.map((cooldown, slot) => {
          const abilityObject = abilityObjectAt(member.position, slot);
          const data = abilityDataAt(member.position, slot) || {};
          const rawColor = data.color ?? null;
          const color = typeof rawColor === 'number'
            ? COLOR_NAMES[rawColor] || String(rawColor)
            : String(rawColor || '').toLowerCase() || null;
          const rawAutoPriority = abilityObject?.getAutoModePriority?.();
          const autoPriority = Number.isFinite(Number(rawAutoPriority))
            ? Number(rawAutoPriority)
            : null;
          return {
            slot,
            name: data.name ?? data.ability_name ?? null,
            color,
            cooldown,
            autoPriority,
            priorityScore: autoPriority ?? AUTO_PRIORITY_FALLBACK[color] ?? 0
          };
        });
      }
      for (let rank = 0; rank < POSITION_PRIORITY.length; rank += 1) {
        const member = team[POSITION_PRIORITY[rank]];
        if (!member) continue;
        for (let slot = 0; slot < member.abilityCooldowns.length; slot += 1) {
          const key = `${member.position}:${slot}`;
          if (seen.has(key) || member.abilityCooldowns[slot] !== 0) continue;
          seen.add(key);
          const ability = member.abilities[slot] || {};
          candidates.push({
            position: member.position,
            id: member.id,
            name: member.name,
            isJob: member.isJob,
            abilitySlot: slot,
            abilityName: ability.name,
            color: ability.color,
            autoPriority: ability.autoPriority,
            priorityScore: ability.priorityScore,
            positionRank: rank,
            tie: Math.random()
          });
        }
      }
      candidates.sort((a, b) =>
        a.positionRank - b.positionRank ||
        b.priorityScore - a.priorityScore ||
        a.tie - b.tie
      );
      return candidates;
    };

    const initial = await getState();
    const initialTeam = makeTeam(initial);
    const result = {
      battleId,
      questType,
      characterIds: initialTeam.filter((member) => !member.isJob).map((member) => member.id),
      autoPriority: ['blue', 'green', 'yellow', 'red', 'cooldown_reduction'],
      team: initialTeam,
      cycles: [],
      executed: [],
      summons: [],
      attacks: []
    };

    if (!CONFIG.execute) {
      result.mode = 'dry-run';
      result.availableAbilities = candidatesFor(initialTeam);
      log(`dry run: ${result.availableAbilities.length} ready abilities`);
      for (const candidate of result.availableAbilities) {
        log(`  p${candidate.position} s${candidate.abilitySlot} ${candidate.color ?? '?'} ${candidate.abilityName ?? ''}`);
      }
      console.info('[Kamihime] dry run', result);
      return result;
    }

    result.mode = 'execute';
    let pendingState = initial;
    for (let cycle = 0; cycle < CONFIG.maxCycles; cycle += 1) {
      if (state.stopRequested) {
        result.stopped = true;
        break;
      }
      const battleState = pendingState || await getState();
      pendingState = null;
      if (isDefeated(battleState)) {
        result.failed = true;
        result.failureReason = 'all party members are defeated';
        break;
      }
      const team = makeTeam(battleState);
      const candidates = candidatesFor(team);
      const cycleResult = {
        cycle: cycle + 1,
        turnBefore: battleState?.turn || null,
        availableAbilities: candidates,
        summon: null,
        executed: [],
        attack: null
      };
      result.cycles.push(cycleResult);
      setStatus(`cycle ${cycle + 1}, turn ${battleState?.turn?.number ?? '?'}`);
      log(`cycle ${cycle + 1}: ${candidates.length} ready`);

      // Use the first summon that is ready before any character abilities.
      const summon = readySummon(battleState);
      if (summon) {
        try {
          // The API client derives /v1/a_battles/{activeBattleId}/summon_attack
          // from the current scene; no battle ID is hardcoded here.
          const response = await api.postAttackSummonJson(questType, summon.summonPos);
          const body = unwrap(response);
          const commands = Array.isArray(body?.scenario)
            ? body.scenario.map((step) => step.cmd)
            : [];
          cycleResult.summon = {
            summonPos: summon.summonPos,
            status: response?.status ?? null,
            ok: response?.ok ?? null,
            scenarioCommands: commands
          };
          result.summons.push(cycleResult.summon);
          log(`  summon ${summon.summonPos}`);
          if (commands.includes('win')) {
            result.won = true;
            break;
          }
          if (hasFailure(commands)) {
            result.failed = true;
            result.failureReason = 'summon scenario reported defeat';
            break;
          }
        } catch (error) {
          result.failed = true;
          result.failureReason = `summon attack: ${String(error)}`;
          break;
        }
        await sleep(CONFIG.abilityDelayMs);
      }
      if (result.won || result.failed) break;

      for (const candidate of candidates.slice(0, CONFIG.maxAbilitiesPerCycle)) {
        if (state.stopRequested) {
          result.stopped = true;
          break;
        }
        const request = {
          quest_type: questType,
          chara_is_job: candidate.isJob,
          chara_id: candidate.id,
          chara_pos: candidate.position,
          ability_pos: candidate.abilitySlot,
          target: -1
        };
        try {
          const response = await api.postAbilityJson(
            questType,
            { isJob: candidate.isJob, id: candidate.id, pos: candidate.position },
            candidate.abilitySlot,
            -1,
            null
          );
          const body = unwrap(response);
          const commands = Array.isArray(body?.scenario)
            ? body.scenario.map((step) => step.cmd)
            : [];
          const entry = {
            request,
            status: response?.status ?? null,
            ok: response?.ok ?? null,
            color: candidate.color,
            abilityName: candidate.abilityName,
            scenarioCommands: commands
          };
          cycleResult.executed.push(entry);
          result.executed.push(entry);
          log(`  ability p${candidate.position} s${candidate.abilitySlot} ${candidate.color ?? '?'}`);
          if (commands.includes('win')) {
            result.won = true;
            break;
          }
          if (hasFailure(commands)) {
            result.failed = true;
            result.failureReason = 'ability scenario reported defeat';
            break;
          }
        } catch (error) {
          result.failed = true;
          result.failureReason = String(error);
          break;
        }
        await sleep(CONFIG.abilityDelayMs);
      }
      if (result.won || result.failed || result.stopped) break;

      try {
        const target = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        const burstEnabled = CONFIG.forceBurst || (
          typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
            ? world.battleUI.isFlgUseSpecialAttack()
            : false
        );
        const response = await api.postAttack(questType, burstEnabled, target);
        const body = unwrap(response);
        const commands = Array.isArray(body?.scenario)
          ? body.scenario.map((step) => step.cmd)
          : [];
        cycleResult.attack = {
          status: response?.status ?? null,
          ok: response?.ok ?? null,
          target,
          burstEnabled,
          turn: body?.turn ?? null,
          scenarioCommands: commands
        };
        result.attacks.push(cycleResult.attack);
        log(`  attack burst=${burstEnabled}`);
        if (commands.includes('win')) {
          result.won = true;
          break;
        }
        if (hasFailure(commands)) {
          result.failed = true;
          result.failureReason = 'attack scenario reported defeat';
          break;
        }
      } catch (error) {
        result.failed = true;
        result.failureReason = String(error);
        break;
      }

      await sleep(CONFIG.afterAttackDelayMs);
      const afterAttack = await getState();
      const beforeTurn = Number(battleState?.turn?.number);
      const afterTurn = Number(afterAttack?.turn?.number);
      cycleResult.turnAfter = afterAttack?.turn || null;
      if (Number.isFinite(beforeTurn) && Number.isFinite(afterTurn) && afterTurn <= beforeTurn) {
        result.turnGuard = { before: beforeTurn, after: afterTurn };
        log(`turn guard: ${beforeTurn} -> ${afterTurn}, stopping`);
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
      }
    } catch (error) {
      result.finalError = String(error);
    }

    console.info('[Kamihime] result', result);
    return result;
  };

  // --------------------------------------------------------------- loop ----

  const mainLoop = async () => {
    while (state.running) {
      try {
        const scene = activeScene();
        if (!scene) {
          setStatus(hasGame() ? 'waiting for a battle' : 'game not loaded yet');
        } else {
          const battleId = scene.getBattleId();
          if (state.lastBattleId !== battleId) {
            state.lastBattleId = battleId;
            state.battles += 1;
            log(`battle ${battleId} (${CONFIG.execute ? 'EXECUTE' : 'DRY'})`);
            setStatus(CONFIG.execute ? 'running' : 'dry run');
            try {
              state.result = await runBattle(scene);
              const outcome = state.result.won ? 'WON'
                : state.result.failed ? `FAILED: ${state.result.failureReason}`
                  : state.result.stopped ? 'stopped'
                    : 'done';
              log(`battle ${battleId}: ${outcome}`);
              setStatus(outcome);
            } catch (error) {
              state.error = String(error);
              log(`error: ${state.error}`);
              setStatus('error');
              console.error('[Kamihime]', error);
            }
          } else {
            setStatus('idle, waiting for the next battle');
          }
        }
      } catch (error) {
        log(`loop error: ${String(error)}`);
      }
      renderStatus();
      await sleep(CONFIG.pollMs);
    }
    setStatus('stopped');
  };

  const startLoop = () => {
    if (state.running) return;
    state.running = true;
    state.stopRequested = false;
    renderControls();
    log(`started in ${CONFIG.execute ? 'EXECUTE' : 'DRY RUN'} mode`);
    acquireWakeLock();
    mainLoop();
  };

  const stopLoop = () => {
    state.running = false;
    state.stopRequested = true;
    releaseWakeLock();
    renderControls();
    log('stop requested');
  };

  state.start = startLoop;
  state.stop = stopLoop;

  while (!document.body) await sleep(200);
  buildHud();
  log('HUD ready. Run DRY first, then switch to EXEC.');
  if (!navigator.wakeLock) log('no Screen Wake Lock: set Auto-Lock to Never');
})();
