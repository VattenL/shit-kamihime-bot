// ==UserScript==
// @name         Kamihime Ability Bypass (Android)
// @namespace    local.kamihime.tools
// @version      1.7.0-android.4
// @description  Android/Firefox port: boot the PC client on a phone, feed it touch input, then play abilities by colour priority.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// ==/UserScript==

// What this file adds over kamihime_ability_priority.user.js
// ----------------------------------------------------------
// The battle logic is unchanged. Two things stand between it and a phone,
// all measured on a Firefox 156 / Android 17 emulator against Nutaku:
//
//   1. Nutaku ships a PC-only build and gates it SERVER side. front/start.js
//      does not build the game itself: it asks the game server for markup
//      (`nutakuApi.requestGameServer(start_url, ...)`) and injects whatever
//      comes back, which on a phone is "The current device used it not
//      supported" -- no `cc`, no `kh`, nothing to drive. The server picks by
//      the real User-Agent *header*, which a page-context userscript cannot
//      change, so Firefox's "Desktop site" toggle is still required and
//      CONFIG.spoofDesktop below cannot replace it.
//      What is NOT required: a fake screen. With Desktop site on, the client
//      boots at a stock 1080x2400 @420dpi phone with no `wm size` /
//      `wm density` override -- the 960x640 canvas simply scales down.
//   2. Once the client believes it is on a PC, `cc.sys.isMobile` is false and
//      cocos registers mouse handlers only. Firefox on Android delivers touch
//      and pointer events and never synthesises mouse ones, so every tap is
//      dropped by the game: measured mousedown=0 click=0 against touchstart=2.
//      Each touch is therefore re-dispatched as the mouse event the engine is
//      waiting for.
//
// On the Nutaku build the title screen is components-pc/top/app.html, which
// has cocos but neither kh.Api.InABattles nor battleWorld; lobby and battle
// both live at components-pc/game/app.html, the path the desktop script's
// narrower @match targets. Rather than bet on that staying true, this script
// matches the whole /front/ tree and decides per frame at runtime. Frames
// without a battle simply idle: activeScene() returns null there.

