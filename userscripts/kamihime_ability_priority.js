/*
 * Firefox-compatible Kamihime battle script.
 *
 * Run this in the game iframe's JavaScript context (Firefox DevTools Console,
 * WebDriver execute_async_script, or an equivalent in-frame injector). It does
 * not use Playwright-MCP APIs or a `page` object.
 *
 * EXECUTE is false by default. Set it to true before running to send actions.
 */

(async () => {
  const EXECUTE = true;
  const MAX_CYCLES = 10;
  const MAX_ABILITIES_PER_CYCLE = 99;
  const RELOAD_AFTER_ATTACK = true;

  const COLOR_ORDER = { green: 0, blue: 1, yellow: 2, red: 3, black: 4 };
  const COLOR_NAMES = {
    1400: 'green',
    1500: 'blue',
    1300: 'yellow',
    1200: 'red',
    1100: 'black'
  };
  const POSITION_PRIORITY = [0, 1, 2, 3, 4, 5, 6];

  if (typeof cc === 'undefined' || typeof kh === 'undefined') {
    throw new Error(
      'Run this from the game iframe context, not the parent Nutaku page.'
    );
  }

  const scene = cc.director.getRunningScene();
  if (!scene || typeof scene.getBattleId !== 'function') {
    throw new Error('The game iframe is not currently in a battle scene.');
  }

  const battleId = scene.getBattleId();
  const questType = scene.getQuestType();
  const battleApi = new kh.Api.InABattles();
  const battleWorld = typeof kh.createInstance === 'function'
    ? kh.createInstance('battleWorld')
    : null;
  const unwrap = (response) => response?.body || response;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getState = async () => unwrap(await battleApi.getStart(questType));

  const isTeamDefeated = (state) => {
    const members = state?.status?.party_members || [];
    return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
  };
  const hasFailureCommand = (commands) => commands.some((command) =>
    ['lose', 'defeat', 'failed', 'game_over', 'party_wipe']
      .includes(String(command).toLowerCase())
  );

  const abilityDataAt = (position, slot) => {
    try {
      return battleWorld?.characterAbilityList?.[position]?.[slot]
        ?.getAbilityData?.() || null;
    } catch (_) {
      return null;
    }
  };

  const makeTeam = (state) => {
    const party = state?.status?.party_members || [];
    const abilityTurns = state?.status?.ability_turns || [];
    return party.map((member, position) => ({
      position,
      id: member.id,
      name: member.name,
      isJob: Boolean(member.is_job),
      hp: member.hp,
      maxHp: member.max_hp,
      burst: member.burst,
      abilityCooldowns: abilityTurns[position] || []
    }));
  };

  const collectCandidates = (team) => {
    const candidates = [];
    const seen = new Set();

    for (const member of team) {
      member.abilities = member.abilityCooldowns.map((cooldown, slot) => {
        const data = abilityDataAt(member.position, slot) || {};
        const rawColor = data.color ?? null;
        const color = typeof rawColor === 'number'
          ? COLOR_NAMES[rawColor] || String(rawColor)
          : String(rawColor || '').toLowerCase() || null;
        return {
          slot,
          id: data.id ?? data.ability_id ?? null,
          name: data.name ?? data.ability_name ?? null,
          color,
          cooldown,
          colorRank: COLOR_ORDER[color] ?? 99
        };
      });
    }

    const addCandidate = (member, slot, positionRank) => {
      const key = `${member.position}:${slot}`;
      if (seen.has(key) || (member.abilityCooldowns[slot] ?? 1) !== 0) return;
      seen.add(key);
      const ability = member.abilities?.[slot] || {};
      candidates.push({
        position: member.position,
        id: member.id,
        name: member.name,
        isJob: member.isJob,
        abilitySlot: slot,
        cooldown: member.abilityCooldowns[slot],
        abilityId: ability.id ?? null,
        abilityName: ability.name ?? null,
        color: ability.color ?? null,
        colorRank: ability.colorRank ?? 99,
        positionRank
      });
    };

    for (let rank = 0; rank < POSITION_PRIORITY.length; rank += 1) {
      const member = team[POSITION_PRIORITY[rank]];
      if (!member) continue;
      for (let slot = 0; slot < member.abilityCooldowns.length; slot += 1) {
        addCandidate(member, slot, rank);
      }
    }

    candidates.sort((a, b) =>
      a.colorRank - b.colorRank ||
      a.positionRank - b.positionRank ||
      a.abilitySlot - b.abilitySlot
    );
    return candidates;
  };

  const initial = await getState();
  const initialTeam = makeTeam(initial);
  const result = {
    battleId,
    questType,
    colorPriority: ['green', 'blue', 'yellow', 'red'],
    colorSource: battleWorld
      ? 'battleWorld.characterAbilityList[*][*].getAbilityData().color'
      : 'unavailable',
    characterIds: initialTeam.filter((member) => !member.isJob).map((member) => member.id),
    team: initialTeam,
    cycles: [],
    executed: [],
    attacks: []
  };

  if (!EXECUTE) {
    result.mode = 'dry-run';
    result.availableAbilities = collectCandidates(initialTeam);
    result.note = 'Set EXECUTE = true in this file before running to send actions.';
    console.log(result);
    return result;
  }

  result.mode = 'execute';
  let pendingState = initial;

  for (let cycle = 0; cycle < MAX_CYCLES; cycle += 1) {
    const state = pendingState || await getState();
    pendingState = null;
    if (isTeamDefeated(state)) {
      result.failed = true;
      result.failureReason = 'all party members are defeated';
      break;
    }

    const team = makeTeam(state);
    const candidates = collectCandidates(team);
    const cycleResult = {
      cycle: cycle + 1,
      turnBefore: state?.turn || null,
      availableAbilities: candidates,
      executed: [],
      attack: null
    };
    result.cycles.push(cycleResult);

    for (const candidate of candidates.slice(0, MAX_ABILITIES_PER_CYCLE)) {
      const request = {
        quest_type: questType,
        chara_is_job: candidate.isJob,
        chara_id: candidate.id,
        chara_pos: candidate.position,
        ability_pos: candidate.abilitySlot,
        target: -1
      };
      try {
        const response = await battleApi.postAbilityJson(
          questType,
          { isJob: candidate.isJob, id: candidate.id, pos: candidate.position },
          candidate.abilitySlot,
          -1,
          null
        );
        const body = unwrap(response);
        const entry = {
          request,
          status: response?.status ?? null,
          ok: response?.ok ?? null,
          canAction: body?.can_action,
          color: candidate.color,
          abilityName: candidate.abilityName,
          scenarioCommands: Array.isArray(body?.scenario)
            ? body.scenario.map((step) => step.cmd)
            : []
        };
        cycleResult.executed.push(entry);
        result.executed.push(entry);
        if (entry.scenarioCommands.includes('win')) {
          result.won = true;
          break;
        }
        if (hasFailureCommand(entry.scenarioCommands)) {
          result.failed = true;
          result.failureReason = 'ability scenario reported defeat';
          break;
        }
      } catch (error) {
        const entry = { request, error: String(error) };
        cycleResult.executed.push(entry);
        result.executed.push(entry);
        break;
      }
      await delay(250);
    }

    if (result.won || result.failed) break;

    try {
      const target = typeof battleWorld?.getTarget === 'function'
        ? battleWorld.getTarget()
        : -1;
      const burstEnabled = typeof battleWorld?.battleUI?.isFlgUseSpecialAttack === 'function'
        ? battleWorld.battleUI.isFlgUseSpecialAttack()
        : false;
      const response = await battleApi.postAttack(questType, burstEnabled, target);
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
      if (hasFailureCommand(commands)) {
        result.failed = true;
        result.failureReason = 'attack scenario reported defeat';
        break;
      }
    } catch (error) {
      cycleResult.attack = { error: String(error) };
      break;
    }

    if (RELOAD_AFTER_ATTACK) await delay(500);
    const afterAttackState = await getState();
    const beforeTurn = Number(state?.turn?.number);
    const afterTurn = Number(afterAttackState?.turn?.number);
    cycleResult.turnAfter = afterAttackState?.turn || null;
    if (Number.isFinite(beforeTurn) && Number.isFinite(afterTurn) && afterTurn <= beforeTurn) {
      result.turnGuard = {
        stopped: true,
        reason: 'attack did not advance the server turn',
        before: beforeTurn,
        after: afterTurn
      };
      break;
    }
    pendingState = afterAttackState;
  }

  const final = await getState();
  result.final = {
    turn: final?.turn || null,
    stage: final?.stage || null,
    abilityCooldowns: final?.status?.ability_turns || []
  };
  if (!result.won && isTeamDefeated(final)) {
    result.failed = true;
    result.failureReason = 'all party members are defeated';
  }
  console.log(result);
  return result;
})()