(async () => {
  'use strict';

  const CONFIG = {
    execute: true,
    maxCycles: 100,
    maxAbilitiesPerCycle: 99,
    pollMs: 1000,
    abilityDelayMs: 1000,
    afterAttackDelayMs: 2000,
    forceBurst: true,
    // Post-battle handling. Reloading rebuilds the scene, which is what makes
    // the client navigate back out of a finished battle.
    reloadOnWin: true,
    reloadOnDefeat: true,
    supportRequestOnDefeat: true,
    reloadDelayMs: 1500,
    // Android-only switches. spoofDesktop is off because it does not lift the
    // Nutaku gate (that one reads the request header, not this object); turn it
    // on only against a build whose device check is client side.
    spoofDesktop: false,
    bridgeTouchToMouse: true
  };

  // ---------------------------------------------------------------- compat --

  // A current Firefox-on-Windows string. The client only string-matches this,
  // so the exact version does not matter, but keeping it plausible does.
  const DESKTOP_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0';

  // Only the navigator strings are masked. Touch capability is deliberately
  // left alone: removing `ontouchstart` would break Firefox's own event
  // delivery, and the input gap is closed by the bridge below instead.
  const maskMobileDevice = () => {
    if (!CONFIG.spoofDesktop) return;
    const masked = {
      userAgent: DESKTOP_UA,
      appVersion: '5.0 (Windows)',
      platform: 'Win32',
      vendor: '',
      maxTouchPoints: 0
    };
    Object.keys(masked).forEach((key) => {
      try {
        Object.defineProperty(navigator, key, {
          configurable: true,
          get: () => masked[key]
        });
      } catch (_) {}
    });
    // Some sniffers treat a defined window.orientation as proof of a phone.
    try {
      Object.defineProperty(window, 'orientation', {
        configurable: true,
        get: () => undefined
      });
    } catch (_) {}
  };

  const installTouchBridge = () => {
    if (!CONFIG.bridgeTouchToMouse) return;
    // kh_touch_bridge.user.js does the same job standalone and claims the same
    // flag, so whichever loads first wins and a tap never turns into two
    // clicks.
    if (window.__khTouchBridgeInstalled) return;
    window.__khTouchBridgeInstalled = true;
    const canvas = () => document.querySelector('canvas');
    const send = (type, touch, buttons) => {
      const target = canvas();
      if (!target) return;
      target.dispatchEvent(new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        button: 0,
        buttons,
        clientX: touch.clientX,
        clientY: touch.clientY,
        screenX: touch.screenX,
        screenY: touch.screenY
      }));
    };
    const first = (event) => event.changedTouches && event.changedTouches[0];

    window.addEventListener('touchstart', (event) => {
      const touch = first(event);
      if (touch) send('mousedown', touch, 1);
    }, true);
    window.addEventListener('touchmove', (event) => {
      const touch = first(event);
      if (touch) send('mousemove', touch, 1);
    }, true);
    const release = (event) => {
      const touch = first(event);
      if (!touch) return;
      send('mouseup', touch, 0);
      send('click', touch, 0);
    };
    window.addEventListener('touchend', release, true);
    window.addEventListener('touchcancel', release, true);
  };

  maskMobileDevice();
  installTouchBridge();

  // ------------------------------------------------------------------- bot --

  // Auto mode priority, taken verbatim from kh.Ability's table in the game
  // bundle. Reload abilities rank BELOW every colour, and their score depends
  // on which slot they sit in (getIndex() + 1).
  const AUTO_PRIORITY_COLOR = {
    blue: 1500,
    green: 1400,
    yellow: 1300,
    red: 1200,
    black: 1100,
    white: 1000
  };
  const RELOAD_ABILITY_PRIORITY = { 1: 540, 2: 530, 3: 520, 4: 510 };
  const RELOAD_ABILITY_TYPES = [62];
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
  window.__kamihimeAbilityPriority = {
    status: 'waiting-for-battle',
    config: CONFIG
  };

  const hasGame = () => typeof cc !== 'undefined' && typeof kh !== 'undefined';
  const activeScene = () => {
    if (!hasGame()) return null;
    const scene = cc.director.getRunningScene();
    return scene && typeof scene.getBattleId === 'function' ? scene : null;
  };
  const unwrap = (response) => response?.body || response;

  // Scene identity. sceneManager.reloadScene() calls scene.renew(), which does
  // `new this.constructor(...)`, so __instanceId changes on every reload.
  // The battle id does NOT change, so it cannot be used to detect a reload.
  const sceneToken = () => activeScene()?.__instanceId ?? null;

  // battleWorld is a DI singleton (kh.di.battleSingletonDependencyList), so the
  // instance survives a reload and is re-initialised in place. isReloaded() is
  // set by reloadBattle() and cleared by _resetReload() as the last step of
  // scene init, making it an exact "rebuild in progress" flag.
  const battleWorld = () => kh.createInstance('battleWorld');
  const isRebuilding = () => {
    try { return battleWorld().isReloaded() === true; } catch (_) { return false; }
  };

  // Same sequence KHRaidReloadButton._onReload fires.
  const doReload = () => {
    try { kh.createInstance('scenarioPlayer').clearScenarioQueue(); } catch (_) {}
    try { kh.createInstance('pubsubBattle').removeAllEventListeners(); } catch (_) {}
    battleWorld().reloadBattle(false);
  };

  // Raid support ("rescue") request. Drops targets that are not currently
  // usable; the server enforces a 5 minute cooldown per target.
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

  // Terminal battles: optionally request support, then reload so the client
  // leaves the finished battle on its own.
  const finishBattle = async (outcome) => {
    const out = { outcome, support: null, reloaded: false };
    if (outcome === 'defeat' && CONFIG.supportRequestOnDefeat) {
      try {
        out.support = await sendSupportRequest();
      } catch (error) {
        out.support = { error: String(error) };
      }
    }
    await sleep(CONFIG.reloadDelayMs);
    if (!activeScene()) {
      out.reloaded = 'scene-already-gone';
      return out;
    }
    try {
      doReload();
      out.reloaded = true;
    } catch (error) {
      out.reloadError = String(error);
    }
    return out;
  };

  const runBattle = async (scene) => {
    const battleId = scene.getBattleId();
    const questType = scene.getQuestType();
    // Snapshot the scene this run belongs to. A reload replaces it, and every
    // await below is a point where that can happen mid-flight.
    const startedOn = scene.__instanceId;
    const stale = () => sceneToken() !== startedOn || isRebuilding();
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
    const isDefeated = (state) => {
      const members = state?.status?.party_members || [];
      return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
    };
    const hasFailure = (commands) => commands.some((command) =>
      ['lose', 'defeat', 'failed', 'game_over', 'party_wipe']
        .includes(String(command).toLowerCase())
    );
    const makeTeam = (state) => {
      const party = state?.status?.party_members || [];
      const turns = state?.status?.ability_turns || [];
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
    const readySummon = (state) => {
      const turns = state?.status?.summon_turns || [];
      for (let summonPos = turns.length - 1; summonPos >= 0; summonPos -= 1) {
        if (Number(turns[summonPos]) === 0) {
          return { summonPos, cooldown: 0 };
        }
      }
      return null;
    };
    // POST /ability and /summon_attack return the same `status` block that
    // GET /start does, so re-fetching it is a wasted request. The response
    // omits the top-level `ability` definitions and `fallen`; ability
    // definitions are fixed for the battle so carrying them forward is safe.
    // `fallen` does change, so we spend a real request only when someone has
    // actually died and a revive target might be needed.
    const mergeStatus = (previous, body) => {
      if (!body?.status) return previous;
      return { ...previous, status: body.status, can_action: body.can_action };
    };
    const needsFallenRefresh = (state) =>
      (state?.status?.party_members || []).some((member) => Number(member.hp) <= 0)
      && (state?.fallen || []).length === 0;

    // Mirrors kh.Ability._rejectNotSelectableMember: not_selectable_members is
    // an object whose values carry {avatar_id, is_job}.
    const isNotSelectable = (abilityData, member) => {
      const blocked = abilityData?.not_selectable_members;
      if (!blocked) return false;
      return Object.keys(blocked).some((key) =>
        blocked[key]?.avatar_id === member.avatar_id
        && blocked[key]?.is_job === member.is_job);
    };

    // Mirrors AutoScenario.Handler._getAbilityTarget and the three
    // _getPartyMemberSingle*Target pickers. `needed` distinguishes "this
    // ability takes no member target" from "it needs one and none resolved" --
    // the game skips the ability entirely in the second case.
    const resolveMemberTarget = (state, abilityData) => {
      if (!abilityData?.party_member_selectable) return { needed: false, target: null };
      const type = abilityData.party_member_selectable_type;
      const alive = (state?.status?.party_members || [])
        .map((member, index) => ({ ...member, index }))
        .filter((member) => !isNotSelectable(abilityData, member));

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
      return {
        needed: true,
        target: { pos: pick.index, isJob: Boolean(pick.is_job), id: pick.id }
      };
    };

    // kh.Ability.getAutoModePriority: server-supplied auto_priority wins, then
    // the reload-ability table, then the colour table.
    const priorityScoreFor = (position, slot, abilityData) => {
      const live = abilityObjectAt(position, slot)?.getAutoModePriority?.();
      if (Number.isFinite(Number(live))) return Number(live);
      if (RELOAD_ABILITY_TYPES.includes(Number(abilityData?.type))) {
        return RELOAD_ABILITY_PRIORITY[slot + 1] ?? 0;
      }
      return AUTO_PRIORITY_COLOR[String(abilityData?.color || '').toLowerCase()] ?? 0;
    };

    // kh.Ability.isUsable() is `ready && !is_banned && is_condition_satisfy`,
    // and _isAvailableAbility additionally drops abilities whose member target
    // cannot be resolved. All of it is already in the /start payload.
    const abilityInfo = (state, position, slot) => {
      const data = state?.ability?.[position]?.[slot] || abilityDataAt(position, slot) || null;
      const member = state?.status?.party_members?.[position] || null;
      const out = { position, slot, data, member, available: false, score: 0, target: null };
      if (!data || !member) return out;

      const cooldown = state?.status?.ability_turns?.[position]?.[slot];
      const banned = (state?.status?.ability_bans?.[position] || []).includes(slot);
      const notSatisfied = (state?.status?.ability_not_satisfied?.[position] || []).includes(slot);
      if (Number(cooldown) !== 0) return out;
      if (data.ready === false || banned || notSatisfied) return out;
      if (data.is_condition_satisfy === false) return out;

      const resolved = resolveMemberTarget(state, data);
      if (resolved.needed && !resolved.target) return out;

      out.target = resolved.target;
      out.available = true;
      out.score = priorityScoreFor(position, slot, data);
      return out;
    };

    // Mirrors _playAvailableAbility + _getHighestPriorityAvailableAbility:
    // walk characters in position order, take the best ability *within* the
    // first character that has one, breaking ties by reservoir sampling.
    const pickNextAbility = (state) => {
      const team = makeTeam(state);
      for (let rank = 0; rank < POSITION_PRIORITY.length; rank += 1) {
        const member = team[POSITION_PRIORITY[rank]];
        if (!member) continue;
        let best = null;
        let bestScore = -1;
        let ties = 1;
        for (let slot = 0; slot < member.abilityCooldowns.length; slot += 1) {
          const info = abilityInfo(state, member.position, slot);
          if (!info.available) continue;
          if (info.score > bestScore) {
            bestScore = info.score;
            best = info;
            ties = 1;
          } else if (info.score === bestScore) {
            ties += 1;
            if (Math.random() * ties < 1) best = info;
          }
        }
        if (best) return best;
      }
      return null;
    };

    const candidatesFor = (state) => {
      // Reporting only. The execute path uses pickNextAbility, which
      // re-evaluates against fresh state after every cast.
      const team = makeTeam(state);
      const candidates = [];
      for (let rank = 0; rank < POSITION_PRIORITY.length; rank += 1) {
        const member = team[POSITION_PRIORITY[rank]];
        if (!member) continue;
        member.abilities = member.abilityCooldowns.map((cooldown, slot) => {
          const info = abilityInfo(state, member.position, slot);
          const rawColor = info.data?.color ?? null;
          const color = typeof rawColor === 'number'
            ? COLOR_NAMES[rawColor] || String(rawColor)
            : String(rawColor || '').toLowerCase() || null;
          return {
            slot,
            name: info.data?.name ?? null,
            color,
            cooldown,
            available: info.available,
            target: info.target,
            priorityScore: info.score
          };
        });
        for (let slot = 0; slot < member.abilityCooldowns.length; slot += 1) {
          const ability = member.abilities[slot];
          if (!ability || !ability.available) continue;
          candidates.push({
            position: member.position,
            id: member.id,
            name: member.name,
            isJob: member.isJob,
            abilitySlot: slot,
            abilityName: ability.name,
            color: ability.color,
            target: ability.target,
            priorityScore: ability.priorityScore,
            positionRank: rank
          });
        }
      }
      candidates.sort((a, b) =>
        a.positionRank - b.positionRank || b.priorityScore - a.priorityScore);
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
      result.availableAbilities = candidatesFor(initial);
      console.info('[Kamihime] dry run', result);
      return result;
    }

    result.mode = 'execute';
    let pendingState = initial;
    for (let cycle = 0; cycle < CONFIG.maxCycles; cycle += 1) {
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
      // Single evolving snapshot for this cycle: every mutating response
      // folds its `status` back into it, so nothing re-fetches.
      let liveState = state;
      const candidates = candidatesFor(state);
      const cycleResult = {
        cycle: cycle + 1,
        turnBefore: state?.turn || null,
        availableAbilities: candidates,
        summon: null,
        executed: [],
        attack: null
      };
      result.cycles.push(cycleResult);

      // Use the first summon that is ready before any character abilities.
      const summon = readySummon(state);
      if (summon) {
        try {
          // The API client derives /v1/a_battles/{activeBattleId}/summon_attack
          // from the current scene; no battle ID is hardcoded here.
          const response = await api.postAttackSummonJson(questType, summon.summonPos);
          const body = unwrap(response);
          liveState = mergeStatus(liveState, body);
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
          if (commands.includes('win')) {
            result.won = true;
            break;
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

      // The game plays ONE ability, then re-derives everything from fresh
      // state. Doing the same keeps bans, conditions and targets accurate --
      // here the ability response itself supplies that fresh state.
      for (let used = 0; used < CONFIG.maxAbilitiesPerCycle; used += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        const choice = pickNextAbility(liveState);
        if (!choice) break;
        const caster = {
          isJob: Boolean(choice.member.is_job),
          id: choice.member.id,
          pos: choice.position
        };
        const enemyTarget = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
        const request = {
          quest_type: questType,
          chara_is_job: caster.isJob,
          chara_id: caster.id,
          chara_pos: caster.pos,
          ability_pos: choice.slot,
          target: choice.target ? choice.target.pos : enemyTarget,
          target_is_job: choice.target ? choice.target.isJob : null,
          target_id: choice.target ? choice.target.id : null
        };
        try {
          const response = await api.postAbilityJson(
            questType,
            caster,
            choice.slot,
            enemyTarget,
            choice.target
          );
          const body = unwrap(response);
          liveState = mergeStatus(liveState, body);
          const commands = Array.isArray(body?.scenario)
            ? body.scenario.map((step) => step.cmd)
            : [];
          const entry = {
            request,
            status: response?.status ?? null,
            ok: response?.ok ?? null,
            color: choice.data?.color ?? null,
            abilityName: choice.data?.name ?? null,
            priorityScore: choice.score,
            scenarioCommands: commands
          };
          cycleResult.executed.push(entry);
          result.executed.push(entry);
          if (commands.includes('win')) {
            result.won = true;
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
        // Only real re-fetch left: a revive target just became possible.
        if (needsFallenRefresh(liveState)) liveState = await getState();
      }
      if (result.won || result.failed || result.aborted) break;

      try {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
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
        if (commands.includes('win')) {
          result.won = true;
          break;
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
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      const afterAttack = await getState();
      const beforeTurn = Number(state?.turn?.number);
      const afterTurn = Number(afterAttack?.turn?.number);
      cycleResult.turnAfter = afterAttack?.turn || null;
      if (Number.isFinite(beforeTurn) && Number.isFinite(afterTurn) && afterTurn <= beforeTurn) {
        result.turnGuard = { before: beforeTurn, after: afterTurn };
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

    if (result.aborted) {
      console.info('[Kamihime] aborted:', result.aborted, result);
      return result;
    }
    if (result.won && CONFIG.reloadOnWin) {
      result.post = await finishBattle('win');
    } else if (result.defeated && CONFIG.reloadOnDefeat) {
      result.post = await finishBattle('defeat');
    }

    console.info('[Kamihime] result', result);
    return result;
  };

  // Battles that reached a terminal outcome. A reload gives the scene a new
  // token but keeps the battle id, so without this the finished battle would be
  // re-entered on the rebuilt scene.
  const settled = new Set();
  const self = window.__kamihimeAbilityPriority;

  while (true) {
    const scene = activeScene();
    // Skip while a reload is tearing the scene down and rebuilding it.
    if (scene && !isRebuilding()) {
      const token = scene.__instanceId;
      const battleId = scene.getBattleId();
      if (self.lastSceneToken !== token && !settled.has(battleId)) {
        self.lastSceneToken = token;
        self.lastBattleId = battleId;
        self.status = CONFIG.execute ? 'running' : 'dry-run';
        try {
          const result = await runBattle(scene);
          self.result = result;
          // Aborted runs stay eligible, so the rebuilt scene re-enters them.
          // That is what makes a manual reload re-arm the bot.
          if (result.won || result.defeated) settled.add(battleId);
          self.status = result.aborted ? 'aborted' : 'complete';
        } catch (error) {
          self.status = 'error';
          self.error = String(error);
          console.error('[Kamihime]', error);
        }
      }
    }
    await sleep(CONFIG.pollMs);
  }
})();
