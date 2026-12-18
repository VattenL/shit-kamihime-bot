// ==UserScript==
// @name         Kamihime Ability Script (iOS)
// @namespace    local.kamihime.tools
// @version      2.0.4
// @description  Auto (color priority), Script (line by line from a panel), or Off. REC turns a hand-played battle into a script. Quest loop tab re-runs one quest in Auto.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/game/app.html*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

// Built from kamihime_ability_script.user.js 2.0.4 by
// tools/build_ability_ios.py for Safari + Userscripts on the SP client.
// Edit the source and rebuild; changes made here are overwritten.

(async () => {
  'use strict';

  const CONFIG = {
    execute: true,
    maxCycles: 100,
    maxAbilitiesPerCycle: 99,
    pollMs: 1100,
    abilityDelayMs: 1000,
    afterAttackDelayMs: 2000,
    forceBurst: true,
    // false: Auto calls no eidolon, as the game's own auto. Bare `U` script
    // lines are skipped too; U<n> is left alone. The loop's No summon button
    // sets it per run.
    autoSummon: true,
    // Post-battle: leave like the client does (next/OK -> next_state, result).
    // Never reloadBattle() on a finished non-raid battle: its re-POSTed /start
    // fails and pops the client's error dialog.
    exitOnFinish: true,
    exitTimeoutMs: 45000,
    exitPressMs: 900,
    // Result screens return the same widget while up; uncapped, one button got
    // pressed dozens of times.
    maxPressesPerButton: 3,
    maxExitPresses: 12,
    maxCanvasTaps: 2,
    // Reload only as a fallback for a raid (stuck exit, defeat). Never
    // non-raid.
    reloadOnStuckExit: true,
    supportRequestOnDefeat: true,
    reloadDelayMs: 1500,
    // POST /result on the final win, during the win animation; the result
    // scene's own request gets that one back. Off: the client's request alone.
    prefetchResult: false,
    prefetchResultTtlMs: 60000,
    // A wiped raid party doesn't end the raid; others can still kill the boss
    // (a win for us). Hold, reloading every holdReloadMs, until the raid is
    // over. holdMaxMs covers the 60 min raid timer.
    holdOnRaidDefeat: true,
    holdReloadMs: 2 * 60 * 1000,
    holdMaxMs: 65 * 60 * 1000,
    // Server help-request cooldown: 5 min per target.
    holdSupportEveryMs: 5 * 60 * 1000,
    holdRebuildWaitMs: 20000,
    // A run ending with no outcome (turn guard, cycle cap) doesn't reload, so
    // the main loop would never re-enter it. Re-arm, bounded per battle.
    resumeOnStall: true,
    resumeDelayMs: 4000,
    maxResumesPerBattle: 30,
    // Consecutive failures that retire a battle; otherwise a finished battle is
    // re-entered forever and each rejected request pops an error dialog.
    maxErrorsPerBattle: 3,
    overlay: true,
    overlayLogLines: 80,
    overlayParty: true,
    // Script mode: max lines per battle, pauses included.
    maxScriptSteps: 1000,
    // Team heal, Auto only (scripts use `stamp` / `item`). Once per turn, when
    // field HP (sum hp / sum max_hp, slots 0-4, fallen = 0) <
    // emergencyHealRatio: send a stamp, then a Super Potion (cure-medic, heals
    // all). Recorded: /stamp answers cure_item_status ("Cure Medic earned!").
    // Every raid participant sees the stamp, hence the per-battle cap. Sent
    // negated (no_update_history), as the client's first stamp page does.
    emergencyHeal: true,
    emergencyHealRatio: 0.5,
    healStampId: 99,
    maxHealStampsPerBattle: 1
  };

  // Verbatim from kh.Ability's table. Reload abilities rank below every colour,
  // scored by slot.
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
  // party_members has 7 entries: Soul + 4 on the field (0-4), 2 reserves (5-6).
  // Nothing marks who is on the field; a reserve coming in takes the fallen
  // member's slot. Casting or targeting 5-6 is a sub's skill.
  const FIELD_SLOTS = 5;
  const onField = (pos) => Number(pos) < FIELD_SLOTS;
  const DEFEAT_COMMANDS = ['lose', 'defeat', 'failed', 'game_over', 'party_wipe'];

  // Allow list, recorded live (btn_next ends a battle). Pressing any btn_* once
  // hit btn_attack, spammed btn_stamp at other players and held btn_retry
  // (re-runs the quest).
  const ADVANCE_BUTTONS =
    ['btn_next', 'btn_ok', 'btn_decide', 'btn_yes', 'btn_blue', 'btn_result'];
  // Second gate, in case an allowed name doubles as something else.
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
  const activeScene = () => {
    if (!hasGame()) return null;
    const scene = cc.director.getRunningScene();
    return scene && typeof scene.getBattleId === 'function' ? scene : null;
  };
  const unwrap = (response) => response?.body || response;

  // __instanceId changes on every reload (renew() rebuilds the scene); the
  // battle id does not.
  const sceneToken = () => activeScene()?.__instanceId ?? null;

  // DI singleton, survives a reload. isReloaded() is set by reloadBattle() and
  // cleared as the last step of scene init: an exact "rebuilding" flag.
  const battleWorld = () => kh.createInstance('battleWorld');
  const isRebuilding = () => {
    try { return battleWorld().isReloaded() === true; } catch (_) { return false; }
  };

  // The result screen (q_003_1) keeps the battle's getBattleId(), the #!battle
  // hash and battleWorld.characterAbilityList; only the router fragment moves.
  // A hold that missed it kept POSTing /start on a claimed battle (500).
  const onResultRoute = () => {
    try {
      return /^quest\/q_003/.test(String(kh.createInstance('router').getCurrentFragment?.() || ''));
    } catch (_) { return false; }
  };

  // Story playback (harem scenes, story text) runs on #!scenario/*.
  const onStoryRoute = () => {
    let fragment = '';
    try { fragment = String(kh.createInstance('router').getCurrentFragment?.() || ''); } catch (_) {}
    return /^scenario\//.test(fragment || String(location.hash).replace(/^#!/, ''));
  };
  // on: last poll saw a story; prevMode: what to put back when it ends.
  const story = { on: false, prevMode: null };

  // Not engageable mid-rebuild or before the battle UI exists (story opening
  // scenario). characterAbilityList is the client's readiness signal.
  const engageable = (scene) => {
    if (!scene || isRebuilding()) return false;
    if (!Number.isFinite(Number(scene.getBattleId?.()))) return false;
    try { return !!battleWorld().characterAbilityList; } catch (_) { return false; }
  };

  // Same sequence as KHRaidReloadButton._onReload.
  const doReload = () => {
    try { kh.createInstance('scenarioPlayer').clearScenarioQueue(); } catch (_) {}
    try { kh.createInstance('pubsubBattle').removeAllEventListeners(); } catch (_) {}
    battleWorld().reloadBattle(false);
  };

  // Shown 1-based (P1 S2); the API and this file are 0-based.
  const colorName = (raw) => (typeof raw === 'number'
    ? COLOR_NAMES[raw] || String(raw)
    : String(raw || '').toLowerCase() || '-');

  const shortName = (name) => String(name ?? '?').replace(/\[[^\]]*\]/g, '').trim() || '?';

  const shortNumber = (n) => {
    const trim = (x, digits) => String(Number(x.toFixed(digits)));
    if (n >= 999950) return `${trim(n / 1e6, 2)}m`;
    if (n >= 1000) return `${trim(n / 1e3, 1)}k`;
    return String(Math.round(n));
  };
  // Damage dealt to enemies in one response: every scenario step's `damage`
  // (ability, summon, procs). Damage taken is excluded.
  const dmgText = (body) => {
    let total = 0;
    let hits = 0;
    (Array.isArray(body?.scenario) ? body.scenario : []).forEach((step) => {
      if (!Array.isArray(step?.damage)) return;
      step.damage.flat(2).forEach((hit) => {
        const value = Number(hit?.value);
        if (hit?.to !== 'enemy' || hit.miss || !Number.isFinite(value)) return;
        total += value;
        hits += 1;
      });
    });
    return hits ? `  dmg ${shortNumber(total)}` : '';
  };
  // The Soul is the summoner: Soul down = summons locked.
  const soulDown = (state) => (state?.status?.party_members || [])
    .some((member) => member.is_job && Number(member.hp) <= 0);

  // Field HP ratio, slots 0-4; the fallen count their max_hp. null without a
  // party.
  const fieldMembers = (state) => (state?.status?.party_members || [])
    .filter((member, pos) => member && onField(pos));
  const teamHpRatio = (state) => {
    const field = fieldMembers(state);
    const max = field.reduce((sum, member) => sum + Number(member.max_hp || 0), 0);
    if (!max) return null;
    return field.reduce((sum, member) => sum + Math.max(0, Number(member.hp || 0)), 0) / max;
  };
  // As KHCurePopup._hasHealable: a Super Potion never revives.
  const hasHealable = (state) => fieldMembers(state).some((member) =>
    Number(member.hp) > 0 && Number(member.hp) !== Number(member.max_hp));
  // status.cure_items (in /start and action responses): [{ id, name, count,
  // range: 'one'|'all', physical_name }].
  const CURE_ALL = 'cure-medic';
  const healTrack = { battleId: null, turn: undefined, stamps: 0 };
  // Script item codes -> postUseItem names (KHCurePopup.EXCHANGE_ITEM_NAME).
  // Potion takes chara_pos = tapped card index = field slot 0-4.
  const ITEM_BY_CODE = {
    sp: { name: 'cure-medic', label: 'Super Potion', single: false },
    hp: { name: 'cure-bottle', label: 'Potion', single: true },
    el: { name: 'elixir', label: 'Elixir', single: false }
  };
  const itemCode = (name) => Object.keys(ITEM_BY_CODE).find((code) => ITEM_BY_CODE[code].name === name);
  // Fold a stamp's earned items in, so a following `item` line sees them.
  const withCureItems = (state, body) => {
    const items = body?.cure_item_status?.cure_items;
    return Array.isArray(items) && state ? { ...state, status: { ...state.status, cure_items: items } } : state;
  };
  const cureText = (items) => (Array.isArray(items)
    ? items.filter((item) => itemCode(item?.physical_name))
      .map((item) => `${itemCode(item.physical_name)} x${item.count}`).join(', ')
    : '');
  const cureCount = (state, physicalName) => Number((state?.status?.cure_items || [])
    .find((item) => item?.physical_name === physicalName)?.count ?? 0);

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

  // Slot marks, S1..S4: ✓ ready, number = turns left, ban, đk = condition
  // unmet.
  const slotMark = (ability) => (ability.banned ? 'ban' : ability.unmet ? 'đk'
    : ability.cooldown === 0 ? '✓' : String(ability.cooldown));
  const partyText = (state) => {
    const party = describeParty(state);
    const out = [`turn ${state?.turn?.number ?? '?'}`];
    party.filter((member) => onField(member.pos)).forEach((member) => {
      const name = `${shortName(member.name)}${member.isJob ? ' (Soul)' : ''}`.padEnd(16);
      const head = `P${member.pos + 1} ${name}`;
      if (Number(member.hp) <= 0) { out.push(`${head} CHẾT`); return; }
      out.push(`${head} ${String(member.hp).padStart(6)} BU ${String(member.burst ?? '-').padStart(3)}`
        + ` | ${member.abilities.map(slotMark).join(' ')}`);
    });
    const summons = state?.status?.summon_turns || [];
    if (soulDown(state)) out.push('Summon: Soul đã chết, không summon được');
    else if (summons.length) {
      out.push(`Summon | ${summons.map((turns) => (Number(turns) === 0 ? '✓' : String(turns))).join(' ')}`);
    }
    const bench = party.filter((member) => !onField(member.pos));
    if (bench.length) {
      out.push(`Dự bị: ${bench.map((member) => `P${member.pos + 1} ${shortName(member.name)}`
        + (Number(member.hp) <= 0 ? ' (chết)' : '')).join(', ')}`);
    }
    return out.join('\n');
  };

  const partyRows = (state) => describeParty(state).flatMap((member) =>
    member.abilities.map((ability) => ({
      P: member.pos + 1, S: ability.slot + 1,
      character: `${member.name ?? '?'}${member.isJob ? ' (job)' : ''}`,
      ability: ability.name, color: ability.color, status: slotStatus(ability),
      target: ability.targetType
    })));

  // Storage can throw (private window, blocked site data).
  const store = {
    get(key, fallback) {
      try { return localStorage.getItem(key) ?? fallback; } catch (_) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem(key, value); } catch (_) {} },
    del(key) { try { localStorage.removeItem(key); } catch (_) {} }
  };

  // auto = colour priority, script = panel script line by line, off = by hand.
  const MODES = ['auto', 'script', 'off'];
  // pointer: next script line; reset to 0 by a win or loss, kept by Stop.
  // paused: {index, message} while waiting; waiter resolves 'resume' | 'stop'.
  // handedOff: battle given to Auto by a fallback, kept in Auto on re-entry.
  // handBack: battle released by a bare `end`, left alone on re-entry.
  // gen: bumped by Từ đầu to retire the run in flight.
  const control = {
    mode: MODES.includes(store.get('khAbility.mode')) ? store.get('khAbility.mode') : 'auto',
    text: store.get('khAbility.script', ''),
    pointer: 0, active: false, paused: null, waiter: null, stopRequested: false,
    battleId: null, handedOff: null, handBack: null, gen: 0, restart: false,
    // Auto start off: Script mode waits on every entry into a battle scene,
    // reloads included (heldFor = battle:scene instance), until Resume / Từ
    // đầu. Unattended runs never wait.
    autoStart: store.get('khAbility.autoStart') !== '0', heldFor: null,
    // Lỗi → Auto: every pause but the Auto start wait hands the battle to Auto.
    errorAuto: store.get('khAbility.errorAuto') === '1'
  };
  // The hoster reads this: in Off it waits for a hand-played battle.
  self.mode = control.mode;

  // Enemy target for attacks and abilities: game = the client's own pick
  // (marker, or -1 = server picks), small = lowest hpmax first, big = highest.
  const TARGET_MODES = ['game', 'small', 'big'];
  CONFIG.targetMode = TARGET_MODES.includes(store.get('khAbility.targetMode'))
    ? store.get('khAbility.targetMode') : 'game';
  CONFIG.forceBurst = store.get('khAbility.forceBurst') !== '0';

  // Script format, one action per line, 1-based:
  //   P2 S1         ability: character 2, slot 1
  //   P3 S2 > P1    ability on an ally (heal, revive, buff)
  //   U5 / U        summon slot 5 / any ready summon (last slot first)
  //   attack        ends the turn (burst per CONFIG.forceBurst)
  //   attack burst  /  attack noburst
  //   stamp 99      send stamp 99; in a raid it can earn a Super Potion
  //   item sp       Super Potion (whole field)
  //   item el       Elixir
  //   item hp > P3  Potion on one character
  //   end auto      Auto plays the rest
  //   end attack    attack every turn until the end
  //   end           script done, the rest is played by hand
  //   fallback none|continue|auto
  //                 on a death or swap: pause (default), carry on, or Auto
  //   party P2 5375 P3 5362 ...
  //                 party_members ids per position, checked at battle start;
  //                 a mismatch triggers the fallback. P1 (Soul) unchecked.
  // `#` comments. No `end`: running out of lines pauses.
  // Never paused, skipped instead: U lines (the supporter's eidolon varies),
  // stamps, and items with none left or nobody to heal.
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
    m = /^stamp\s+(\d+)$/i.exec(text);
    if (m) return Number(m[1]) < 1 ? bad : { kind: 'stamp', id: Number(m[1]) };
    m = /^item\s+([a-z]+)(?:\s*>\s*p(\d+))?$/i.exec(text);
    if (m) {
      const code = m[1].toLowerCase();
      const item = ITEM_BY_CODE[code];
      if (!item) return { ...bad, message: `item là sp, hp hoặc el: "${text}"` };
      const target = m[2] == null ? null : Number(m[2]) - 1;
      if (target != null && target < 0) return { ...bad, message: `đánh số từ 1: "${text}"` };
      if (item.single && target == null) return { ...bad, message: `item ${code} cần mục tiêu, vd "item ${code} > P2"` };
      if (!item.single && target != null) return { ...bad, message: `item ${code} dùng cho cả team, bỏ "> P${target + 1}"` };
      return { kind: 'item', code, target };
    }
    m = /^attack(?:\s+(burst|noburst))?$/i.exec(text);
    if (m) return { kind: 'attack', burst: m[1] ? m[1].toLowerCase() === 'burst' : null };
    m = /^end(?:\s+(auto|attack))?$/i.exec(text);
    if (m) return { kind: 'end', then: m[1] ? m[1].toLowerCase() : 'hand' };
    m = /^fallback\s+(none|continue|auto)$/i.exec(text);
    if (m) return { kind: 'fallback', value: m[1].toLowerCase() };
    if (/^party(?:\s|$)/i.test(text)) {
      const pairs = text.slice(5).trim();
      if (!/^(?:p\d+\s+\d+\s*)+$/i.test(pairs)) return { ...bad, message: `party cần dạng "P2 <id> P3 <id>": "${text}"` };
      const members = [...pairs.matchAll(/p(\d+)\s+(\d+)/gi)]
        .map(([, pos, id]) => ({ pos: Number(pos) - 1, id: Number(id) }));
      if (members.some((member) => member.pos < 0)) return { ...bad, message: `đánh số từ 1: "${text}"` };
      return { kind: 'party', members };
    }
    return bad;
  };
  const SETTING_KINDS = ['fallback', 'party'];

  const scriptLines = () => control.text.split(/\r?\n/);
  const firstScriptError = () => {
    const lines = scriptLines();
    const declaredAt = {};
    for (let i = 0; i < lines.length; i += 1) {
      const cmd = parseLine(lines[i]);
      if (cmd?.kind === 'error') return { index: i, message: cmd.message };
      if (SETTING_KINDS.includes(cmd?.kind)) {
        if (declaredAt[cmd.kind] != null) {
          return { index: i, message: `${cmd.kind} đã khai báo ở L${declaredAt[cmd.kind] + 1}` };
        }
        declaredAt[cmd.kind] = i;
      }
    }
    return null;
  };
  // Re-read each time, so an edit made while paused applies. A boss script runs
  // unattended: no fallback line means auto, not a pause.
  const scriptFallback = () =>
    scriptLines().map(parseLine).find((cmd) => cmd?.kind === 'fallback')?.value
      || (bossLink.bound ? 'auto' : 'none');
  // P1 is the player's Soul, the same every run.
  const partyMismatch = (state) => {
    const wanted = scriptLines().map(parseLine).find((cmd) => cmd?.kind === 'party')?.members || [];
    const members = state?.status?.party_members || [];
    return wanted.filter(({ pos }) => pos > 0).flatMap(({ pos, id }) => {
      const member = members[pos];
      if (!member) return [`P${pos + 1} trống, script cần ${id}`];
      return Number(member.id) === id ? []
        : [`P${pos + 1} ${shortName(member.name)} (${member.id}) khác script (${id})`];
    });
  };
  // A party check only means something before the first action; after it a swap
  // is the battle's doing.
  const scriptStarted = () => scriptLines().slice(0, control.pointer).some((line) => {
    const cmd = parseLine(line);
    return cmd && cmd.kind !== 'error' && !SETTING_KINDS.includes(cmd.kind);
  });
  // Re-parsed every call, so edits made while paused apply on Resume.
  const nextStep = () => {
    const lines = scriptLines();
    for (let i = control.pointer; i < lines.length; i += 1) {
      const cmd = parseLine(lines[i]);
      if (cmd && !SETTING_KINDS.includes(cmd.kind)) {
        control.pointer = i;
        return { index: i, cmd, raw: lines[i].trim() };
      }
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
  const logFollow = new WeakMap();
  const atLogBottom = (node) => node.scrollHeight - node.clientHeight - node.scrollTop <= 8;
  // Preserve scroll position when the user scrolled up; keep following when at bottom
  // or while the tab/panel is hidden (clientHeight === 0).
  const setLogText = (node, text) => {
    if (!logFollow.has(node)) {
      logFollow.set(node, true);
      node.addEventListener('scroll', () => {
        if (node.clientHeight > 0) logFollow.set(node, atLogBottom(node));
      });
    }
    const follow = node.clientHeight > 0 ? atLogBottom(node) : logFollow.get(node);
    logFollow.set(node, follow);
    const prevTop = node.scrollTop;
    node.textContent = text;
    if (follow) {
      node.scrollTop = node.scrollHeight;
      if (!node.isConnected) {
        queueMicrotask(() => { if (logFollow.get(node)) node.scrollTop = node.scrollHeight; });
      }
    } else {
      node.scrollTop = prevTop;
    }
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

  // Declared here because the panel draws it; the recorder is further down.
  const RECORDINGS_KEY = 'khAbility.recordings';
  const rec = {
    armed: false, battleId: null, header: null, stage: null, roster: [], lines: [],
    actions: 0, turn: 1, turnOpen: false, prevMode: null, flash: null, notes: [], missing: 0
  };
  // { id: { name, recordedAt, endedBy, text } }.
  const loadRecordings = () => {
    try { return JSON.parse(store.get(RECORDINGS_KEY, '{}')) || {}; } catch (_) { return {}; }
  };
  // applyPlan keeps unsaved editor text here before loading over it.
  const DRAFT_ID = 'draft';
  const DRAFT_NAME = '(nháp chưa lưu)';
  const saveRecordings = (all) => {
    try { localStorage.setItem(RECORDINGS_KEY, JSON.stringify(all)); return true; } catch (_) { return false; }
  };

  // Script per boss: { 'Name Lv120': { recId: id | 'auto', party?: 'A9', at } }.
  // Entries only come from the Map popup (pinned: left on pre-1.19.2 entries,
  // ignored).
  // party is read by the hoster / Leecher to pick the party before a start
  // (via khAbility.questBosses, quest_id -> boss key, which they fill).
  const BOSS_SCRIPTS_KEY = 'khAbility.bossScripts';
  const loadBossScripts = () => {
    try { return JSON.parse(store.get(BOSS_SCRIPTS_KEY, '{}')) || {}; } catch (_) { return {}; }
  };
  const saveBossScripts = (all) => store.set(BOSS_SCRIPTS_KEY, JSON.stringify(all));
  // Script per party, for battles nothing else picks for: { 'A9': { recId, at } }.
  const PARTY_SCRIPTS_KEY = 'khAbility.partyScripts';
  const loadPartyScripts = () => {
    try { return JSON.parse(store.get(PARTY_SCRIPTS_KEY, '{}')) || {}; } catch (_) { return {}; }
  };
  const savePartyScripts = (all) => store.set(PARTY_SCRIPTS_KEY, JSON.stringify(all));
  // Name + level: one boss has a level per difficulty.
  const bossKeyOf = (state) => {
    const boss = state?.enemy?.[0];
    return boss?.name ? `${boss.name} Lv${boss.level ?? '?'}` : null;
  };
  // A map entry as a plan (providerPlan's shape), null if its script is gone.
  const entryPlan = (entry, recordings) => {
    if (entry?.recId === 'auto') return { mode: 'auto' };
    const rec = entry?.recId != null ? recordings[entry.recId] : null;
    return rec?.text ? { mode: 'script', recId: entry.recId, name: rec.name || entry.recId } : null;
  };

  // /a_parties/list: a_party_ids is the party popup's grid, 12 per group A-G
  // in tab order; selected_order_number is the selected party's index. Go to
  // Quest and the API starts select (changeDeck) before they start or join.
  const PARTY_GROUPS = 'ABCDEFG';
  const partyLabelAt = (index) => (Number.isInteger(index) && index >= 0 && index < 84
    ? `${PARTY_GROUPS[Math.floor(index / 12)]}${(index % 12) + 1}` : null);
  const PARTY_LABELS = Array.from({ length: 84 }, (_, i) => partyLabelAt(i));
  // Per battle id, so a reload after picking another party keeps the one in use.
  const BATTLE_PARTY_KEY = 'khAbility.battleParty';
  const battlePartyLabel = async (battleId) => {
    let seen = {};
    try { seen = JSON.parse(sessionStorage.getItem(BATTLE_PARTY_KEY) || '{}') || {}; } catch (_) { seen = {}; }
    if (seen[battleId]) return seen[battleId];
    let label = null;
    try {
      const list = unwrap(await kh.createInstance('apiABattles')._http.get({ url: '/a_parties/list' }));
      label = partyLabelAt(Number(list?.selected_order_number));
    } catch (_) { return null; }
    if (!label) return null;
    const keep = Object.entries(seen).slice(-9);
    try {
      sessionStorage.setItem(BATTLE_PARTY_KEY, JSON.stringify(Object.fromEntries([...keep, [battleId, label]])));
    } catch (_) { /* cache only */ }
    return label;
  };

  // Backup carries every key: boss and party entries only point at recording ids.
  const BACKUP_KIND = 'khAbility.backup';
  const backupText = () => JSON.stringify({
    kind: BACKUP_KIND, version: 2, at: new Date().toISOString(),
    recordings: loadRecordings(), bossScripts: loadBossScripts(), partyScripts: loadPartyScripts()
  });
  const backupSummary = () => `${Object.keys(loadRecordings()).length} script, `
    + `${Object.keys(loadBossScripts()).length} boss, ${Object.keys(loadPartyScripts()).length} party`;

  // The nested cross-origin frame often refuses navigator.clipboard;
  // execCommand works from a click.
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall back */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    area.remove();
    return ok;
  };

  // key/recName/party: the boss and party on screen, for the panel. bound:
  // { battleId, mode, prevMode, source } while a battle runs on a picked plan;
  // prevMode is restored after it.
  const bossLink = { key: null, recName: null, party: null, bound: null };

  // Per-raid picks from the hoster's / Leecher's "Scripts per raid":
  // planFor(battleId) -> { mode: 'auto' } | { mode: 'script', recId, name } |
  // null, null for a battle that script didn't start or join.
  const providerPlan = (battleId) => {
    for (const provider of [window.khHost, window.khRaid]) {
      try {
        const plan = provider?.planFor?.(battleId);
        if (plan) return plan;
      } catch (_) { /* that script's bug, not this battle's */ }
    }
    return null;
  };
  const hostRunning = () => !!window.khHost?.state?.running;

  // Filled by the quest loop section, which runs after the panel is built.
  const loopHooks = { mount: null, running: () => false };

  // textContent only: names come from the server.
  const overlay = (() => {
    let root = null;
    let ui = null;
    const lines = [];
    const status = { text: '', error: false };
    const LINE_PX = 15;

    const build = () => {
      root = el('div', 'position:fixed;top:8px;right:8px;z-index:2147483647;width:400px;'
        + 'max-height:92vh;display:flex;flex-direction:column;background:rgba(0,0,0,.88);'
        + 'color:#ddd;font:11px/1.35 Consolas,monospace;border:1px solid #555;border-radius:4px;');
      // Keep panel keystrokes away from the game.
      ['keydown', 'keyup', 'keypress'].forEach((type) =>
        root.addEventListener(type, (event) => event.stopPropagation()));

      const head = el('div', 'display:flex;gap:4px;align-items:center;padding:3px 6px;'
        + 'background:#222;user-select:none;cursor:move;touch-action:none;');
      head.title = 'Kéo để di chuyển, double-click để về góc phải';
      // Drag by the header. Pointer capture keeps moves coming when the cursor
      // outruns it.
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
      const stateDot = el('span', 'width:8px;height:8px;border-radius:50%;background:#555;flex:none;');
      head.append(stateDot, el('span', 'flex:1;', 'Kamihime'));
      const settingsButton = el('button', BUTTON, '⚙');
      settingsButton.title = 'Cài đặt: mục tiêu, script map, sao lưu';
      settingsButton.onclick = () => toggleSettings();
      head.append(settingsButton);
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
      // Gutter rows match the textarea's: fixed line height, no wrapping. The
      // wrapper carries the resize (CSS resize does nothing on iOS Safari).
      const editorWrap = el('div', 'display:flex;height:150px;resize:vertical;overflow:hidden;'
        + `${FIELD}line-height:${LINE_PX}px;`);
      const gutter = el('div', 'flex:none;min-width:24px;padding:2px 0 24px;overflow:hidden;'
        + 'background:#1a1a1a;color:#666;text-align:right;user-select:none;border-right:1px solid #333;');
      const editor = el('textarea', `${FIELD}flex:1;min-width:0;height:100%;box-sizing:border-box;`
        + `border:none;margin:0;padding:2px 4px;resize:none;line-height:${LINE_PX}px;white-space:pre;`
        + 'overflow:auto;');
      editor.wrap = 'off';
      editor.spellcheck = false;
      editor.placeholder = '# turn 1\nU5\nP1 S2\nP3 S2 > P1\nattack\n# ...\nend auto';
      editor.value = control.text;
      editor.oninput = () => {
        control.text = editor.value;
        store.set('khAbility.script', control.text);
        renderGutter();
        markDirty();
      };
      editor.addEventListener('scroll', () => { gutter.scrollTop = editor.scrollTop; });
      editorWrap.append(gutter, editor);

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
        // Also saved to the list; re-importing the same name replaces it.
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
      // Exported file always opens with `fallback auto`; any other fallback line is dropped.
      exportButton.onclick = () => download(['fallback auto', ...scriptLines()
        .filter((line) => parseLine(line)?.kind !== 'fallback')].join('\n'), 'kamihime-script.txt');

      const recPick = el('select', `${FIELD}flex:1;min-width:0;`);
      const loadButton = el('button', BUTTON, 'Load');
      loadButton.onclick = () => {
        const picked = loadRecordings()[recPick.value];
        if (!picked) return;
        if (control.active && !control.paused) {
          status.text = 'đang chạy, bấm Stop trước khi Load';
          status.error = true;
          refresh();
          return;
        }
        if (editor.value.trim() && editor.value !== picked.text
          && !window.confirm(`Thay script đang có bằng "${picked.name}"?`)) return;
        editor.value = picked.text;
        editor.oninput();
        control.pointer = 0;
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
      // Same name replaces that recording, like Import.
      const saveAs = (suggest) => {
        const name = window.prompt('Tên bản ghi:', suggest || '')?.trim();
        if (!name) return;
        const all = loadRecordings();
        const id = Object.keys(all).find((key) => all[key].name === name);
        if (id && !window.confirm(`Ghi đè "${name}"?`)) return;
        const key = id || String(Date.now());
        all[key] = { name, recordedAt: Date.now(), endedBy: 'save', text: editor.value };
        const ok = saveRecordings(all);
        fillRecordings(key);
        logLine(ok ? `lưu ${name}` : 'lưu thất bại (localStorage đầy?)');
      };
      const saveButton = el('button', BUTTON, 'Lưu');
      saveButton.title = 'Ghi đè bản ghi đang chọn bằng script trong editor';
      saveButton.onclick = () => {
        const all = loadRecordings();
        const picked = all[recPick.value];
        if (!picked || recPick.value === DRAFT_ID) { saveAs(picked && recPick.value !== DRAFT_ID ? picked.name : ''); return; }
        all[recPick.value] = { ...picked, recordedAt: Date.now(), text: editor.value };
        const ok = saveRecordings(all);
        fillRecordings(recPick.value);
        logLine(ok ? `lưu ${picked.name}` : 'lưu thất bại (localStorage đầy?)');
      };
      const saveAsButton = el('button', BUTTON, 'Lưu mới');
      saveAsButton.onclick = () => saveAs();
      recPick.onchange = () => markDirty();
      // * = editor differs from the selected recording.
      const dirtyMark = el('span', 'width:7px;flex:none;color:#fb3;');
      dirtyMark.title = 'Editor khác bản ghi đang chọn (chưa lưu)';
      const recRow = el('div', 'display:flex;gap:4px;align-items:center;');
      recRow.append(el('span', '', 'bản ghi'), recPick, dirtyMark, loadButton, saveButton, saveAsButton,
        dropButton);

      // Moves recordings + boss links to another browser (Zen -> iPhone).
      const backupFile = el('input');
      backupFile.type = 'file';
      backupFile.accept = '.json,application/json';
      backupFile.style.display = 'none';
      backupFile.onchange = async () => {
        const picked = backupFile.files?.[0];
        backupFile.value = '';
        if (picked) restoreBackup(await picked.text());
      };
      const backupButton = el('button', BUTTON, 'Backup');
      backupButton.onclick = () => {
        download(backupText(), `kamihime-backup-${new Date().toISOString().slice(0, 10)}.json`);
        logLine(`backup ${backupSummary()}`);
      };
      const copyBackupButton = el('button', BUTTON, 'Copy');
      copyBackupButton.onclick = async () => {
        const ok = await copyText(backupText());
        logLine(ok ? `copy backup ${backupSummary()}` : 'copy backup thất bại');
      };
      const restoreButton = el('button', BUTTON, 'Restore');
      restoreButton.onclick = () => backupFile.click();
      const pasteButton = el('button', BUTTON, 'Paste');
      pasteButton.onclick = () => {
        const text = window.prompt('Dán nội dung backup:');
        if (text) restoreBackup(text);
      };
      const backupRow = el('div', 'display:flex;gap:4px;align-items:center;');
      backupRow.append(el('span', 'flex:1;', 'sao lưu'), backupButton, copyBackupButton,
        restoreButton, pasteButton, backupFile);

      const lineInput = el('input', `${FIELD}width:44px;`);
      lineInput.type = 'number';
      lineInput.min = '1';
      const resumeButton = el('button', BUTTON, 'Resume');
      resumeButton.onclick = () => scriptRun(Math.max(0, (Number(lineInput.value) || 1) - 1));
      const restartButton = el('button', BUTTON, 'Từ đầu');
      restartButton.onclick = () => scriptRestart();
      const stopButton = el('button', BUTTON, 'Stop');
      stopButton.onclick = () => scriptStop();
      const autoStartButton = el('button', BUTTON, 'Auto start');
      autoStartButton.title = 'Tắt: vào trận ở Script mode thì chờ Resume / Từ đầu'
        + ' (host / leech vẫn tự chạy)';
      autoStartButton.onclick = () => {
        control.autoStart = !control.autoStart;
        store.set('khAbility.autoStart', control.autoStart ? '1' : '0');
        logLine(`auto start ${control.autoStart ? 'bật' : 'tắt'}`);
        refresh();
      };
      const errorAutoButton = el('button', BUTTON, 'Lỗi → Auto');
      errorAutoButton.title = 'Bật: script gặp lỗi (dòng sai, request lỗi, chết / đổi người, hết script)'
        + ' thì Auto đánh nốt trận thay vì pause';
      errorAutoButton.onclick = () => {
        control.errorAuto = !control.errorAuto;
        store.set('khAbility.errorAuto', control.errorAuto ? '1' : '0');
        logLine(`lỗi → auto ${control.errorAuto ? 'bật' : 'tắt'}`);
        refresh();
      };
      const runRow = el('div', 'display:flex;gap:4px;align-items:center;');
      runRow.append(el('span', '', 'dòng'), lineInput, resumeButton, restartButton, stopButton);
      const optionRow = el('div', 'display:flex;gap:4px;align-items:center;');
      optionRow.append(autoStartButton, errorAutoButton, el('span', 'flex:1;'), importButton, exportButton,
        file);

      const statusEl = el('div', 'min-height:15px;white-space:pre-wrap;');
      scriptBox.append(editorWrap, runRow, optionRow, recRow, statusEl);

      // Badges: boss, party, script, where the script came from.
      const bossRow = el('div', 'display:none;flex-wrap:wrap;gap:4px;align-items:center;padding:3px 6px;'
        + 'border-bottom:1px solid #444;');

      // Settings popup body; toggleSettings puts it in its own window.
      const settingsPane = el('div', 'flex:1;min-height:0;display:flex;flex-direction:column;gap:6px;'
        + 'overflow:auto;padding:4px 6px;');
      const targetButtons = {};
      const targetRow = el('div', 'display:flex;gap:4px;align-items:center;');
      targetRow.title = 'Mục tiêu khi đánh/skill: Game = theo game, Nhỏ = máu tối đa thấp nhất trước, '
        + 'Boss = máu tối đa cao nhất trước';
      targetRow.append(el('span', 'flex:1;', 'mục tiêu'));
      [['game', 'Game'], ['small', 'Nhỏ'], ['big', 'Boss']].forEach(([mode, text]) => {
        const button = el('button', BUTTON, text);
        button.onclick = () => {
          CONFIG.targetMode = mode;
          store.set('khAbility.targetMode', mode);
          refresh();
        };
        targetButtons[mode] = button;
        targetRow.append(button);
      });
      const mapHead = el('div', 'display:flex;gap:4px;align-items:center;border-top:1px solid #444;'
        + 'padding-top:6px;');
      mapHead.append(el('span', 'flex:1;', 'script map'));
      [['party', 'Party'], ['boss', 'Boss']].forEach(([name, text]) => {
        const button = el('button', BUTTON, text);
        button.onclick = () => {
          mapTab = name;
          mapMsg.textContent = '';
          renderMap();
        };
        mapTabs[name] = button;
        mapHead.append(button);
      });
      mapBody = el('div', 'display:flex;flex-direction:column;gap:3px;');
      const mapFoot = el('div', '');
      mapFoot.append(mapMsg, el('div', 'color:#888;',
        'thứ tự: boss (đúng party) > per-raid > party; đổi xong trận sau tự load'));
      backupRow.style.borderTop = '1px solid #444';
      backupRow.style.paddingTop = '6px';
      settingsPane.append(targetRow, mapHead, mapBody, mapFoot, backupRow);

      const pre = 'margin:0;padding:4px 6px;white-space:pre-wrap;overflow:auto;';
      const partyEl = el('pre', `${pre}border-bottom:1px solid #444;max-height:35vh;`
        + (CONFIG.overlayParty ? '' : 'display:none;'));
      const logEl = el('pre', `${pre}flex:1;min-height:60px;max-height:25vh;color:#9cf;`);
      setLogText(logEl, lines.join('\n'));

      const forceBurstButton = el('button', `${BUTTON}margin-left:auto;`, 'Force burst');
      forceBurstButton.title = 'Bật: luôn bật Burst khi đánh (kể cả game đang tắt). Tắt: theo nút Burst của game.';
      forceBurstButton.onclick = () => {
        CONFIG.forceBurst = !CONFIG.forceBurst;
        store.set('khAbility.forceBurst', CONFIG.forceBurst ? '1' : '0');
        refresh();
      };
      // Tabs: Ability and Quest loop; the dot is the loop's status.
      const abilityPane = el('div', 'display:flex;flex-direction:column;min-height:0;');
      abilityPane.append(bossRow, scriptBox, partyEl, logEl);
      const loopPane = el('div', 'display:flex;flex-direction:column;min-height:0;');
      const tabRow = el('div', 'display:flex;gap:4px;padding:3px 6px;border-bottom:1px solid #444;');
      const tabButtons = {
        ability: el('button', BUTTON, 'Ability'),
        loop: el('button', `${BUTTON}display:flex;gap:5px;align-items:center;`)
      };
      const loopDot = el('span', 'width:7px;height:7px;border-radius:50%;background:#555;');
      tabButtons.loop.append(loopDot, el('span', '', 'Quest loop'));
      Object.entries(tabButtons).forEach(([tab, button]) => {
        button.onclick = () => {
          store.set(TAB_KEY, tab);
          refresh();
        };
        tabRow.append(button);
      });
      tabRow.append(forceBurstButton);
      body.append(tabRow, abilityPane, loopPane);
      root.append(head, body);
      document.body.appendChild(root);
      ui = {
        head, stateDot, recButton, modeButtons, scriptBox, editor, gutter, dirtyMark, lineInput, recPick,
        statusEl, partyEl, logEl, autoStartButton, errorAutoButton, bossRow, settingsPane, targetButtons,
        forceBurstButton,
        tabButtons, abilityPane, loopPane, loopDot
      };
      loopHooks.mount?.(loopPane, loopDot);
      fillRecordings();
      renderGutter();
      const saved = (() => {
        try { return JSON.parse(store.get(PANEL_POS_KEY, 'null')); } catch (_) { return null; }
      })();
      if (Number.isFinite(saved?.left) && (saved.bottom || Number.isFinite(saved.top))) {
        place(saved.left, saved.bottom ? Infinity : saved.top);
      }
      new ResizeObserver(refit).observe(root);
    };

    // Kept across loads and fully on screen. Touching the bottom edge pins the panel
    // there, so expanding it opens upwards instead of running off the frame.
    const PANEL_POS_KEY = 'khAbility.panelPos';
    const TAB_KEY = 'khAbility.tab';

    // Settings popup: moved by its header, sized by the corner grip (CSS
    // resize does nothing on iOS Safari). Kept across loads (old Map popup key).
    const SETTINGS_POS_KEY = 'khAbility.mapPos';
    let settingsRoot = null;
    const placeSettings = (left, top, width, height) => {
      const w = Math.min(Math.max(280, width), window.innerWidth);
      Object.assign(settingsRoot.style, {
        width: `${w}px`,
        left: `${Math.min(Math.max(0, left), Math.max(0, window.innerWidth - w))}px`,
        top: `${Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 40))}px`
      });
      if (height != null) {
        const h = Math.min(Math.max(120, height), window.innerHeight);
        Object.assign(settingsRoot.style, { height: `${h}px`, maxHeight: 'none' });
      }
    };
    const saveSettingsPos = () => {
      const box = settingsRoot.getBoundingClientRect();
      store.set(SETTINGS_POS_KEY, JSON.stringify({
        left: box.left, top: box.top, width: box.width,
        height: settingsRoot.style.height ? box.height : null
      }));
    };
    const dragBy = (handle, onMove) => {
      handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || event.target.closest('button')) return;
        event.preventDefault();
        event.stopPropagation();
        const box = settingsRoot.getBoundingClientRect();
        const x0 = event.clientX;
        const y0 = event.clientY;
        handle.setPointerCapture(event.pointerId);
        const move = (e) => onMove(box, e.clientX - x0, e.clientY - y0);
        const up = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
          saveSettingsPos();
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    };
    function toggleSettings() {
      if (settingsRoot) {
        settingsRoot.remove();
        settingsRoot = null;
        return;
      }
      if (!ensure()) return;
      settingsRoot = el('div', 'position:fixed;z-index:2147483647;max-height:90vh;display:flex;'
        + 'flex-direction:column;background:rgba(0,0,0,.94);color:#ddd;'
        + 'font:11px/1.35 Consolas,monospace;border:1px solid #555;border-radius:4px;');
      ['keydown', 'keyup', 'keypress'].forEach((type) =>
        settingsRoot.addEventListener(type, (event) => event.stopPropagation()));
      const head = el('div', 'display:flex;gap:4px;align-items:center;padding:3px 6px;background:#222;'
        + 'cursor:move;user-select:none;touch-action:none;');
      head.title = 'Kéo để di chuyển';
      dragBy(head, (box, dx, dy) => placeSettings(box.left + dx, box.top + dy, box.width));
      const back = el('button', BUTTON, '← Quay lại');
      back.onclick = () => toggleSettings();
      head.append(back, el('span', 'flex:1;', 'Cài đặt'));
      const grip = el('div', 'position:absolute;right:0;bottom:0;width:14px;height:14px;'
        + 'cursor:nwse-resize;touch-action:none;background:linear-gradient(135deg,transparent 55%,#888 55%);');
      grip.title = 'Kéo để đổi cỡ';
      dragBy(grip, (box, dx, dy) => placeSettings(box.left, box.top, box.width + dx, box.height + dy));
      settingsRoot.append(head, ui.settingsPane, grip);
      document.body.appendChild(settingsRoot);
      const saved = (() => {
        try { return JSON.parse(store.get(SETTINGS_POS_KEY, 'null')); } catch (_) { return null; }
      })();
      if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top) && Number.isFinite(saved?.width)) {
        placeSettings(saved.left, saved.top, saved.width, Number.isFinite(saved.height) ? saved.height : null);
      } else {
        const width = Math.min(520, window.innerWidth * 0.96);
        placeSettings((window.innerWidth - width) / 2, window.innerHeight * 0.06, width);
      }
      mapMsg.textContent = '';
      renderMap();
      refresh();
    }
    let placed = false;
    let pinned = false;
    const place = (left, top) => {
      if (!root || !ui) return;
      const x = Math.min(Math.max(0, left), Math.max(0, window.innerWidth - root.offsetWidth));
      placed = true;
      pinned = top >= window.innerHeight - root.offsetHeight;
      Object.assign(root.style, pinned
        ? { left: `${x}px`, top: 'auto', right: 'auto', bottom: '0px' }
        : { left: `${x}px`, top: `${Math.max(0, top)}px`, right: 'auto', bottom: 'auto' });
    };
    const savePlace = () => {
      if (!root || !placed) return;
      const box = root.getBoundingClientRect();
      store.set(PANEL_POS_KEY, JSON.stringify(
        pinned ? { left: box.left, bottom: true } : { left: box.left, top: box.top }));
    };
    const resetPlace = () => {
      if (!root) return;
      placed = false;
      pinned = false;
      Object.assign(root.style, { left: 'auto', top: '8px', right: '8px', bottom: 'auto' });
      try { localStorage.removeItem(PANEL_POS_KEY); } catch (_) {}
    };
    // Collapse, expand, tab switches and a growing log all land here.
    const refit = () => {
      if (!root) return;
      const box = root.getBoundingClientRect();
      if (placed || box.bottom > window.innerHeight) place(box.left, pinned ? Infinity : box.top);
    };
    window.addEventListener('resize', refit);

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
      markDirty();
    }

    function markDirty() {
      if (!ui) return;
      const picked = loadRecordings()[ui.recPick.value];
      ui.dirtyMark.textContent = picked && picked.text !== ui.editor.value ? '*' : '';
    }

    // Line numbers; green = next line (control.pointer), red = line paused on an error.
    function renderGutter() {
      if (!ui) return;
      const count = Math.max(1, ui.editor.value.split('\n').length);
      const rows = ui.gutter.children;
      while (rows.length < count) {
        ui.gutter.append(el('div', `padding:0 4px;height:${LINE_PX}px;`, String(rows.length + 1)));
      }
      while (rows.length > count) ui.gutter.lastChild.remove();
      const bad = control.paused && !control.paused.waiting ? control.paused.index : -1;
      for (let i = 0; i < count; i += 1) {
        const mark = i === bad ? ['#f77', '#4a1f1f'] : i === control.pointer ? ['#9f9', '#1f3a26'] : ['', ''];
        rows[i].style.color = mark[0];
        rows[i].style.background = mark[1];
      }
      ui.gutter.scrollTop = ui.editor.scrollTop;
    }

    // Merge: entries from the backup replace same-id ones, the rest stay.
    function restoreBackup(text) {
      let data = null;
      try { data = JSON.parse(text); } catch (_) { /* reported below */ }
      const isMap = (value) => value && typeof value === 'object' && !Array.isArray(value);
      if (data?.kind !== BACKUP_KIND || !isMap(data.recordings) || !isMap(data.bossScripts)) {
        logLine('restore: không phải file backup');
        return;
      }
      // partyScripts: version 2 on.
      const partyIn = isMap(data.partyScripts) ? data.partyScripts : {};
      const recordings = { ...loadRecordings(), ...data.recordings };
      const bossScripts = { ...loadBossScripts(), ...data.bossScripts };
      if (!saveRecordings(recordings)) {
        logLine('restore: không lưu được (localStorage đầy?)');
        return;
      }
      saveBossScripts(bossScripts);
      savePartyScripts({ ...loadPartyScripts(), ...partyIn });
      fillRecordings();
      renderMap();
      logLine(`restore ${Object.keys(data.recordings).length} script, `
        + `${Object.keys(data.bossScripts).length} boss, ${Object.keys(partyIn).length} party`
        + ` (từ ${String(data.at || '?').slice(0, 10)})`);
    }

    // Script map (settings view): script per party and per boss, saved on
    // every change and read at the next engage. A key is fixed once added
    // (delete + add to rename).
    let mapBody = null;
    let mapTab = 'party';
    let mapContext = null;
    const mapTabs = {};
    const mapMsg = el('div', 'min-height:15px;color:#f77;');
    const option = (select, value, text) => {
      const node = el('option', '', text);
      node.value = value;
      select.append(node);
    };
    const scriptSelect = (value, recordings) => {
      const select = el('select', `${FIELD}flex:1;min-width:0;`);
      option(select, 'auto', 'Auto');
      Object.entries(recordings)
        .sort(([, a], [, b]) => String(a.name || '').localeCompare(String(b.name || '')))
        .forEach(([id, entry]) => option(select, id, entry.name || id));
      const gone = value != null && value !== 'auto' && !recordings[value];
      if (gone) option(select, value, '(đã xóa)');
      select.value = value ?? 'auto';
      if (gone) select.style.color = '#f77';
      return select;
    };
    const partyInput = (value, placeholder) => {
      const input = el('input', `${FIELD}width:40px;flex:none;`);
      input.placeholder = placeholder;
      input.value = value || '';
      return input;
    };
    // -> 'A9', '' for an empty field, or null (and a message) for a bad one.
    const readParty = (input) => {
      const text = input.value.trim().toUpperCase();
      const m = text.match(/^([A-G])(\d{1,2})$/);
      const label = m ? `${m[1]}${Number(m[2])}` : null;
      const ok = !text || PARTY_LABELS.includes(label);
      input.style.borderColor = ok ? '' : '#f77';
      if (!ok) mapMsg.textContent = `party "${input.value.trim()}" không hợp lệ (A1-G12)`;
      return ok ? (label || '') : null;
    };
    const keyCell = (text, here, width) => {
      const cell = el('span', `${width};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`
        + (here ? 'color:#9f9;' : ''), `${here ? '▶ ' : ''}${text}`);
      cell.title = text;
      return cell;
    };
    const mapRow = () => el('div', 'display:flex;gap:4px;align-items:center;');
    const removeButton = (onclick) => {
      const button = el('button', BUTTON, '✕');
      button.onclick = onclick;
      return button;
    };
    const addButton = (onclick) => {
      const button = el('button', BUTTON, '+');
      button.onclick = onclick;
      return button;
    };

    const partyMapRows = (recordings) => {
      const all = loadPartyScripts();
      const rows = Object.keys(all)
        .sort((a, b) => PARTY_LABELS.indexOf(a) - PARTY_LABELS.indexOf(b))
        .map((key) => {
          const row = mapRow();
          const value = scriptSelect(all[key].recId, recordings);
          value.onchange = () => {
            const map = loadPartyScripts();
            if (!map[key]) { renderMap(); return; }
            map[key] = { ...map[key], recId: value.value, at: Date.now() };
            savePartyScripts(map);
            renderMap();
          };
          row.append(keyCell(key, key === bossLink.party, 'width:48px;flex:none'), value,
            removeButton(() => {
              const map = loadPartyScripts();
              delete map[key];
              savePartyScripts(map);
              renderMap();
            }));
          return row;
        });
      const add = mapRow();
      const key = partyInput(bossLink.party, 'A9');
      const value = scriptSelect('auto', recordings);
      add.append(key, value, addButton(() => {
        const label = readParty(key);
        if (label == null) return;
        if (!label) { mapMsg.textContent = 'nhập party (A1-G12)'; return; }
        const map = loadPartyScripts();
        if (map[label]) { mapMsg.textContent = `${label} đã có, sửa value ở trên`; return; }
        map[label] = { recId: value.value, at: Date.now() };
        savePartyScripts(map);
        renderMap();
      }));
      return [...rows, el('div', 'border-top:1px solid #444;margin:2px 0;'), add];
    };

    const bossMapRows = (recordings) => {
      const all = loadBossScripts();
      const edit = (key, patch) => {
        const map = loadBossScripts();
        if (!map[key]) { renderMap(); return; }
        map[key] = { ...map[key], ...patch, at: Date.now() };
        saveBossScripts(map);
        refresh();
        renderMap();
      };
      const rows = Object.keys(all).sort().map((key) => {
        const entry = all[key];
        const row = mapRow();
        const value = scriptSelect(entry.recId, recordings);
        value.onchange = () => edit(key, { recId: value.value });
        const party = partyInput(entry.party, '—');
        party.onchange = () => {
          const label = readParty(party);
          if (label != null) edit(key, { party: label || null });
        };
        row.append(keyCell(key, key === bossLink.key, 'flex:1.3;min-width:0'), value, party, removeButton(() => {
          const map = loadBossScripts();
          delete map[key];
          saveBossScripts(map);
          refresh();
          renderMap();
        }));
        return row;
      });
      const add = mapRow();
      const key = el('input', `${FIELD}flex:1.3;min-width:0;`);
      key.placeholder = 'Tên Lv120';
      key.value = bossLink.key || '';
      const current = el('button', BUTTON, 'hiện tại');
      current.onclick = () => { key.value = bossLink.key || ''; };
      const value = scriptSelect('auto', recordings);
      const party = partyInput('', '—');
      add.append(key, current, value, party, addButton(() => {
        const name = key.value.trim();
        const label = readParty(party);
        const map = loadBossScripts();
        if (label == null) return;
        if (!name) { mapMsg.textContent = 'nhập tên boss (Tên Lv120)'; return; }
        if (map[name]) { mapMsg.textContent = `${name} đã có, sửa value ở trên`; return; }
        map[name] = { recId: value.value, party: label || null, at: Date.now() };
        saveBossScripts(map);
        refresh();
        renderMap();
      }));
      return [...rows, el('div', 'border-top:1px solid #444;margin:2px 0;'), add];
    };

    function renderMap() {
      if (!mapBody) return;
      Object.entries(mapTabs).forEach(([name, button]) => {
        button.style.background = name === mapTab ? '#2a6' : '#444';
      });
      const recordings = loadRecordings();
      mapBody.replaceChildren(...(mapTab === 'party' ? partyMapRows(recordings) : bossMapRows(recordings)));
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
      const tab = store.get(TAB_KEY) === 'loop' ? 'loop' : 'ability';
      Object.entries(ui.tabButtons).forEach(([name, button]) => {
        button.style.background = name === tab ? '#2a6' : '#444';
      });
      ui.abilityPane.style.display = tab === 'ability' ? 'flex' : 'none';
      ui.loopPane.style.display = tab === 'loop' ? 'flex' : 'none';
      ui.scriptBox.style.display = control.mode === 'script' ? 'flex' : 'none';
      ui.bossRow.style.display = bossLink.key || bossLink.party ? 'flex' : 'none';
      const source = { boss: 'map', raid: 'per-raid', party: `party ${bossLink.party}` }[
        bossLink.bound?.source];
      const badge = (text, background) => {
        const node = el('span', `padding:0 5px;border-radius:3px;background:${background};max-width:100%;`
          + 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', text);
        node.title = text;
        return node;
      };
      ui.bossRow.replaceChildren(...[
        badge(bossLink.key ?? '?', '#2d3550'),
        bossLink.party && badge(bossLink.party, '#3d3550'),
        badge(`→ ${bossLink.recName ?? 'chưa có script'}`, bossLink.recName ? '#1f4a2c' : '#4a3a1f'),
        source && badge(source, '#333')
      ].filter(Boolean));
      const context = `${bossLink.key}|${bossLink.party}`;
      if (context !== mapContext) {
        mapContext = context;
        if (settingsRoot && !settingsRoot.contains(document.activeElement)) renderMap();
      }
      Object.entries(ui.targetButtons).forEach(([mode, button]) => {
        button.style.background = CONFIG.targetMode === mode ? '#2a6' : '#444';
      });
      // Grey idle, green running, yellow waiting for Resume, red paused on an error.
      const [dot, dotTitle] = control.paused
        ? (control.paused.waiting ? ['#db3', 'chờ Resume / Từ đầu'] : ['#e44', 'pause do lỗi'])
        : control.active ? ['#2c6', 'script đang chạy'] : ['#555', 'không chạy script'];
      ui.stateDot.style.background = dot;
      ui.stateDot.title = dotTitle;
      renderGutter();
      ui.autoStartButton.style.background = control.autoStart ? '#2a6' : '#444';
      ui.errorAutoButton.style.background = control.errorAuto ? '#2a6' : '#444';
      if (ui.forceBurstButton) ui.forceBurstButton.style.background = CONFIG.forceBurst ? '#2a6' : '#444';
      if (document.activeElement !== ui.lineInput) ui.lineInput.value = String(control.pointer + 1);
      ui.statusEl.textContent = status.text;
      ui.statusEl.style.color = status.error ? '#f77' : '#9f9';
    };

    const ensure = () => {
      if (!CONFIG.overlay || !document.body) return false;
      if (!root || !document.body.contains(root)) { build(); refresh(); }
      return true;
    };

    const selectLine = (index) => {
      if (!ensure()) return;
      const all = ui.editor.value.split('\n');
      const start = all.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
      ui.editor.focus();
      ui.editor.setSelectionRange(start, start + (all[index] || '').length);
      ui.editor.scrollTop = Math.max(0, (index - 3) * LINE_PX);
    };

    return {
      ensure, refresh, selectLine, recordings: fillRecordings, map: toggleSettings,
      // Selects the recording holding this text, so the * mark stays honest.
      editorText(text) {
        if (!ui) return;
        ui.editor.value = text;
        const all = loadRecordings();
        const id = Object.keys(all).find((key) => key !== DRAFT_ID && all[key].text === text);
        if (id) ui.recPick.value = id;
        renderGutter();
        markDirty();
      },
      // For a panel built before the quest loop section registered its mount.
      mountLoop() { if (ui) loopHooks.mount?.(ui.loopPane, ui.loopDot); },
      status(text, error = false) {
        status.text = text;
        status.error = error;
        if (ensure()) refresh();
      },
      party(text) { if (CONFIG.overlayParty && ensure()) ui.partyEl.textContent = text; },
      clearLog() {
        lines.length = 0;
        if (ui) ui.logEl.textContent = '';
      },
      log(text) {
        lines.push(text);
        if (lines.length > CONFIG.overlayLogLines) lines.shift();
        if (!ensure()) return;
        setLogText(ui.logEl, lines.join('\n'));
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
    overlay.refresh();
  };

  // A run in flight aborts via stale(); clearing the token re-enters the battle
  // in the new mode. persist:false is the recorder's temporary Off.
  const setMode = (mode, { persist = true } = {}) => {
    // The quest loop fights in Auto only; Stop it to change mode.
    if (mode !== 'auto' && loopHooks.running()) {
      logLine(`quest loop đang chạy (chỉ Auto): Stop loop trước khi chọn ${mode}`);
      return;
    }
    // A mode picked by hand during a story stays after it.
    if (persist) story.prevMode = null;
    // Picking a mode by hand ends a recording, or the bot's own requests would
    // be recorded as taps.
    if (persist && rec.armed) {
      stopRecording('stopped');
      self.lastSceneToken = null;
    }
    // A mode picked by hand stays after a boss script's battle.
    if (persist && bossLink.bound) {
      bossLink.bound.prevMode = null;
      store.set('khAbility.mode', mode);
    }
    if (control.mode === mode) return;
    control.mode = mode;
    self.mode = mode;
    if (persist) store.set('khAbility.mode', mode);
    control.handedOff = null;
    control.handBack = null;
    control.restart = false;
    if (control.waiter) release('stop');
    self.lastSceneToken = null;
    if (mode === 'off') self.status = 'off';
    overlay.status(mode === 'off' ? 'off: đánh tay' : '');
    logLine(`mode -> ${mode}`);
  };
  // Exposed for companion scripts (e.g. Story Runner) to toggle temporary Off.
  self.setMode = (mode, opts) => { if (MODES.includes(mode)) setMode(mode, opts); };

  // Off while a story plays (temporary, not saved), the previous mode back once
  // the router leaves it. The quest loop's own story quests are left alone.
  const followStory = () => {
    const on = hasGame() && onStoryRoute();
    if (on === story.on) return;
    story.on = on;
    if (on) {
      if (control.mode === 'off' || loopHooks.running()) return;
      story.prevMode = control.mode;
      setMode('off', { persist: false });
      overlay.status('off: story');
      logLine(`story: off (sau story về ${story.prevMode})`);
    } else if (story.prevMode) {
      const prev = story.prevMode;
      story.prevMode = null;
      if (control.mode === 'off') setMode(prev, { persist: false });
    }
  };

  // A paused run continues in place; anything else re-enters on the next poll.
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
    control.handedOff = null;
    control.handBack = null;
    overlay.status(`▶ từ L${index + 1}`);
    if (control.waiter) release('resume');
    else self.lastSceneToken = null;
  };

  // Từ đầu: drop whatever the run is doing (sending, paused, handed to Auto)
  // and re-enter on L1 with an empty log and the party check.
  const scriptRestart = () => {
    if (control.mode !== 'script') return;
    const bad = firstScriptError();
    if (bad) {
      overlay.status(`✗ L${bad.index + 1}: ${bad.message}`, true);
      overlay.selectLine(bad.index);
      return;
    }
    control.gen += 1;
    control.restart = true;
    control.pointer = 0;
    control.handedOff = null;
    control.handBack = null;
    control.stopRequested = false;
    overlay.clearLog();
    overlay.status('▶ từ L1');
    if (control.waiter) release('stale');
    self.lastSceneToken = null;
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

  const showParty = async () => {
    const scene = activeScene();
    if (!scene) return { skipped: 'no-scene' };
    const state = unwrap(await new kh.Api.InABattles().getStart(scene.getQuestType()));
    overlay.party(partyText(state));
    console.table(partyRows(state));
    return describeParty(state);
  };

  // Scenes keep every popup built and hidden: visible only if the whole
  // ancestor chain is.
  const visibleChain = (node) => {
    for (let n = node; n; n = n.getParent?.()) {
      if (n.isVisible && !n.isVisible()) return false;
    }
    return true;
  };

  // extractCurrentTouchEvent is the game's helper; the fallbacks cover buttons
  // with a null _touchEventCallback.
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

  // `accept` drops buttons already pressed their fill.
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

  // Debug: every visible button, allow-listed or not.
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

  // The quest result screen (q_003_1, btn_back_top + btn_retry) still answers
  // getBattleId() and keeps the #!battle hash (recorded live).
  const onResultScreen = () =>
    screenButtons().some((name) => name === 'btn_back_top' || name === 'btn_retry');
  const battleGone = () => !activeScene() || onResultScreen();

  const isRaid = (questType) => /raid/i.test(String(questType));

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

  // Drops targets not currently usable; server cooldown 5 min per target.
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
    // The game's own object keeps the in-game popup in sync.
    let helpStatus = null;
    try { helpStatus = kh.createInstance('raidHelpRequestStatus'); } catch (_) {}
    const response = (helpStatus && helpStatus.requestHelp)
      ? await helpStatus.requestHelp(all, friends, union)
      : await api.postHelpRequest(all, friends, union, questType);
    return { sent: { all, friends, union }, result: unwrap(response) };
  };

  // False if the scene went away (left, result screen) or time ran out.
  const waitRebuilt = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (battleGone()) return false;
      if (engageable(activeScene())) return true;
      await sleep(500);
    }
    return false;
  };

  // Walk out through the client's end sequence: kh.NextButton press,
  // endBattle() once if stuck, then the reward popups until the scene is gone.
  // `rebuilt`: second pass after a stuck-exit reload, no reload again.
  const exitBattle = async ({ rebuilt = false } = {}) => {
    const out = { pressed: [], left: false };
    const questType = activeScene()?.getQuestType?.();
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
    // Every press capped, per button and in total: a stuck screen once had one
    // button pressed 43 times.
    while (Date.now() < deadline && out.pressed.length < CONFIG.maxExitPresses) {
      // The result screen is the hoster's / quest loop's to leave; a tap or
      // reload there aims at a battle no longer drawn.
      if (battleGone()) { out.left = true; break; }
      const hit = pressAdvance((name) => (used.get(name) || 0) < CONFIG.maxPressesPerButton);
      if (hit) {
        used.set(hit, (used.get(hit) || 0) + 1);
        out.pressed.push(hit);
        misses = 0;
      } else {
        misses += 1;
        // Nothing to press: log what is on screen once, then try endBattle()
        // and a tap.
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
    out.left = out.left || battleGone();
    // Reload only while a raid scene is really up: off one, reloadBattle throws
    // in the client (_adviceBalloonController null). A finished raid rebuilds
    // onto its end screen, so walk that out once more.
    if (!out.left && !rebuilt && CONFIG.reloadOnStuckExit && isRaid(questType)) {
      try { doReload(); out.reloaded = true; } catch (error) { out.reloadError = String(error); }
      if (out.reloaded) {
        await waitRebuilt(CONFIG.holdRebuildWaitMs);
        if (battleGone()) out.left = true;
        else {
          out.again = await exitBattle({ rebuilt: true });
          out.left = out.again.left;
        }
      }
    }
    return out;
  };

  // has_own_unverified / help_unverified_count: how the client learns a raid
  // ended while its player wasn't acting.
  const questInfo = async () => {
    try {
      const http = kh.createInstance('apiABattles')._http;
      return unwrap(await http.get({ url: '/a_quest_info' }));
    } catch (_) { return null; }
  };

  // Last item response, whoever sent it (player or script). A hold wakes on it:
  // an Elixir revives a wiped party.
  const itemWatch = { at: 0 };
  let itemWatchInstalled = false;
  const installItemWatch = () => {
    if (itemWatchInstalled) return;
    const proto = hasGame() ? kh.Api?.InABattles?.prototype : null;
    if (!proto || typeof proto.postUseItem !== 'function') return;
    itemWatchInstalled = true;
    if (proto.__khItemWatch) return;
    proto.__khItemWatch = true;
    const original = proto.postUseItem;
    proto.postUseItem = function (...args) {
      const promise = original.apply(this, args);
      onResponse(promise, () => { itemWatch.at = Date.now(); });
      return promise;
    };
  };

  const partyWiped = (state) => {
    const members = state?.status?.party_members || [];
    return members.length > 0 && members.every((member) => Number(member.hp || 0) <= 0);
  };

  // A dead enemy's slot comes back as {} or [], not hp 0 (the client's
  // _checkEnemiesDownConditions). A finished raid's /start also reports the
  // party at full HP, so 'revived' is only read with an enemy still up and
  // after the unverified check.
  const enemyDown = (e) => e == null || typeof e !== 'object' || !Object.keys(e).length
    || (e.hp != null && Number(e.hp) <= 0);

  // Client: getBattleResult(id, questType) = Monitor.checkPath(15) + POST
  // /a_battles/:id/result; the result scene waits on it (~1 s). The hooked call
  // for a prefetched id returns the early request's own object, once. State on
  // window: a second copy of this script must hand out the first one's request,
  // or the server sees a second claim.
  const resultPrefetch = (window.__khResultPrefetch ||= { battleId: null, promise: null, at: 0 });
  let resultHookInstalled = false;
  const installResultHook = () => {
    if (resultHookInstalled) return true;
    let proto = null;
    try { proto = Object.getPrototypeOf(kh.createInstance('apiABattles')); } catch (_) {}
    if (!proto || typeof proto.getBattleResult !== 'function') return false;
    resultHookInstalled = true;
    if (proto.__khResultHook) return true;
    proto.__khResultHook = true;
    const original = proto.getBattleResult;
    proto.getBattleResult = function (battleId, ...rest) {
      const early = resultPrefetch.promise;
      if (!early || String(resultPrefetch.battleId) !== String(battleId)
        || Date.now() - resultPrefetch.at > CONFIG.prefetchResultTtlMs) {
        return original.call(this, battleId, ...rest);
      }
      resultPrefetch.promise = null;
      try { kh.createInstance('Monitor').checkPath(15); } catch (_) {}
      console.info('[Kamihime] result scene took the early /result of battle', battleId,
        `(${Date.now() - resultPrefetch.at} ms after it was sent)`);
      return early;
    };
    return true;
  };

  // Once per battle. A stage clear read without stage info shows the next
  // stage's enemies alive, so all enemies down is required.
  const prefetchResult = (battleId, questType, state) => {
    if (!CONFIG.prefetchResult || String(resultPrefetch.battleId) === String(battleId)) return;
    const enemies = Array.isArray(state?.enemy) ? state.enemy : [];
    if (!enemies.length || !enemies.every(enemyDown) || onResultRoute()) return;
    if (!installResultHook()) return;
    let promise = null;
    try {
      promise = kh.createInstance('apiABattles')._http.post(
        { url: `/a_battles/${battleId}/result`, json: { quest_type: questType } });
    } catch (_) {}
    if (!promise || typeof promise.then !== 'function') return;
    Object.assign(resultPrefetch, { battleId, promise, at: Date.now() });
    // Failed: the client sends its own.
    promise.then(() => {}, () => {
      if (resultPrefetch.promise === promise) resultPrefetch.promise = null;
      logLine(`/result gửi sớm lỗi: để client tự gửi`);
    });
    logLine(`trận ${battleId}: gửi /result sớm`);
  };

  // Has a raid we can't act in ended?
  //   'enemy-dead'     every enemy slot empty or at 0 HP
  //   'result-pending' a new unverified result since the hold began (winner unknown)
  //   'expired'        raid timer ran out
  //   'revived'        our party can act again
  // null while running. watchRevive is off when the hold began on a party not
  // all at 0 HP (defeat by scenario command), or it would bounce straight back.
  const raidVerdict = async (questType, baseline, watchRevive) => {
    if (onResultRoute()) return 'result-screen';
    let fresh = null;
    try { fresh = unwrap(await new kh.Api.InABattles().getStart(questType)); } catch (_) {}
    let revived = false;
    if (fresh) {
      const enemies = Array.isArray(fresh.enemy) ? fresh.enemy : [];
      if (enemies.length && enemies.every(enemyDown)) return 'enemy-dead';
      const secs = Number(fresh.raid_info?.time_left?.seconds ?? fresh.time_left?.seconds);
      if (Number.isFinite(secs) && secs <= 0) return 'expired';
      revived = watchRevive && !partyWiped(fresh) && fresh.can_action !== false
        && enemies.some((e) => !enemyDown(e));
    }
    const info = await questInfo();
    if (info && baseline) {
      if (info.has_own_unverified && !baseline.has_own_unverified) return 'result-pending';
      if (info.in_progress?.is_unverified && !baseline.in_progress?.is_unverified) {
        return 'result-pending';
      }
      if (Number(info.help_unverified_count) > Number(baseline.help_unverified_count)) {
        return 'result-pending';
      }
    }
    return revived ? 'revived' : null;
  };

  // Sit in a wiped raid until it ends. Every holdReloadMs: bail if the scene
  // left, ask if the raid is over, else reload (as the in-game button) and
  // resend the help request when off cooldown. Inside runBattle, so the main
  // loop can't re-engage meanwhile; 'holding' tells the hoster. A mode switch
  // doesn't end it: nothing here acts.
  const holdAfterDefeat = async (battleId, questType, lastSupportAt) => {
    const hold = { since: Date.now(), reloads: 0, checks: 0, supports: 0, over: null };
    self.status = 'holding';
    self.holding = hold;
    const baseline = await questInfo();
    let watchRevive = false;
    try {
      watchRevive = partyWiped(unwrap(await new kh.Api.InABattles().getStart(questType)));
    } catch (_) {}
    const deadline = Date.now() + CONFIG.holdMaxMs;
    let supportAt = lastSupportAt;
    logLine(`party chết: giữ trận ${battleId} tới khi raid kết thúc`);
    overlay.status('party chết: chờ raid kết thúc');
    console.info('[Kamihime] party down in raid', battleId, '- holding until the raid ends');

    // Checked every poll, not once per holdReloadMs: the hoster gives a new
    // battle 45s to be claimed. A reload's rebuild shows no battle scene for a
    // while. Not battleGone(): a wiped raid party's popups may carry btn_retry.
    let goneSince = null;
    const leftBattle = () => {
      const scene = activeScene();
      if (scene && scene.getBattleId() === battleId && !onResultRoute()) {
        goneSince = null;
        return false;
      }
      goneSince = goneSince ?? Date.now();
      const grace = !scene && isRebuilding() ? CONFIG.holdRebuildWaitMs : 3000;
      return Date.now() - goneSince >= grace;
    };
    installItemWatch();
    while (Date.now() < deadline) {
      const waitFrom = Date.now();
      while (Date.now() - waitFrom < CONFIG.holdReloadMs && itemWatch.at < waitFrom
          && !leftBattle()) {
        await sleep(CONFIG.pollMs);
      }
      if (leftBattle()) { hold.over = onResultRoute() ? 'result-screen' : 'left'; break; }
      // After an item, check for a revive whatever the hold began on.
      if (itemWatch.at >= waitFrom) {
        logLine('có item vừa được dùng: kiểm tra team hồi sinh');
        watchRevive = true;
      }
      if (isRebuilding()) continue;
      hold.checks += 1;
      hold.lastCheck = Date.now();
      const verdict = await raidVerdict(questType, baseline, watchRevive);
      if (verdict) { hold.over = verdict; break; }
      if (CONFIG.supportRequestOnDefeat && Date.now() - supportAt >= CONFIG.holdSupportEveryMs) {
        try {
          const sent = await sendSupportRequest();
          if (sent?.sent) { hold.supports += 1; supportAt = Date.now(); }
        } catch (_) { /* cooldown or raid full; try again next round */ }
      }
      try { doReload(); hold.reloads += 1; } catch (e) { hold.reloadError = String(e); }
      await waitRebuilt(CONFIG.holdRebuildWaitMs);
    }
    if (!hold.over) hold.over = 'hold-timeout';
    self.holding = null;
    logLine(`hết giữ trận ${battleId}: ${hold.over} (${hold.reloads} reload)`);
    overlay.status('');
    console.info('[Kamihime] hold over for battle', battleId, hold);
    return hold;
  };

  const HOLD_FINISHED = ['enemy-dead', 'result-pending', 'expired', 'result-screen'];

  // A raid defeat keeps the battle open: rebuild and hold until the raid ends,
  // then walk out. Everything else walks out now. `live` tells the hoster the
  // battle still runs server-side (next/OK would act inside it).
  const finishBattle = async (outcome, questType, battleId) => {
    const out = { outcome, support: null, live: false };
    let supportAt = 0;
    if (outcome === 'defeat' && CONFIG.supportRequestOnDefeat) {
      try { out.support = await sendSupportRequest(); } catch (e) { out.support = { error: String(e) }; }
      if (out.support?.sent) supportAt = Date.now();
    }
    // A won quest goes to q_003 by itself ~0.4 s after the last hit; the flat
    // wait held every loop run's outcome 1.5 s (recorded 2026-12-05).
    const settleUntil = Date.now() + CONFIG.reloadDelayMs;
    while (Date.now() < settleUntil && !(outcome !== 'defeat' && battleGone())) {
      await sleep(100);
    }
    // A defeat is judged on the scene alone: a btn_retry on the wiped party's
    // screen must not skip the hold.
    if (outcome === 'defeat' ? !activeScene() : battleGone()) {
      out.left = 'scene-already-gone';
      return out;
    }
    if (outcome === 'defeat' && isRaid(questType)) {
      try { doReload(); out.reloaded = true; } catch (e) { out.reloadError = String(e); }
      out.live = true;
      if (!CONFIG.holdOnRaidDefeat) return out;
      await waitRebuilt(CONFIG.holdRebuildWaitMs);
      out.hold = await holdAfterDefeat(battleId, questType, supportAt);
      if (!HOLD_FINISHED.includes(out.hold.over)) return out;
      out.live = false;
      // Rebuild so the client draws the end screen, then leave through it.
      if (!battleGone()) {
        try { doReload(); } catch (_) {}
        await waitRebuilt(CONFIG.holdRebuildWaitMs);
      }
      if (CONFIG.exitOnFinish && !battleGone()) out.exit = await exitBattle({ rebuilt: true });
      return out;
    }
    if (CONFIG.exitOnFinish) out.exit = await exitBattle();
    return out;
  };

  const releaseBossScript = () => {
    const bound = bossLink.bound;
    bossLink.bound = null;
    if (bound?.prevMode && control.mode === (bound.mode || 'script')) {
      setMode(bound.prevMode, { persist: false });
    }
  };

  // Bound for the battle, so the mode in use before comes back after it.
  // Loads without asking; unsaved editor text is kept as the DRAFT_ID
  // recording first. Off (hand play) is left alone.
  // source: 'boss' | 'raid' | 'party'.
  const applyPlan = (plan, battleId, token, label, source) => {
    if (control.mode === 'off') return;
    const recordings = loadRecordings();
    const rec = plan.mode === 'script' ? recordings[plan.recId] : null;
    const mode = rec?.text ? 'script' : 'auto';
    if (mode === 'script' && control.text !== rec.text && control.text.trim()
      && !Object.values(recordings).some((r) => r.text === control.text)) {
      recordings[DRAFT_ID] = { name: DRAFT_NAME, recordedAt: Date.now(), endedBy: 'draft', text: control.text };
      const kept = saveRecordings(recordings);
      overlay.recordings();
      logLine(`${label}: script chưa lưu ${kept ? `cất vào "${DRAFT_NAME}"` : 'không cất được'}`);
    }
    bossLink.bound = {
      battleId, mode, prevMode: control.mode === mode ? null : control.mode, source,
      recId: mode === 'script' ? plan.recId : null, name: mode === 'script' ? rec.name : null
    };
    if (control.mode !== mode) {
      setMode(mode, { persist: false });
      self.lastSceneToken = token;
    }
    if (mode === 'script' && control.text !== rec.text) {
      control.text = rec.text;
      store.set('khAbility.script', control.text);
      overlay.editorText(control.text);
      control.pointer = 0;
    }
    const how = { boss: 'map boss', raid: 'per-raid', party: `party ${bossLink.party}` }[source] || source;
    logLine(`${label}: ${how} -> ${mode === 'script' ? `"${rec.name}"` : 'Auto'}`);
  };

  // Once per battle, the first of: the boss's map entry (if its party is
  // the one in use), the hoster's / Leecher's per-raid pick, the party's
  // entry. Load + Resume / Từ đầu in it then
  // stick. Nothing is saved here: entries come from the Map popup only.
  // Returns the state it read.
  const pickBossScript = async (battleId, questType) => {
    // setMode clears the token, which would re-enter this battle after a Stop.
    const token = self.lastSceneToken;
    if (bossLink.bound && bossLink.bound.battleId !== battleId) releaseBossScript();
    self.lastSceneToken = token;
    let state = null;
    try { state = unwrap(await new kh.Api.InABattles().getStart(questType)); } catch (_) { return null; }
    const key = bossKeyOf(state);
    bossLink.key = key;
    bossLink.recName = null;
    bossLink.party = await battlePartyLabel(battleId);
    // The hoster / Leecher learn quest_id -> boss key from this.
    if (key) {
      for (const provider of [window.khHost, window.khRaid]) {
        try { provider?.noteBoss?.(battleId, key); } catch (_) { /* that script's bug */ }
      }
    }
    // No picks while the quest loop runs (Auto only).
    if (loopHooks.running()) { overlay.refresh(); return state; }
    const label = key || `battle ${battleId}`;
    const recordings = loadRecordings();
    const links = loadBossScripts();
    const savedIdOf = (text) => Object.keys(recordings).find((id) => recordings[id].text === text);
    const entry = key ? links[key] : null;
    if (bossLink.bound?.battleId !== battleId) {
      const pick = (() => {
        if (entry) {
          const plan = entryPlan(entry, recordings);
          if (!plan) logLine(`${key}: script trong map bị xóa, bỏ qua`);
          else if (entry.party && entry.party !== bossLink.party) {
            logLine(`${key}: sai party ${bossLink.party ?? '?'}, map cần ${entry.party}`);
          } else return { plan, source: 'boss' };
        }
        const raid = providerPlan(battleId);
        if (raid) return { plan: raid, source: 'raid' };
        const byParty = bossLink.party ? loadPartyScripts()[bossLink.party] : null;
        if (byParty) {
          const plan = entryPlan(byParty, recordings);
          if (plan) return { plan, source: 'party' };
          logLine(`party ${bossLink.party}: script bị xóa, bỏ qua`);
        }
        return null;
      })();
      if (pick) applyPlan(pick.plan, battleId, token, label, pick.source);
    }
    // Hosting cycles elements, so the editor holds some other boss's script: a
    // boss with nothing picked runs Auto.
    if (hostRunning() && control.mode === 'script' && bossLink.bound?.battleId !== battleId) {
      bossLink.bound = { battleId, mode: 'auto', prevMode: 'script', source: 'host' };
      setMode('auto', { persist: false });
      self.lastSceneToken = token;
      logLine(`${label}: chưa có script -> Auto`);
    }
    const bound = bossLink.bound?.battleId === battleId ? bossLink.bound : null;
    if (bound) bossLink.recName = bound.mode === 'script' ? bound.name : 'Auto';
    else if (control.mode === 'script') bossLink.recName = recordings[savedIdOf(control.text)]?.name ?? null;
    overlay.refresh();
    return state;
  };

  const runBattle = async (scene) => {
    const battleId = scene.getBattleId();
    const questType = scene.getQuestType();
    // Any await below may see a reload replace the scene.
    const startedOn = scene.__instanceId;
    const opening = await pickBossScript(battleId, questType);
    const runMode = control.mode;
    const startedGen = control.gen;
    const stale = () => sceneToken() !== startedOn || isRebuilding() || control.mode !== runMode
      || control.gen !== startedGen;
    const api = new kh.Api.InABattles();
    const world = typeof kh.createInstance === 'function' ? kh.createInstance('battleWorld') : null;
    const getState = async () => unwrap(await api.getStart(questType));
    const commandsOf = (body) =>
      (Array.isArray(body?.scenario) ? body.scenario.map((step) => step.cmd) : []);

    // Multi-stage quests keep one battle id; POST /start pulls the next stage
    // (captured: 3x /start on battle 373808346). Stage number and turn counter
    // restart per stage.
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
    // `win` ends every stage, not just the last; re-read to tell which.
    const settleWin = async () => {
      let fresh = null;
      try { fresh = await getState(); } catch (_) { return { done: true, state: null }; }
      const current = stageNo(fresh);
      const max = stageMax(fresh);
      result.lastStage = fresh?.stage ?? null;
      const done = !(current != null && max != null && current < max);
      if (!done) logLine(`stage clear -> stage ${current}/${max}`);
      else prefetchResult(battleId, questType, fresh);
      return { done, state: fresh };
    };

    // can_action false: never captured live, and raids have no stage info, so
    // settleWin alone once walked live battles out. A fresh read decides:
    //   'go'   next stage loaded, or action allowed again
    //   'over' boss dead, timer out, or no enemy to tell by
    //   'wait' refused with the boss alive; ends the run, the main loop re-arms
    const settleCannotAct = async () => {
      const outcome = await settleWin();
      const fresh = outcome.state;
      if (!outcome.done) return { verdict: 'go', state: fresh, stage: true };
      if (!fresh) return { verdict: 'over', state: null };
      const enemies = (fresh.enemy || []).filter((enemy) => enemy && enemy.hp != null);
      const secs = Number(fresh.raid_info?.time_left?.seconds ?? fresh.time_left?.seconds);
      if (!enemies.length || enemies.every((enemy) => Number(enemy.hp) <= 0)
        || (Number.isFinite(secs) && secs <= 0)) {
        return { verdict: 'over', state: fresh };
      }
      if (fresh.can_action !== false) {
        logLine('can_action=false rồi lại true: đánh tiếp');
        return { verdict: 'go', state: fresh };
      }
      logLine('can_action=false, boss còn sống: chờ rồi vào lại trận');
      return { verdict: 'wait', state: fresh };
    };

    // `target` = index into state.enemy = KHEnemyStatusBar.index; getTarget()
    // is the bar showing target_icon, -1 if none. Ranked by hpmax so a boss
    // at low HP doesn't jump ahead of the adds. state.enemy is a full read
    // per turn: an add killed mid-turn stays picked until the next one.
    const markTarget = (index) => {
      try {
        const bars = (world?.enemyStatusBarList || []).filter((bar) => bar && bar.ui);
        const bar = bars.find((b) => b.index === index);
        if (!bar || bar.isTarget()) return;
        bars.forEach((b) => b.untarget());
        ccui.helper.seekWidgetByName(bar.ui, kh.ENEMY_STATUS_BAR_ELEMENT_NAMES.TARGET).setVisible(true);
      } catch (_) {}
    };
    const enemyTargetFor = (state) => {
      const own = typeof world?.getTarget === 'function' ? world.getTarget() : -1;
      if (CONFIG.targetMode !== 'small' && CONFIG.targetMode !== 'big') return own;
      const alive = (Array.isArray(state?.enemy) ? state.enemy : [])
        .map((enemy, index) => ({ enemy, index, max: Number(enemy?.hpmax) }))
        .filter(({ enemy, max }) => !enemyDown(enemy) && max > 0);
      if (alive.length < 2) return own;
      const sign = CONFIG.targetMode === 'small' ? 1 : -1;
      alive.sort((a, b) => sign * (a.max - b.max)
        || Number(a.enemy.hp) - Number(b.enemy.hp) || a.index - b.index);
      markTarget(alive[0].index);
      return alive[0].index;
    };
    const targetText = (index) => (CONFIG.targetMode !== 'game' && index >= 0 ? ` -> E${index + 1}` : '');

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
      if (soulDown(state)) return null;
      const turns = state?.status?.summon_turns || [];
      if (!CONFIG.autoSummon) return null;
      for (let pos = turns.length - 1; pos >= 0; pos -= 1) {
        if (Number(turns[pos]) === 0) return { summonPos: pos, cooldown: 0 };
      }
      return null;
    };
    // /ability and /summon_attack return the same `status` as /start, minus the
    // `ability` definitions and `fallen` (carried forward). Their ready /
    // is_condition_satisfy go stale when a skill resets another's cooldown, so
    // a "not usable" verdict on merged state is re-checked with a full read.
    const mergeStatus = (previous, body) => (!body?.status ? previous
      : { ...previous, status: body.status, can_action: body.can_action });
    // Team heal (CONFIG.emergencyHeal); returns the state to carry on with.
    // Once per turn. Tracked per battle id outside the run, so a reload or
    // re-arm doesn't send the stamp again.
    const emergencyHeal = async (state) => {
      if (!CONFIG.emergencyHeal) return state;
      if (healTrack.battleId !== battleId) Object.assign(healTrack, { battleId, turn: undefined, stamps: 0 });
      const heal = healTrack;
      const ratio = teamHpRatio(state);
      if (ratio == null || ratio >= CONFIG.emergencyHealRatio || !hasHealable(state)) return state;
      const turn = state?.turn?.number ?? null;
      if (turn != null && heal.turn === turn) return state;
      heal.turn = turn;
      const pct = (value) => `${Math.round(value * 100)}%`;
      let live = state;
      if (heal.stamps < CONFIG.maxHealStampsPerBattle) {
        heal.stamps += 1;
        try {
          const body = unwrap(await api.postStamp(questType, -Math.abs(CONFIG.healStampId)));
          const items = body?.cure_item_status?.cure_items;
          if (Array.isArray(items)) live = { ...live, status: { ...live.status, cure_items: items } };
          logLine(`HP team ${pct(ratio)}: thả stamp ${CONFIG.healStampId}`
            + (Array.isArray(items) ? `, Super Potion x${cureCount(live, CURE_ALL)}` : ', không nhận thuốc'));
        } catch (error) {
          logLine(`HP team ${pct(ratio)}: thả stamp lỗi: ${errorText(error)}`);
        }
        await sleep(CONFIG.abilityDelayMs);
        if (stale()) return live;
      }
      if (cureCount(live, CURE_ALL) <= 0) {
        logLine(`HP team ${pct(ratio)}: hết Super Potion`);
        return live;
      }
      try {
        // Recorded: POST .../cure-medic/use {quest_type}, no chara_pos; answers
        // like /ability.
        const body = unwrap(await api.postUseItem(questType, CURE_ALL));
        live = mergeStatus(live, body);
        const after = teamHpRatio(live);
        logLine(`HP team ${pct(ratio)}${after == null ? '' : ` -> ${pct(after)}`}: dùng Super Potion`
          + ` (còn ${cureCount(live, CURE_ALL)})`);
      } catch (error) {
        logLine(`HP team ${pct(ratio)}: dùng Super Potion lỗi: ${errorText(error)}`);
      }
      await sleep(CONFIG.abilityDelayMs);
      overlay.party(partyText(live));
      return live;
    };
    const needsFallenRefresh = (state) =>
      (state?.status?.party_members || []).some((member) => Number(member.hp) <= 0)
      && (state?.fallen || []).length === 0;
    // A cooldown back at 0 within a turn: something reset it.
    const logResets = (before, after) => {
      const was = before?.status?.ability_turns || [];
      (after?.status?.ability_turns || []).forEach((turns, pos) => (turns || []).forEach((cd, slot) => {
        if (Number(cd) === 0 && Number(was[pos]?.[slot]) > 0) {
          logLine(`  ↺ P${pos + 1} S${slot + 1} reset (was cd ${was[pos][slot]})`);
        }
      }));
    };

    // As kh.Ability._rejectNotSelectableMember; values carry {avatar_id,
    // is_job}.
    const isNotSelectable = (abilityData, member) => {
      const blocked = abilityData?.not_selectable_members;
      if (!blocked) return false;
      return Object.keys(blocked).some((key) =>
        blocked[key]?.avatar_id === member.avatar_id && blocked[key]?.is_job === member.is_job);
    };

    // As AutoScenario.Handler._getAbilityTarget + _getPartyMemberSingle*Target.
    // `needed` with no target: the game skips the ability.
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

    // As kh.Ability.getAutoModePriority: server auto_priority, then the reload
    // table, then colour.
    const priorityScoreFor = (position, slot, abilityData) => {
      const live = abilityObjectAt(position, slot)?.getAutoModePriority?.();
      if (Number.isFinite(Number(live))) return Number(live);
      if (RELOAD_ABILITY_TYPES.includes(Number(abilityData?.type))) {
        return RELOAD_ABILITY_PRIORITY[slot + 1] ?? 0;
      }
      return AUTO_PRIORITY_COLOR[String(abilityData?.color || '').toLowerCase()] ?? 0;
    };

    // As kh.Ability.isUsable() (ready && !is_banned && is_condition_satisfy)
    // plus _isAvailableAbility's target check.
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

    // As _playAvailableAbility + _getHighestPriorityAvailableAbility: first
    // character (by position) with a usable ability, its best one, ties by
    // reservoir sampling.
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

    // Reporting only.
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

    const initial = opening ?? await getState();
    // After Từ đầu, the retired run's abort lines land after the clear, and an
    // in-flight step may move the pointer. Start clean.
    if (runMode === 'script' && control.restart) {
      control.restart = false;
      control.pointer = 0;
      control.battleId = null;
      overlay.clearLog();
      overlay.refresh();
    }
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

    // Script mode: everything the server would reject is checked first; a
    // failed line pauses until Resume (re-read, re-check) or Stop.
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
      if (soulDown(state)) return `U${cmd.pos + 1}: Soul đã chết, không summon được`;
      const turns = state?.status?.summon_turns || [];
      if (cmd.pos >= turns.length) return `U${cmd.pos + 1} không tồn tại`;
      const cooldown = Number(turns[cmd.pos]);
      return cooldown === 0 ? null : `U${cmd.pos + 1} còn hồi ${cooldown} lượt`;
    };

    // A death or a reserve taking a slot breaks later `P<n>` lines.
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

    // Turn counter moved, or a new stage restarted it. Unreadable = moved.
    const turnPassed = (before, after) => {
      const beforeStage = stageNo(before);
      const afterStage = stageNo(after);
      if (beforeStage != null && afterStage != null && afterStage !== beforeStage) return true;
      const beforeTurn = Number(before?.turn?.number);
      const afterTurn = Number(after?.turn?.number);
      return !(Number.isFinite(beforeTurn) && Number.isFinite(afterTurn)) || afterTurn > beforeTurn;
    };
    // Did a step that failed client-side land anyway (timeout)? Attack: turn
    // moved. Skill or summon: cooldown started.
    const stepLanded = (cmd, before, after) => {
      if (cmd.kind === 'attack') return turnPassed(before, after);
      const cooldownOf = (state) => Number(cmd.kind === 'skill'
        ? state?.status?.ability_turns?.[cmd.pos]?.[cmd.slot]
        : state?.status?.summon_turns?.[cmd.pos]);
      return cooldownOf(before) === 0 && cooldownOf(after) > 0;
    };

    const pauseAt = async (index, message, { waiting = false } = {}) => {
      control.paused = { index, message, waiting };
      control.pointer = index;
      self.status = 'paused';
      if (waiting) {
        logLine(message);
        overlay.status(`${message}\nLoad script khác nếu cần, rồi bấm Resume / Từ đầu`);
      } else {
        logLine(`✗ L${index + 1}: ${message}`);
        overlay.status(`✗ L${index + 1}: ${message}\nsửa script rồi bấm Resume`, true);
        overlay.selectLine(index);
      }
      const how = await new Promise((resolve) => {
        control.waiter = resolve;
        // The battle may end or reload while paused: let go, or the main loop
        // never picks up the next one. No requests: polling a finished battle
        // errors.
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

    // Set by hold() under Lỗi → Auto: scriptLoop returns null, the run goes to Auto.
    let errorToAuto = false;

    // 'auto' when the script hands over (`end auto`).
    const scriptLoop = async () => {
      // A Stop that landed after the last run finished is stale.
      control.stopRequested = false;
      let liveState = initial;
      let known = rosterOf(initial);
      // Pause on a line; false on Stop or when the battle moved on. Resume
      // re-reads state (it may have been played by hand). A failed read pauses
      // again: a throw would spend the error budget and pop an error dialog per
      // re-entry.
      const hold = async (index, message, opts) => {
        if (control.errorAuto && !opts?.waiting) {
          logLine(`✗ L${index + 1}: ${message} -> lỗi → auto`);
          overlay.status('lỗi → auto: auto đánh nốt trận này');
          errorToAuto = true;
          return false;
        }
        let reason = message;
        for (;;) {
          const how = await pauseAt(index, reason, opts);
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
      // Death, swap or wrong party per `fallback`: 'auto', 'go', 'held'
      // (paused, resumed), null = Stop.
      const fallBack = async (why) => {
        const fallback = scriptFallback();
        if (fallback === 'auto') {
          logLine(`${why} -> fallback auto`);
          overlay.status('fallback auto: auto đánh nốt trận này');
          return 'auto';
        }
        if (fallback === 'continue') {
          logLine(`${why} -> fallback continue`);
          return 'go';
        }
        if (!await hold(control.pointer, why)) return null;
        // `fallback auto` written while paused: hand over now.
        if (scriptFallback() === 'auto') {
          logLine(`${why} -> fallback auto (sửa lúc pause)`);
          overlay.status('fallback auto: auto đánh nốt trận này');
          return 'auto';
        }
        return 'held';
      };
      logLine(`--- turn ${liveState?.turn?.number ?? '?'} ---`);
      // Party check on the first entry into each battle, whatever the pointer
      // (a Stop or a battle that ended paused leaves it mid-script). A reload
      // re-entry skips it: a reserve may hold a slot by then.
      const newBattle = control.battleId !== battleId;
      control.battleId = battleId;
      // A bare `end` leaves the pointer on itself (a reload stops there again).
      if (newBattle && control.handBack != null) {
        control.handBack = null;
        control.pointer = 0;
        overlay.refresh();
      }
      const attended = !hostRunning() && !window.khRaid?.state?.running;
      // Per scene instance: a reload re-entry waits again, a stall re-arm on
      // the same scene doesn't.
      const holdKey = `${battleId}:${startedOn}`;
      if (!control.autoStart && attended && control.heldFor !== holdKey) {
        control.heldFor = holdKey;
        if (!await hold(control.pointer, 'auto start tắt: chờ bấm Resume / Từ đầu', { waiting: true })) {
          return null;
        }
      }
      if (newBattle || !scriptStarted()) {
        const wrong = partyMismatch(liveState);
        if (wrong.length) {
          const how = await fallBack(`sai party: ${wrong.join(', ')}`);
          if (how === 'auto' || how === null) return how;
        }
      }
      for (let steps = 0; steps < CONFIG.maxScriptSteps; steps += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; return null; }
        if (control.stopRequested) {
          control.stopRequested = false;
          result.stopped = true;
          return null;
        }
        // Wiped party with `item el` next: the Elixir revives (reported live),
        // so run it before calling the battle lost.
        const upcoming = isDefeated(liveState) ? nextStep() : null;
        const reviving = upcoming?.cmd?.kind === 'item' && upcoming.cmd.code === 'el'
          && cureCount(liveState, ITEM_BY_CODE.el.name) > 0;
        if (reviving) logLine(`L${upcoming.index + 1}: cả team chết, dùng Elixir trước khi tính thua`);
        if (!reviving && isDefeated(liveState)) {
          result.failed = true;
          result.defeated = true;
          result.failureReason = 'all party members are defeated';
          return null;
        }
        if (!reviving && liveState?.can_action === false) {
          const outcome = await settleCannotAct();
          if (outcome.verdict === 'over') { result.stalled = 'can_action-false'; return null; }
          if (outcome.verdict === 'wait') { result.stalled = 'can_action-wait'; return null; }
          if (outcome.stage) result.stagesCleared += 1;
          liveState = outcome.state;
          continue;
        }
        const now = rosterOf(liveState);
        const changes = reviving ? [] : rosterChanges(known, now);
        if (!reviving) known = now;
        if (changes.length) {
          const how = await fallBack(changes.join(', '));
          if (how === 'auto' || how === null) return how;
          if (how === 'held') continue;
        }
        // No emergencyHeal: a script uses its own `stamp` / `item` lines.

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
        // Ends like Stop ('stopped': the hoster waits for a hand-played battle),
        // but Lỗi → Auto doesn't apply.
        if (cmd.kind === 'end' && cmd.then === 'hand') {
          control.handBack = battleId;
          result.stopped = true;
          result.handBack = true;
          logLine(`${line} end -> đánh tay`);
          overlay.status('end: script xong, đánh tay nốt trận này');
          return null;
        }
        const repeat = cmd.kind === 'end';
        if (repeat) cmd = { kind: 'attack', burst: null };
        overlay.status(`▶ ${line}: ${step.raw}`);

        // 'send' once the request is out; a failure before that sent nothing.
        let phase = 'read';
        let sentFrom = liveState;
        let body = null;
        try {
          if (cmd.kind === 'skill') {
            if (needsFallenRefresh(liveState)) liveState = await getState();
            let check = checkSkill(liveState, cmd);
            if (check.error) {
              // Merged state may be stale: re-read before giving up.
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
            const enemyTarget = enemyTargetFor(liveState);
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
              + (check.target ? ` -> P${check.target.pos + 1}` : '') + dmgText(body));
          } else if (cmd.kind === 'summon') {
            // Skipped, never paused: this run's eidolon may differ from the
            // script's.
            const skip = (why) => {
              control.pointer = step.index + 1;
              result.summons.push({ line: step.index + 1, summonPos: cmd.pos, skipped: why });
              logLine(`${line} ${step.raw} bỏ qua: ${why}`);
            };
            const pos = cmd.pos ?? readySummon(liveState)?.summonPos ?? null;
            const error = pos == null
              ? (soulDown(liveState) ? 'Soul đã chết, không summon được' : 'không có summon nào sẵn sàng')
              : checkSummon(liveState, { pos });
            if (error) { skip(error); continue; }
            phase = 'send';
            try {
              body = unwrap(await api.postAttackSummonJson(questType, pos));
            } catch (error) {
              skip(`server từ chối: ${errorText(error)}`);
              continue;
            }
            result.summons.push({ line: step.index + 1, summonPos: pos, scenarioCommands: commandsOf(body) });
            logLine(`${line} summon U${pos + 1}${dmgText(body)}`);
          } else if (cmd.kind === 'stamp' || cmd.kind === 'item') {
            // Skipped, never paused. A failed request isn't re-sent: it may
            // have landed.
            const skip = (why) => {
              control.pointer = step.index + 1;
              logLine(`${line} ${step.raw} bỏ qua: ${why}`);
            };
            if (cmd.kind === 'stamp') {
              phase = 'send';
              try {
                // Negative id = no_update_history, as recorded.
                body = unwrap(await api.postStamp(questType, -cmd.id));
              } catch (error) {
                skip(`server từ chối: ${errorText(error)}`);
                continue;
              }
              liveState = withCureItems(liveState, body);
              const items = cureText(body?.cure_item_status?.cure_items);
              logLine(`${line} stamp ${cmd.id}${items ? ` -> ${items}` : ''}`);
            } else {
              const item = ITEM_BY_CODE[cmd.code];
              if (cureCount(liveState, item.name) <= 0) { skip(`hết ${item.label}`); continue; }
              let charaPos = null;
              if (item.single) {
                const member = liveState?.status?.party_members?.[cmd.target];
                if (!member || !onField(cmd.target) || Number(member.hp) <= 0) {
                  skip(`P${cmd.target + 1} không dùng được (chết hoặc ở sub)`);
                  continue;
                }
                if (Number(member.hp) >= Number(member.max_hp)) { skip(`P${cmd.target + 1} đầy máu`); continue; }
                charaPos = cmd.target;
              } else if (cmd.code === 'sp' && !hasHealable(liveState)) {
                // Super Potion never revives.
                skip('không ai cần hồi máu');
                continue;
              }
              const before = teamHpRatio(liveState);
              phase = 'send';
              try {
                body = unwrap(await api.postUseItem(questType, item.name, charaPos));
              } catch (error) {
                skip(`server từ chối: ${errorText(error)}`);
                continue;
              }
              const after = teamHpRatio(mergeStatus(liveState, body));
              const pct = (value) => (value == null ? '?' : `${Math.round(value * 100)}%`);
              logLine(`${line} ${item.label}${item.single ? ` -> P${cmd.target + 1}` : ''}`
                + ` (HP team ${pct(before)} -> ${pct(after)}, còn ${cureCount(mergeStatus(liveState, body), item.name)})`);
            }
          } else {
            const target = enemyTargetFor(liveState);
            const burst = cmd.burst ?? (CONFIG.forceBurst || (
              typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
                ? world.battleUI.isFlgUseSpecialAttack() : false));
            phase = 'send';
            body = unwrap(await api.postAttack(questType, burst, target));
            result.attacks.push({
              line: step.index + 1, target, burstEnabled: burst,
              turn: body?.turn ?? null, scenarioCommands: commandsOf(body)
            });
            logLine(`${line} attack${burst ? ' (burst on)' : ''}${targetText(target)}${dmgText(body)}`);
          }
        } catch (error) {
          const sent = phase === 'send';
          if (!await hold(step.index, `${sent ? 'request' : 'đọc state'} lỗi: ${errorText(error)}`)) {
            return null;
          }
          // A step that did land would cast twice (or play an extra turn) if
          // resent. Skip it, unless Resume was pointed elsewhere on purpose.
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
          // Turn guard: an attack that didn't move the turn would loop forever
          // under `end attack`.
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
      // A battle given to Auto stays there on re-entry; the script would resume
      // past a death it already counted.
      if (control.handedOff === battleId) {
        logLine('trận này đã fallback auto, auto đánh tiếp');
        handoff = 'auto';
      } else if (control.handBack === battleId) {
        logLine('trận này đã end, để đánh tay');
        overlay.status('end: script xong, đánh tay nốt trận này');
        result.stopped = true;
        result.handBack = true;
      } else {
        control.active = true;
        overlay.refresh();
        errorToAuto = false;
        try {
          handoff = await scriptLoop();
        } catch (error) {
          if (!control.errorAuto || stale()) throw error;
          logLine(`script lỗi: ${errorText(error)} -> lỗi → auto`);
          errorToAuto = true;
        } finally { control.active = false; overlay.refresh(); }
        if (errorToAuto) handoff = 'auto';
        pendingState = null;
      }
      if (handoff === 'auto') control.handedOff = battleId;
    }
    for (let cycle = 0; (runMode === 'auto' || handoff === 'auto') && cycle < CONFIG.maxCycles;
      cycle += 1) {
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      let state = pendingState || await getState();
      pendingState = null;
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      if (isDefeated(state)) {
        result.failed = true;
        result.failureReason = 'all party members are defeated';
        result.defeated = true;
        break;
      }
      // Stage over (POST /start loads the next), run finished, or not an ending
      // at all: see settleCannotAct.
      if (state?.can_action === false) {
        const outcome = await settleCannotAct();
        if (outcome.verdict === 'over') { result.stalled = 'can_action-false'; break; }
        if (outcome.verdict === 'wait') { result.stalled = 'can_action-wait'; break; }
        if (outcome.stage) result.stagesCleared += 1;
        pendingState = outcome.state;
        continue;
      }
      // Boss damage lands on the attack: HP is lowest at the start of a turn.
      state = await emergencyHeal(state);
      if (stale()) { result.aborted = 'scene-reloaded'; break; }
      // One evolving snapshot per cycle: each response's `status` folds back
      // in. stageAdvance: a `win` was a stage clear; skip to the next cycle.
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

      const summon = readySummon(state);
      if (summon) {
        try {
          const body = unwrap(await api.postAttackSummonJson(questType, summon.summonPos));
          const before = liveState;
          liveState = mergeStatus(liveState, body);
          const commands = commandsOf(body);
          cycleResult.summon = { summonPos: summon.summonPos, scenarioCommands: commands };
          result.summons.push(cycleResult.summon);
          logLine(`summon U${summon.summonPos + 1}${dmgText(body)}`);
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

      // One ability at a time, re-deciding on fresh state as the game does; the
      // ability response is that state. fullRead: liveState is a full read, not
      // merged.
      let fullRead = true;
      for (let used = 0; used < CONFIG.maxAbilitiesPerCycle; used += 1) {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        let choice = pickNextAbility(liveState);
        if (!choice && !fullRead) {
          // Nothing usable on merged state: a reset may be hiding. Re-read
          // once.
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
        const enemyTarget = enemyTargetFor(liveState);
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
            + (choice.target ? ` -> P${choice.target.pos + 1}` : '') + dmgText(body));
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
          // Stage over with no `win` in the scenario; acting further throws.
          if (liveState?.can_action === false) {
            const outcome = await settleWin();
            if (!outcome.done) {
              result.stagesCleared += 1;
              cycleResult.stageAdvance = outcome.state?.stage ?? true;
            } else {
              // No stage left: let the final check decide win/defeat.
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
        if (needsFallenRefresh(liveState)) { liveState = await getState(); fullRead = true; }
      }
      if (result.won || result.failed || result.aborted) break;

      try {
        if (stale()) { result.aborted = 'scene-reloaded'; break; }
        const target = enemyTargetFor(liveState);
        const burstEnabled = CONFIG.forceBurst || (
          typeof world?.battleUI?.isFlgUseSpecialAttack === 'function'
            ? world.battleUI.isFlgUseSpecialAttack() : false);
        const body = unwrap(await api.postAttack(questType, burstEnabled, target));
        const commands = commandsOf(body);
        cycleResult.attack =
          { target, burstEnabled, turn: body?.turn ?? null, scenarioCommands: commands };
        result.attacks.push(cycleResult.attack);
        logLine(`attack${burstEnabled ? ' (burst on)' : ''}${targetText(target)}${dmgText(body)}`);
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
      // The turn counter restarts per stage: only compare within one.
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

    if (result.aborted && control.gen !== startedGen) result.aborted = 'restart';
    logLine(result.won ? '=== WIN ==='
      : result.defeated ? '=== DEFEAT ==='
        : result.handBack ? '=== end: đánh tay ==='
          : result.stopped ? '=== stopped ==='
            : result.aborted ? `=== aborted: ${result.aborted} ===`
              : result.failed ? `=== ERROR: ${result.failureReason} ===`
                : `=== stopped: ${result.stalled || (result.turnGuard ? 'turn-guard' : 'cycle cap')} ===`);

    if (result.aborted || result.stopped) {
      console.info('[Kamihime] aborted:', result.aborted || 'stopped', result);
      return result;
    }
    if (result.won) result.post = await finishBattle('win', questType, battleId);
    else if (result.defeated) {
      result.post = await finishBattle('defeat', questType, battleId);
      const over = result.post.hold?.over;
      // The raid died with us down: the win the hoster waits for.
      // 'result-pending' counts the same.
      if (over === 'enemy-dead' || over === 'result-pending' || over === 'result-screen') {
        result.won = true;
        result.wonAfterDefeat = over;
      } else if (over === 'expired') {
        result.expired = true;
      } else if (over === 'revived') {
        result.revived = true;
      }
    } else if (result.stalled === 'can_action-false' && CONFIG.exitOnFinish) {
      // Refused with no stage left: over, the `win` just never showed. Walk out
      // instead of re-entering.
      result.ended = true;
      result.post = { outcome: 'ended', exit: await exitBattle() };
    }
    // A win or loss sends the script to the top; a party revived after a hold
    // fights on from its line.
    if (runMode === 'script' && !result.revived
      && (result.won || result.defeated || result.stalled === 'can_action-false')) {
      control.pointer = 0;
      overlay.refresh();
    }

    console.info('[Kamihime] result', result);
    return result;
  };

  // A reload keeps the battle id, so without this a finished battle is
  // re-entered on the rebuilt scene.
  const settled = new Set();
  const resumes = new Map();
  const errors = new Map();

  // No reload happened, so the scene token is unchanged: clear it so the next
  // poll re-enters.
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

  // A failure may mean the battle is gone. Retire after a few tries: each
  // rejected request pops the client's error dialog.
  const noteFailure = (battleId, reason) => {
    const count = (errors.get(battleId) || 0) + 1;
    errors.set(battleId, count);
    if (count >= CONFIG.maxErrorsPerBattle) {
      settled.add(battleId);
      console.warn('[Kamihime] retiring battle', battleId, `after ${count} failures:`, reason);
      // 'error', not 'retired': the hoster treats 'error' as terminal and walks
      // out; an unknown status leaves it waiting forever.
      return 'error';
    }
    return rearm(battleId, reason) ? 'resuming' : 'stalled';
  };

  // ----------------------------------------------------------- recorder --
  //
  // REC turns a hand-played battle into a script (`# === T<n> ===` per turn,
  // ending in `end auto`). Manual taps go through the same kh.Api.InABattles
  // methods (checked live: call counts match the network log), so wrapping the
  // prototype sees them all. Successful responses only. REC switches the panel
  // to Off so the bot's requests stay out; the mode comes back on stop.
  // Positions come from the request (chara_pos, 0-based); a member target
  // without one is looked up by id.
  const currentBattleId = () => {
    try { return activeScene()?.getBattleId?.() ?? null; } catch (_) { return null; }
  };
  // The recording belongs to the first battle it sees.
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
  const stageOf = (body) => {
    const stage = body?.stage;
    if (stage == null || typeof stage !== 'object') return null;
    const current = Number(stage.number ?? stage.no ?? stage.current ?? stage.stage);
    const max = Number(stage.max ?? stage.max_number ?? stage.total ?? stage.last);
    return Number.isFinite(current) && Number.isFinite(max) ? { current, max } : null;
  };
  // A death or swap is noted under the line that caused it: on a replay where
  // it didn't happen, later P<n> point at someone else.
  const noteBody = (body) => {
    const members = body?.status?.party_members;
    if (Array.isArray(members)) {
      const next = members.map((m) => (m
        ? { id: m.id, isJob: Boolean(m.is_job), name: m.name, alive: Number(m.hp) > 0 } : null));
      next.forEach((member, pos) => {
        const before = rec.roster[pos];
        if (!member || !before) return;
        if (before.id !== member.id) {
          rec.notes.push(`# P${pos + 1} ${shortName(before.name)} -> ${shortName(member.name)}`);
        } else if (before.alive && !member.alive) {
          rec.notes.push(`# P${pos + 1} ${shortName(member.name)} đã chết`);
        }
      });
      rec.roster = next;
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
        ? `P${pos + 1} ${shortName(m.name)}${m.is_job ? ' (Soul)' : ''}` : null)).filter(Boolean),
      // Every position but the Soul's, reserves included.
      ids: members.map((m, pos) => (m && !m.is_job ? `P${pos + 1} ${m.id}` : null)).filter(Boolean)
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
  const addLine = (text, body, { action = true, endsTurn = false, lead = [] } = {}) => {
    if (!rec.turnOpen) {
      rec.lines.push(`# === T${rec.turn} ===`);
      rec.turnOpen = true;
    }
    rec.lines.push(...lead, text, ...rec.notes.splice(0));
    if (action) rec.actions += 1;
    if (endsTurn) closeTurn();
    if (scenarioOf(body).includes('win')) {
      // `win` closes every stage, not only the last.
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
    // Own flag: the priority script's recorder marks the prototype
    // __khRecorder.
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
    // (questType, caster, slot, enemyTarget, memberTarget). Only responses with
    // a scenario count as played.
    wrap('postAbilityJson', ([, caster, slot, , member], body) => {
      if (!Array.isArray(body?.scenario)) return;
      const rosterBefore = rec.roster.slice();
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
      // A swap shows only in the newcomer's first cast; its note goes above.
      const lead = [];
      const was = rosterBefore[pos]?.id;
      if (was != null && Number(was) !== Number(caster?.id)) {
        const at = rec.notes.findIndex((note) => note.startsWith(`# P${pos + 1} `) && note.includes(' -> '));
        if (at >= 0) lead.push(...rec.notes.splice(at, 1));
      }
      addLine(text, body, { lead });
    });
    wrap('postAttackSummonJson', ([, pos], body) => {
      if (!Array.isArray(body?.scenario)) return;
      noteBody(body);
      addLine(`U${Number(pos) + 1}`, body);
    });
    // (questType, itemName, charaPos). charaPos: Potion only.
    wrap('postUseItem', ([, item, charaPos], body) => {
      noteBody(body);
      const code = itemCode(item);
      if (!code) {
        addLine(`# item ${item}: script không có lệnh cho item này`, body, { action: false });
        return;
      }
      const target = Number(charaPos);
      addLine(`item ${code}${ITEM_BY_CODE[code].single && Number.isInteger(target) ? ` > P${target + 1}` : ''}`,
        body);
    });
    // (questType, stampId); negative = no_update_history. cure_item_status when
    // the stamp earned an item.
    wrap('postStamp', ([, id], body) => {
      const stampId = Math.abs(Number(body?.stamp_id ?? id));
      if (!Number.isFinite(stampId) || stampId < 1) return;
      const items = cureText(body?.cure_item_status?.cure_items);
      addLine(`stamp ${stampId}${items ? `  # ${body?.message?.line_2_action || 'thuốc'}: ${items}` : ''}`, body);
    });
    // (questType, burst, target). Plain `attack` when burst matches forceBurst.
    wrap('postAttack', ([, burst], body) => {
      noteBody(body);
      const on = Boolean(burst);
      addLine(on === CONFIG.forceBurst ? 'attack' : `attack ${on ? 'burst' : 'noburst'}`,
        body, { endsTurn: true });
    });
    return true;
  };

  const startRecording = () => {
    // REC needs Off and a battle played by hand; the loop keeps Auto on.
    if (loopHooks.running()) {
      logLine('REC: quest loop đang chạy, Stop loop trước');
      return;
    }
    if (!installRecorder()) {
      logLine('REC: game chưa load xong');
      return;
    }
    Object.assign(rec, {
      armed: true, battleId: null, header: null, stage: null, roster: [], lines: [],
      actions: 0, turn: 1, turnOpen: false, prevMode: control.mode, flash: null, notes: [],
      missing: 0
    });
    setMode('off', { persist: false });
    // Already in the battle: read header and party now.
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
      // Same opening line as an exported file.
      const text = [
        'fallback auto',
        `# ${name} (${{ win: 'thắng', left: 'rời trận' }[reason] || 'dừng tay'})`,
        ...(rec.header?.team?.length ? [`# party: ${rec.header.team.join(', ')}`] : []),
        ...(rec.header?.ids?.length ? [`party ${rec.header.ids.join(' ')}`] : []),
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
    // Hand-played battle: the bot stays out. A win settles it; a stop keeps the
    // restored mode off it until a reload (or Resume / Từ đầu / a mode switch).
    if (reason === 'win' && rec.battleId != null) settled.add(rec.battleId);
    if (control.mode === 'off' && rec.prevMode && rec.prevMode !== 'off') {
      setMode(rec.prevMode, { persist: false });
      // Not after 'left': what's on screen now is another battle.
      if (reason !== 'left' && activeScene()) self.lastSceneToken = sceneToken();
    }
    overlay.refresh();
    setTimeout(() => { rec.flash = null; overlay.refresh(); }, 2500);
  }

  function toggleRecording() {
    if (rec.armed) stopRecording('stopped'); else startRecording();
  }

  // ---------------------------------------------------------- quest loop --
  //
  // Re-runs one quest until Stop through the real screens (result -> Retry ->
  // supporter -> Go to Quest -> battle); battles are fought by this script, in
  // Auto. Folded in from kamihime_quest_loop.user.js 1.1.0 (port of elem.py),
  // own scope, Quest loop tab. Reads `self` as the hoster reads
  // __kamihimeAbilityPriority. The one place btn_retry is pressed on purpose
  // (result screen, off battle). pressCapped, not pressWidget: presses are
  // capped per node.
  const questLoop = (() => {
    // Shared flag with the standalone and the panel: first loaded owns the
    // screens.
    const disabled = !!window.__khQuestLoopInstalled;
    window.__khQuestLoopInstalled = true;

    const LOOP_CONFIG = {
      // One screen action per tick, like elem.py.
      tickMs: 700,
      // Tick while a timed wait (outcome, retryDelayMs) runs out; no presses.
      pollMs: 100,
      // A widget pressed while its popup animates in swallows the touch.
      stepDelayMs: 500,
      // Result screens return the same node every tick until done animating.
      maxPressesPerWidget: 3,
      // Support row: 0 = own support (no friend-request popup after). elem.py
      // took 1.
      supporterIndex: 0,
      // 0 = until Stop. Set from the panel's Runs input at Start.
      maxRuns: 0,
      // Defeats in a row before stopping (0 = never), so a losing team doesn't
      // burn AP all night.
      maxDefeatStreak: 3,
      // Refill via the "Not enough AP!" popup: Half Elixir (item_id 7) only, as
      // the hoster.
      refillAp: true,
      refillItemIds: [7],
      // Per Start press; running out stops the loop.
      maxRefills: 1000,
      // After a battle, how long scene-level advance buttons may be pressed
      // outside popups; otherwise an idle menu would be pressed blind.
      rewardWindowMs: 60000,
      // Battle scene still up this long after the outcome: press next/OK from
      // here.
      exitGraceMs: 20000,
      // How long the result screen waits for the outcome before Retry. It lands
      // a few seconds after (recorded: Retry 1:11:21, win 1:11:23), and the
      // defeat streak needs it.
      outcomeWaitMs: 10000,
      // Result screen up, with nothing pressed, this long before Retry; then at
      // most one Retry per retryRepressMs. Pressed on sight, and again every 1.6s
      // while a navigation was slow, the loop hit an error every 20-30 runs.
      retryDelayMs: 500,
      retryRepressMs: 4000,
      // On the result route with no Retry drawn this long: navigate where Retry
      // goes.
      resultFallbackMs: 5000,
      // More resultFallbackMs rounds than this on the result route, no Retry and
      // no run started: reload the game. Recorded: a 500 on /result left the
      // client on the main chapter screen under a stale q_003 fragment.
      maxRetryWaits: 10,
      // Nothing to press this long off battle: navigate back to the setup
      // screen.
      stallMs: 30000,
      resumeAfterReload: true,
      // Error popup or dead connection held this long: reload, then walk back into
      // the battle that was open.
      errorReloadMs: 30000,
      // More reloads than this inside reloadWindowMs stops the loop: on the Bypass
      // DL tab a dead session comes back with every reload.
      maxReloads: 3,
      reloadWindowMs: 15 * 60000,
      // After a reload, how long the re-entered battle has to show up before the
      // loop takes the setup screen instead.
      reenterWaitMs: 20000,
      // Event raids (ra_002): when the quest's required item (Mirror Barrier
      // Talisman etc.) can't pay the next run, go to the next lower difficulty
      // of the same event that can.
      itemFallback: true,
      // Up to itemReturnTo once the item reaches this (0 = stay down). Set
      // from the panel.
      itemReturnAt: 0,
      // A quest's `difficulty` ('ragnarok', 'ragnarok+'), or 'start' = the one
      // the loop started on.
      itemReturnTo: 'ragnarok'
    };

    // Same keys as the standalone, so Runs and an interrupted run carry over.
    // RUN_KEY: runs done so far, so a resume keeps counting.
    const RUN_KEY = 'khQuestLoop.running';
    const MAX_RUNS_KEY = 'khQuestLoop.maxRuns';
    const FAST_KEY = 'khQuestLoop.fast';
    const NO_SUMMON_KEY = 'khQuestLoop.noSummon';
    const FALLBACK_KEY = 'khQuestLoop.itemFallback';
    const RETURN_AT_KEY = 'khQuestLoop.itemReturnAt';
    const RETURN_TO_KEY = 'khQuestLoop.itemReturnTo';
    LOOP_CONFIG.itemReturnTo = store.get(RETURN_TO_KEY) || LOOP_CONFIG.itemReturnTo;
    // Starting difficulty's quest_id, kept for a resume.
    const HOME_KEY = 'khQuestLoop.home';
    LOOP_CONFIG.itemFallback = store.get(FALLBACK_KEY) !== '0';
    LOOP_CONFIG.itemReturnAt = (() => {
      const saved = Number(store.get(RETURN_AT_KEY));
      return Number.isInteger(saved) && saved > 0 ? saved : 0;
    })();

    const loopState = {
      running: false, abort: false, phase: 'idle', busy: false,
      runs: 0, wins: 0, defeats: 0, defeatStreak: 0, refillsLeft: 0,
      stopReason: null, ap: '--',
      fast: store.get(FAST_KEY) === '1',
      noSummon: store.get(NO_SUMMON_KEY) === '1',
      maxRunsSetting: (() => {
        const saved = Number(store.get(MAX_RUNS_KEY));
        return Number.isInteger(saved) && saved > 0 ? saved : 0;
      })()
    };
    const els = {};

    // ------------------------------------------------------------- helpers --

    const apiReady = () => {
      try {
        return typeof kh !== 'undefined' && !!kh.createInstance('apiABattles')
          && !!kh.createInstance('apiAQuests');
      } catch (_) { return false; }
    };
    const questPoints = async () => unwrap(await kh.createInstance('apiABattles')
      ._http.get({ url: '/a_players/me/quest_points' }))?.quest_points || {};

    const runningScene = () => (typeof cc !== 'undefined' ? cc.director.getRunningScene() : null);
    // Not activeScene(): the result screen answers getBattleId() too, and must
    // read as off battle here. Route first, as the hoster: in a window without
    // focus its buttons were still undrawn 10 min on (recorded).
    const screenBattleId = () => {
      const s = runningScene();
      const id = s && typeof s.getBattleId === 'function' ? s.getBattleId() : null;
      return id != null && (onResultRoute() || onResultScreen()) ? null : id;
    };
    // As the hoster: lastBattleId moves at engage but `result` only when the
    // fight returns, so while busy `result` may be the previous battle's.
    const ABILITY_BUSY = ['running', 'dry-run', 'resuming', 'waiting-for-battle', 'holding'];

    const battleOutcome = (battleId) => {
      if (String(self.lastBattleId) !== String(battleId)) return null;
      if (self.status === 'error') return 'error';
      if (!self.status || ABILITY_BUSY.includes(self.status)) return null;
      if (self.status === 'stalled') return 'stalled';
      const res = self.result;
      if (!res) return null;
      if (res.won) return 'win';
      if (res.defeated) return 'defeat';
      if (res.aborted) return 'aborted';
      return self.status === 'complete' ? 'complete' : null;
    };

    // ----------------------------------------------------- start / routing --

    // The client makes /start, so this is the only way to see a run start or a
    // has_quest_in_progress refusal. apiAQuests is rebuilt per navigation:
    // re-armed every tick.
    const lastStart = { seq: 0, seen: 0, questId: null, questType: null, body: null };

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
          // Recorded body: { type: 'daily', a_party_id, support_a_summon_id, ... }.
          const questType = typeof req === 'object' ? req?.json?.type ?? null : null;
          Promise.resolve(out).then((res) => {
            lastStart.questId = questId;
            lastStart.questType = questType;
            lastStart.body = unwrap(res);
            lastStart.seq += 1;
          }, () => {});
        }
        return out;
      };
    }

    // Params of the last navigation to q_002, the way back when there's no
    // Retry. Hooked on the router prototype: the instance may be rebuilt.
    let setupParams = null;

    function watchRouter() {
      const router = kh.createInstance('router');
      const proto = router && Object.getPrototypeOf(router);
      if (!proto || typeof proto.navigate !== 'function' || proto.__khLoopRouteWatch) return;
      proto.__khLoopRouteWatch = true;
      const navigate = proto.navigate;
      proto.navigate = function (route, params, ...rest) {
        try {
          // Only while running, and only this run's quest: armed at page load, it
          // also saw story chapters and raids, and Start kept that quest.
          if (route === 'quest/q_002' && params?.q_002?.quest_id != null && loopState.running
              && (lastStart.questId == null || String(params.q_002.quest_id) === String(lastStart.questId))) {
            setupParams = Object.assign({}, params.q_002);
          }
        } catch (_) { /* never break the client's navigation */ }
        return navigate.call(this, route, params, ...rest);
      };
    }

    // Recorded live: scene.routerParams is what Retry navigates with, plus a
    // `bgm` block the scene adds (dropped to match the client).
    const setupParamsFromScene = () => {
      const p = runningScene()?.routerParams;
      if (!p || p.quest_id == null) return null;
      const out = Object.assign({}, p);
      delete out.bgm;
      return out;
    };

    const navigateToSetup = (params) =>
      kh.createInstance('router').navigate('quest/q_002', { q_002: params });

    // ----------------------------------------------------- cocos widgets --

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

    // Counted per node: a screen that moved on has new nodes, so the cap
    // resets; a stuck one stops being hammered.
    const pressCounts = new WeakMap();
    const underCap = (node) => (pressCounts.get(node) || 0) < LOOP_CONFIG.maxPressesPerWidget;

    const pressCapped = (target, root) => {
      const w = typeof target === 'string' ? findVisibleWidget(target, root) : target;
      if (!w || !underCap(w)) return false;
      const ok = pressWidget(w);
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

    // Each distinct popup logged once, to name unknown ones.
    const seenPopups = new Set();
    const notePopups = () => {
      for (const popup of visiblePopupNodes()) {
        const buttons = popupButtons(popup).map((b) => b.name).join(', ');
        const key = `${popup._name || '(unnamed)'}|${buttons}`;
        if (seenPopups.has(key)) continue;
        seenPopups.add(key);
        loopLog(`  popup: ${popup._name || '(unnamed)'} [${buttons}] "${nodeTexts(popup).join(' ').slice(0, 80)}"`);
      }
    };

    // -------------------------------------------------------- screen steps --

    // From the hoster's table. elem.py's challenge.png is the quest start
    // confirmation (Cancel / Challenge).
    const CONFIRM_POPUPS = [
      { name: 'q_raid_start_check_multiple', buttons: ['btn_challenge', 'btn_red'] },
      { name: 'com_raid_start_check', buttons: ['btn_challenge', 'btn_red'] },
      { name: 'ra_need_item', buttons: ['btn_challenge', 'btn_red'] },
      { name: 'q_multi_start', buttons: ['btn_blue', 'btn_ok'] }
    ];
    // Allow list, then deny list: popupLayer also holds the battle menu
    // (btn_withdrawal / btn_restart retire the quest).
    const GENERIC_CONFIRM_ORDER = [
      'btn_blue', 'btn_ok', 'btn_challenge', 'btn_red',
      'btn_yes', 'btn_decide', 'btn_execute'
    ];

    const pressStartConfirm = () => {
      // Attribute-resistance caution, found by its element_belt (the node is
      // named `default`). Confirms on btn_ok.
      const belt = findVisibleWidget('element_belt');
      const caution = belt?.getParent?.();
      if (caution && pressCapped('btn_ok', caution)) return 'element-resistance-caution/btn_ok';

      for (const entry of CONFIRM_POPUPS) {
        const popup = findVisibleWidget(entry.name);
        if (!popup) continue;
        for (const button of entry.buttons) {
          if (pressCapped(button, popup)) return `${entry.name}/${button}`;
        }
      }
      for (const popup of visiblePopupNodes()) {
        const buttons = popupButtons(popup)
          .filter((b) => b.enabled && GENERIC_CONFIRM_ORDER.includes(b.name) && !NEVER_PRESS.test(b.name))
          .sort((x, y) => GENERIC_CONFIRM_ORDER.indexOf(x.name) - GENERIC_CONFIRM_ORDER.indexOf(y.name));
        for (const button of buttons) {
          if (pressCapped(button.node)) return `${popup._name || '?'}/${button.name}`;
        }
      }
      return null;
    };

    // "Not enough AP!", recorded live: a quantity pulldown per item and one
    // blue_btn spending the selection, so it's read first. Then "Item used"
    // with a lone blue_btn. elem.py's refill -> use -> OK.
    const popupBaseOf = (node) => {
      for (let n = node; n; n = n.getParent?.()) if (n._name === 'popup_base') return n;
      return null;
    };
    const worldPos = (node) => {
      try { return node.convertToWorldSpaceAR(cc.p(0, 0)); } catch (_) { return null; }
    };
    const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null);

    // Names don't say which pulldown is which item: pair each with the nearest
    // label in 2D. Pairing on y alone tied when side by side and credited both
    // to Elixir (recorded: refill declined). Undecided: tree order, Elixir
    // first.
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
      const marker = findVisibleWidget('harf_recovery_label') || findVisibleWidget('comp_recovery_label');
      const popup = marker && popupBaseOf(marker);
      if (popup) {
        const { elixir, half } = apPopupAmounts(popup);
        const picked = `Elixir x${elixir}, Half Elixir x${half}`;
        const why = !LOOP_CONFIG.refillAp ? 'refill off'
          : elixir > 0 ? `Elixir pre-selected (${picked})`
            : half < 1 || !LOOP_CONFIG.refillItemIds.includes(7) ? `no Half Elixir selected (${picked})`
              : half > loopState.refillsLeft ? `refill budget spent (${picked})` : null;
        if (why) {
          pressCapped('black_btn', popup);
          return { action: 'declined', detail: why };
        }
        if (!pressCapped('blue_btn', popup)) return null;
        loopState.refillsLeft -= half;
        return { action: 'refilled', detail: `${picked}, ${loopState.refillsLeft} refill(s) left` };
      }
      return null;
    };

    // AP topped up by API before Retry / Go to Quest, as the hoster's ensureAp
    // (/a_items?type=ap_gain, /a_items/{a_item_id}/use). The popup alone never
    // refilled here; it stays as the fallback. quest_ap from /a_quests/{id}/check
    // (recorded: quest_info.quest_ap, main 6, daily 8).
    const questApCache = new Map();
    const questAp = async (params) => {
      const id = params?.quest_id;
      const type = params?.quest_type ?? lastStart.questType;
      if (id == null || !type) return null;
      const key = `${type}:${id}`;
      if (!questApCache.has(key)) {
        const res = unwrap(await kh.createInstance('apiABattles')._http.get({
          url: `/a_quests/${id}/check`, json: { type }
        }));
        const ap = Number(res?.quest_info?.quest_ap);
        if (!Number.isFinite(ap)) return null;
        questApCache.set(key, ap);
      }
      return questApCache.get(key);
    };

    // Retry and Go to Quest both ask within a run; AP only drops at the start.
    let apOkAt = 0;

    // null = enough AP (or unknown: left to the popup), else why not.
    async function topUpAp(params) {
      if (!LOOP_CONFIG.refillAp || Date.now() - apOkAt < 20000) return null;
      try {
        const cost = await questAp(params);
        if (cost == null) return null;
        let pts = await questPoints();
        let items = null;
        while ((pts.ap ?? 0) < cost) {
          if (loopState.refillsLeft < 1) return `refill budget spent (AP ${pts.ap ?? '?'}/${cost})`;
          items = items || unwrap(await kh.createInstance('apiAItems').getApGain())?.data || [];
          const item = items.find((i) => LOOP_CONFIG.refillItemIds.includes(i.item_id) && i.num > 0);
          if (!item) return `no Half Elixir left (AP ${pts.ap ?? '?'}/${cost})`;
          await kh.createInstance('apiAItems').useItem(item.a_item_id, 1);
          item.num -= 1;
          loopState.refillsLeft -= 1;
          const before = pts.ap ?? 0;
          pts = await questPoints();
          loopLog(`  refill: ${item.name}, AP ${before} -> ${pts.ap ?? '?'}, ${item.num} left`);
          // Stale cache: the start check reads old AP and raises the popup
          // anyway (hoster, recorded).
          try { kh.createInstance('myselfInfoRepository').clearQuestPointCache(); } catch (_) {}
          // AP didn't move: left to the popup rather than spending more.
          if ((pts.ap ?? 0) <= before) { apOkAt = Date.now(); return null; }
        }
        loopState.ap = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
        renderStats();
        apOkAt = Date.now();
      } catch (err) {
        loopLog(`  AP check failed: ${String(err).slice(0, 120)}`, 'err');
      }
      return null;
    }

    // Event raid difficulties. /a_quests {type: 'event', event_id} lists the
    // event's quests (recorded 2333: Ragnarok+ 6 Talismans, Ragnarok 3, Expert
    // free); required_item carries possession_amount. event_id is the start
    // response's option_id. The q_002 params are the ones ra_002 builds
    // (_navigate002ToQ002).
    let homeQuestId = null;
    let ladderCache = null;   // { eventId, at, quests }

    const itemOf = (q) => (Array.isArray(q?.required_item) ? q.required_item : [])
      .find((it) => it?.amount != null) || null;
    const affords = (q) => (Array.isArray(q?.required_item) ? q.required_item : [])
      .every((it) => it?.amount == null || it.possession_amount == null
        || it.possession_amount >= it.amount);
    const difficultyName = (q) => q?.difficulty || q?.quest_id;

    async function eventRaidLadder(eventId) {
      if (ladderCache?.eventId === eventId && Date.now() - ladderCache.at < 10000) return ladderCache.quests;
      const res = unwrap(await kh.createInstance('apiABattles')._http.get({
        url: '/a_quests', json: { type: 'event', event_id: eventId }
      }));
      // Hardest first.
      const quests = (res?.data || [])
        .filter((q) => q?.type === 'event_raid' && q.is_opened !== false)
        .sort((a, b) => (b.limit_info?.rank ?? 0) - (a.limit_info?.rank ?? 0)
          || (b.quest_ap ?? 0) - (a.quest_ap ?? 0));
      ladderCache = { eventId, at: Date.now(), quests };
      return quests;
    }

    const setupParamsFor = (q, eventId) => {
      const ep = (q.episodes || [])[0] || {};
      return {
        target: 'quest',
        event_id: eventId,
        quest_id: q.quest_id,
        owner_account_id: q.owner_account_id,
        quest_type: q.type,
        episode_num: ep.num ?? 1,
        recommended_element_type: ep.recommended_element_type
      };
    };

    // Before Retry / Go to Quest. A string = went to another difficulty's setup.
    async function switchDifficulty(params) {
      if (!LOOP_CONFIG.itemFallback) return null;
      const questId = params?.quest_id ?? lastStart.questId;
      const type = params?.quest_type ?? lastStart.questType;
      if (questId == null || type !== 'event_raid') return null;
      const eventId = params?.event_id
        ?? (String(lastStart.questId) === String(questId) ? lastStart.body?.option_id : null);
      if (eventId == null) return null;
      let quests;
      try { quests = await eventRaidLadder(eventId); } catch (err) {
        loopLog(`  event quest list failed: ${String(err).slice(0, 100)}`, 'err');
        return null;
      }
      const at = quests.findIndex((q) => String(q.quest_id) === String(questId));
      if (at < 0) return null;
      if (homeQuestId == null || !quests.some((q) => String(q.quest_id) === String(homeQuestId))) {
        homeQuestId = questId;
        store.set(HOME_KEY, String(homeQuestId));
      }
      // Recorded: started on Expert (no item) with 'start' as the target, the
      // loop had nothing to climb to. Hence a named target.
      const named = LOOP_CONFIG.itemReturnTo !== 'start'
        ? quests.findIndex((q) => q.difficulty === LOOP_CONFIG.itemReturnTo) : -1;
      const homeAt = named >= 0 ? named
        : quests.findIndex((q) => String(q.quest_id) === String(homeQuestId));
      const home = quests[homeAt];
      const current = quests[at];
      let want = current;
      const homeItem = itemOf(home);
      if (at > homeAt && LOOP_CONFIG.itemReturnAt > 0 && homeItem && affords(home)
          && homeItem.possession_amount >= LOOP_CONFIG.itemReturnAt) {
        want = home;
      } else if (!affords(current)) {
        want = quests.slice(at + 1).find(affords) || null;
        if (!want) {
          const it = itemOf(current);
          halt(`out of ${it?.name || 'item'} (${it?.possession_amount ?? '?'}/${it?.amount ?? '?'}), no lower difficulty`);
          return null;
        }
      }
      if (want === current) return null;
      const it = itemOf(current) || homeItem;
      const next = setupParamsFor(want, eventId);
      setupParams = next;
      ladderCache = null;
      loopLog(`  ${it?.name || 'item'} ${it?.possession_amount ?? '?'}: ${difficultyName(current)} -> ${difficultyName(want)}`);
      navigateToSetup(next);
      return `difficulty -> ${difficultyName(want)}`;
    }

    // The way back when nothing recorded it. Recorded: on event raids
    // setupParams stayed null all run, so an error that dropped the client on
    // the chapter screen left the loop with nowhere to go. Event raids are
    // rebuilt from the event's quest list, as switchDifficulty does.
    async function recoverSetupParams() {
      if (setupParams?.quest_id != null) return setupParams;
      const saved = readJson(BATTLE_KEY) || {};
      const questId = lastStart.questId ?? saved.questId;
      const known = [setupParamsFromScene(), readJson(SETUP_KEY)].find((p) => p?.quest_id != null
        && (questId == null || String(p.quest_id) === String(questId)));
      if (known) return known;
      const type = lastStart.questType ?? saved.questType;
      const eventId = lastStart.body?.option_id ?? saved.optionId;
      if (questId == null || type !== 'event_raid' || eventId == null) return null;
      try {
        const q = (await eventRaidLadder(eventId)).find((x) => String(x.quest_id) === String(questId));
        return q ? setupParamsFor(q, eventId) : null;
      } catch (err) {
        loopLog(`  event quest list failed: ${String(err).slice(0, 100)}`, 'err');
        return null;
      }
    }

    // Lone blue_btn in a popup_base ("Item used", MVP/result): safe to press.
    // elem.py's OK.png.
    const pressAckPopup = () => {
      for (const popup of visiblePopupNodes()) {
        const base = findVisibleWidget('popup_base', popup);
        const row = base && findVisibleWidget('btn_node', base);
        if (!row) continue;
        const buttons = (row.getChildren?.() || []).filter((n) => visibleChain(n));
        if (buttons.length !== 1 || buttons[0]._name !== 'blue_btn') continue;
        const title = String(findVisibleWidget('title_label', base)?.getString?.() ?? '').trim();
        if (pressCapped(buttons[0])) return `${title || 'popup'}/blue_btn`;
      }
      return null;
    };

    // ADVANCE_BUTTONS only. Popups first, the scene only inside the reward
    // window.
    const pressAdvanceCapped = (includeScene) => {
      const roots = visiblePopupNodes();
      if (includeScene) roots.push(runningScene());
      for (const root of roots) {
        const buttons = popupButtons(root)
          .filter((b) => b.enabled && ADVANCE_BUTTONS.includes(b.name) && !NEVER_PRESS.test(b.name))
          .sort((x, y) => ADVANCE_BUTTONS.indexOf(x.name) - ADVANCE_BUTTONS.indexOf(y.name));
        for (const b of buttons) {
          if (pressCapped(b.node)) return `${root?._name || 'scene'}/${b.name}`;
        }
      }
      return null;
    };

    // The one place btn_retry is pressed on purpose: the result screen's Retry
    // (elem.py's retry.png). Only looked for off a battle scene, never in the
    // battle menu.
    // Keyed on the node: a new result screen builds a new one.
    let retryWatch = null;   // { node, seenAt, pressedAt }
    // Next sleep is pollMs, not tickMs: set by waits that end on their own
    // clock (outcome, retryDelayMs), so the step lands when they do.
    let quickPoll = false;

    // Also called while the outcome is awaited: retryDelayMs counts from
    // Retry's first sight, not from the outcome (2.9 s per run, 2026-12-05).
    const noteRetry = () => {
      const w = findVisibleWidget('btn_retry');
      if (!w || !enabled(w)) return null;
      if (retryWatch?.node !== w) retryWatch = { node: w, seenAt: Date.now(), pressedAt: 0 };
      return w;
    };

    // 'wait' while the screen settles or a press is still navigating.
    const pressRetry = async () => {
      const w = noteRetry();
      if (!w) return null;
      const now = Date.now();
      if (now - Math.max(retryWatch.seenAt, lastActionAt) < LOOP_CONFIG.retryDelayMs) {
        quickPoll = true;
        return 'wait';
      }
      if (now - retryWatch.pressedAt < LOOP_CONFIG.retryRepressMs) return 'wait';
      if (!underCap(w)) return null;
      const moved = await switchDifficulty(setupParams || setupParamsFromScene());
      if (moved) { retryWatch.pressedAt = now; return moved; }
      if (loopState.abort) return null;
      const short = await topUpAp(setupParamsFromScene() || setupParams);
      if (short) { halt(`out of AP (${short})`); return null; }
      if (!pressCapped(w)) return null;
      retryWatch.pressedAt = now;
      return 'btn_retry';
    };

    // Result route, Retry not drawn: its reveal crawls without focus.
    // retryWaits: fallback rounds since the last Retry / setup screen / battle.
    let resultSince = 0;
    let retryWaits = 0;
    const retryByRoute = async () => {
      if (!onResultRoute()) { resultSince = 0; return null; }
      const now = Date.now();
      if (!resultSince) resultSince = now;
      if (now - Math.max(resultSince, lastActionAt) < LOOP_CONFIG.resultFallbackMs) return 'wait';
      resultSince = now;
      retryWaits += 1;
      if (retryWaits > LOOP_CONFIG.maxRetryWaits) {
        // Kept for the resume: a reload loses lastStart.
        const keep = await recoverSetupParams();
        if (keep) writeJson(SETUP_KEY, keep);
        reloadGame(`waited for Retry ${retryWaits} times`);
        retryWaits = 0;
        return 'wait';
      }
      const params = await recoverSetupParams();
      if (!params) {
        loopLog(`  waiting for Retry (${retryWaits}/${LOOP_CONFIG.maxRetryWaits}), no recorded quest to go back to`, 'err');
        return 'wait';
      }
      setupParams = params;
      navigateToSetup(params);
      return `no Retry drawn (${retryWaits}/${LOOP_CONFIG.maxRetryWaits}): navigate to setup`;
    };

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

    // Setup screen, one step per tick (elem.py's eido_pick -> eido_choose ->
    // go_to_quest). Touching a supporter row is the client's own sequence:
    //   delegate.supportSummonTabElementType = listController.getSeletedTabIndex()
    //   delegate._touchSupportSummonPanel(row, row.getUserData())
    // which opens party_change with the remembered party; btn_blue = Go to Quest.
    const setupTouched = new Set();

    const setupStep = async () => {
      const scene = runningScene();
      const delegate = scene?._delegate;
      const party = findVisibleWidget('party_change');
      if (party) {
        const go = findVisibleWidget('btn_blue', party);
        if (!go || !underCap(go)) return null;
        const moved = await switchDifficulty(setupParamsFromScene() || setupParams);
        if (moved || loopState.abort) return moved;
        const short = await topUpAp(setupParamsFromScene() || setupParams);
        if (short) { halt(`out of AP (${short})`); return null; }
        return pressCapped(go) ? 'party_change/btn_blue (Go to Quest)' : null;
      }

      const key = scene?.__instanceId ?? scene;
      if (setupTouched.has(key)) return null;
      const { controller, panels } = supporterPanels();
      if (!panels.length) return null;
      const panel = panels[LOOP_CONFIG.supporterIndex] || panels[0];
      delegate.supportSummonTabElementType = controller.getSeletedTabIndex();
      delegate._touchSupportSummonPanel(panel, panel.getUserData());
      setupTouched.add(key);
      const name = panel.getUserData()?.summon_info?.name;
      return `supporter row ${panels.indexOf(panel)}${name ? ` (${name})` : ''}`;
    };

    // ---------------------------------------------------------------- loop --

    const counted = new Set();
    let battleSeen = null;       // { id, outcomeAt }
    // The main loop flips to 'complete' only after its own walk-out, when the
    // scene is usually gone, so the outcome is mostly read from here.
    let lastBattleId = null;
    let lastBattleEndAt = 0;
    let lastActionAt = 0;
    let stallLogged = false;
    let setupSceneLogged = false;

    function noteQuestStart() {
      if (lastStart.seq === lastStart.seen) return;
      lastStart.seen = lastStart.seq;
      const refused = lastStart.body?.cannot_progress_info;
      if (refused) {
        // has_quest_in_progress: the client walks into the open quest's battle,
        // which is fought out as usual.
        loopLog(`  start refused: ${refused.data?.reason || refused.type}`, 'err');
        return;
      }
      loopState.runs += 1;
      apOkAt = 0;
      if (loopState.running) store.set(RUN_KEY, String(loopState.runs));
      if (setupParams && String(setupParams.quest_id) !== String(lastStart.questId)) {
        setupParams = setupParamsFromScene();
      }
      rememberBattle(lastStart.body?.next_info?.id, null);
      if (!setupParams) {
        const questId = lastStart.questId;
        recoverSetupParams().then((p) => {
          if (!p || setupParams || !loopState.running || String(p.quest_id) !== String(questId)) return;
          setupParams = p;
          writeJson(SETUP_KEY, p);
          loopLog(`  way back rebuilt for quest ${questId}`);
        }, () => {});
      }
      loopLog(`run ${loopState.runs}: quest ${lastStart.questId} -> battle ${lastStart.body?.next_info?.id ?? '?'}`);
      renderStats();
    }

    function recordOutcome(battleId) {
      const outcome = battleOutcome(battleId);
      if (!outcome || counted.has(String(battleId))) return outcome;
      counted.add(String(battleId));
      if (String(readJson(BATTLE_KEY)?.battleId) === String(battleId)) store.del(BATTLE_KEY);
      if (outcome === 'win') { loopState.wins += 1; loopState.defeatStreak = 0; }
      else if (outcome === 'defeat') { loopState.defeats += 1; loopState.defeatStreak += 1; }
      loopLog(`  battle ${battleId}: ${outcome}`, outcome === 'defeat' ? 'err' : '');
      renderStats();
      return outcome;
    }

    // Fast: no wait between abilities while the loop runs. Set on the live
    // CONFIG and put back on stop; the descriptor is kept, so a Leecher getter
    // survives. Off by default: 0 ms fights got the account banned.
    let abilityDelaySaved = null;   // { cfg, desc }
    const setFastAbility = (on) => {
      const cfg = self.config;
      if (on && cfg && !abilityDelaySaved) {
        abilityDelaySaved = { cfg, desc: Object.getOwnPropertyDescriptor(cfg, 'abilityDelayMs') };
        Object.defineProperty(cfg, 'abilityDelayMs', {
          configurable: true, enumerable: true, writable: true, value: 0
        });
        loopLog('  ability delay: 0 (fast)');
      } else if (!on && abilityDelaySaved) {
        Object.defineProperty(abilityDelaySaved.cfg, 'abilityDelayMs', abilityDelaySaved.desc);
        abilityDelaySaved = null;
        loopLog('  ability delay restored');
      }
    };

    // No summon: Auto calls no eidolon while the loop runs; put back on stop
    // like Fast.
    let autoSummonSaved = null;   // { cfg, value }
    const setNoSummon = (on) => {
      const cfg = self.config;
      if (on && cfg && !autoSummonSaved) {
        autoSummonSaved = { cfg, value: cfg.autoSummon };
        cfg.autoSummon = false;
        loopLog('  eidolons: not used');
      } else if (!on && autoSummonSaved) {
        autoSummonSaved.cfg.autoSummon = autoSummonSaved.value;
        autoSummonSaved = null;
        loopLog('  eidolons: restored');
      }
    };

    // The main loop fights and walks out; this records the outcome and presses
    // next/OK if the scene outstays exitGraceMs.
    function battleStep(battleId) {
      if (battleSeen?.id !== battleId) {
        battleSeen = { id: battleId, outcomeAt: null };
        lastBattleId = battleId;
        if (!counted.has(String(battleId))) rememberBattle(battleId, runningScene()?.getQuestType?.());
        setPhase(`battle ${battleId}`, true);
        setFastAbility(loopState.fast);
        setNoSummon(loopState.noSummon);
      }
      const outcome = recordOutcome(battleId);
      if (!outcome) {
        if (String(self.lastBattleId) === String(battleId) && self.status === 'holding') {
          setPhase(`battle ${battleId}: party down, holding for the raid to end`, true);
        }
        return null;
      }
      if (!battleSeen.outcomeAt) {
        battleSeen.outcomeAt = Date.now();
        lastBattleEndAt = Date.now();
        setPhase(`battle ${battleId}: ${outcome}, leaving`, true);
      }
      if (Date.now() - battleSeen.outcomeAt < LOOP_CONFIG.exitGraceMs) return null;
      // Live raid defeat: pressing would act in the fight. The hold has it.
      if (self.result?.post?.live) return null;
      return pressAdvanceCapped(true);
    }

    function shouldStop() {
      if (LOOP_CONFIG.maxRuns > 0 && loopState.runs >= LOOP_CONFIG.maxRuns) {
        return `reached maxRuns (${LOOP_CONFIG.maxRuns})`;
      }
      if (LOOP_CONFIG.maxDefeatStreak > 0 && loopState.defeatStreak >= LOOP_CONFIG.maxDefeatStreak) {
        return `${loopState.defeatStreak} defeats in a row`;
      }
      return null;
    }

    // At most one press per tick.
    async function tick() {
      quickPoll = false;
      try { watchQuestStarts(); } catch (_) { /* not ready on this screen */ }
      try { watchRouter(); } catch (_) { /* not ready on this screen */ }
      noteQuestStart();

      const battleId = screenBattleId();
      if (battleId != null) { retryWaits = 0; return battleStep(battleId); }
      if (battleSeen) {
        // Just left a battle: open the reward window.
        battleSeen = null;
        lastBattleEndAt = Date.now();
        setPhase('result screens', true);
      }
      if (lastBattleId != null && recordOutcome(lastBattleId)) lastBattleId = null;

      notePopups();

      const ap = pressApPopup();
      if (ap) {
        loopLog(`  ${ap.action}: ${ap.detail}`, ap.action === 'declined' ? 'err' : '');
        if (ap.action === 'declined') halt(`out of AP (${ap.detail})`);
        return true;
      }
      const ack = pressAckPopup();
      if (ack) return ack;

      // Count the last battle's outcome before anything that starts another
      // run.
      if (lastBattleId != null
          && Date.now() - lastBattleEndAt < LOOP_CONFIG.outcomeWaitMs) {
        noteRetry();
        quickPoll = true;
        setPhase(`waiting for battle ${lastBattleId}'s outcome`, true);
        return null;
      }
      const why = shouldStop();
      if (why) { halt(why); return null; }

      const confirmed = pressStartConfirm();
      if (confirmed) return confirmed;

      if (onSetupScreen()) {
        retryWaits = 0;
        const fromScene = setupParamsFromScene();
        if (!fromScene && !setupSceneLogged) {
          setupSceneLogged = true;
          loopLog(`  setup screen without routerParams (${String(location.hash).slice(0, 60)}), way back: ${setupParams?.quest_id ?? 'none'}`, 'err');
        }
        setupParams = fromScene || setupParams;
        setPhase('setup: supporter / party', true);
        return setupStep();
      }

      const retry = await pressRetry();
      // Popups only meanwhile: the result screen's own buttons are left alone.
      if (retry === 'wait') { setPhase('result: waiting to retry', true); return pressAdvanceCapped(false); }
      if (retry) { retryWaits = 0; setPhase('result: retry', true); return retry; }
      const routed = await retryByRoute();
      if (routed === 'wait') { setPhase('result: waiting for Retry', true); return pressAdvanceCapped(false); }
      if (routed) { setPhase('result: retry', true); return routed; }

      return pressAdvanceCapped(Date.now() - lastBattleEndAt < LOOP_CONFIG.rewardWindowMs);
    }

    // Go to the setup screen if its params were recorded; else log the screen
    // once.
    async function onStall() {
      const params = await recoverSetupParams();
      if (params) {
        setupParams = params;
        loopLog(`  nothing to press for ${Math.round(LOOP_CONFIG.stallMs / 1000)}s - back to the quest's setup screen`);
        try { navigateToSetup(params); } catch (err) {
          loopLog(`  setup navigation failed: ${String(err).slice(0, 120)}`, 'err');
        }
        return;
      }
      if (stallLogged) return;
      stallLogged = true;
      const roots = visiblePopupNodes().concat([runningScene()]);
      const names = roots.flatMap((r) => popupButtons(r).map((b) => b.name));
      loopLog(`  stuck: no Retry and no recorded quest. Buttons: ${names.join(', ') || 'none'}`, 'err');
      loopLog('  open the quest once by hand (its supporter screen), or run khQuestLoop.inspect()', 'err');
    }

    async function runLoop() {
      lastActionAt = Date.now();
      while (!loopState.abort) {
        let did = null;
        try { did = await tick(); } catch (err) {
          loopLog(`  tick failed: ${String(err).slice(0, 160)}`, 'err');
        }
        if (loopState.abort) break;
        if (did) {
          if (typeof did === 'string') loopLog(`  ${did}`);
          lastActionAt = Date.now();
          stallLogged = false;
          await sleep(LOOP_CONFIG.stepDelayMs);
        } else if (screenBattleId() != null) {
          lastActionAt = Date.now();
        } else if (Date.now() - lastActionAt > LOOP_CONFIG.stallMs) {
          try { await onStall(); } catch (err) {
            loopLog(`  stall recovery failed: ${String(err).slice(0, 120)}`, 'err');
          }
          lastActionAt = Date.now();
        }
        await sleep(quickPoll && !did ? LOOP_CONFIG.pollMs : LOOP_CONFIG.tickMs);
      }
    }

    // ------------------------------------------------------- error recovery --

    // Kept across a reload: the open battle, the setup params, recent reloads.
    const BATTLE_KEY = 'khQuestLoop.battle';
    const SETUP_KEY = 'khQuestLoop.setup';
    const RELOADS_KEY = 'khQuestLoop.reloads';
    const readJson = (k) => { try { return JSON.parse(store.get(k) || 'null'); } catch (_) { return null; } };
    const writeJson = (k, v) => store.set(k, JSON.stringify(v));

    // What the log's "run N: quest Q -> battle B" line says, kept for a reload.
    function rememberBattle(battleId, questType) {
      if (battleId == null || !loopState.running) return;
      const prev = readJson(BATTLE_KEY) || {};
      const same = String(prev.battleId) === String(battleId);
      const body = lastStart.body;
      const fromStart = String(body?.next_info?.id) === String(battleId);
      writeJson(BATTLE_KEY, {
        battleId,
        aQuestId: fromStart ? body.a_quest_id : (same ? prev.aQuestId : null),
        questId: fromStart ? lastStart.questId : (same ? prev.questId : null),
        questType: questType ?? (fromStart ? lastStart.questType : null) ?? (same ? prev.questType : null),
        optionId: fromStart ? body.option_id ?? null : (same ? prev.optionId : null),
        at: Date.now()
      });
      if (setupParams) writeJson(SETUP_KEY, setupParams);
    }

    // Same texts as the Leecher. 401/440: "Session error / Connection failed",
    // componentCache aborted_connection set, later requests unanswered. 408: "A
    // server error occured", OK retries.
    const ERROR_TEXT = /session error|connection failed|server error occur/i;
    const errorPopup = () =>
      visiblePopupNodes().find((p) => ERROR_TEXT.test(nodeTexts(p).join(' ')));
    const connectionAborted = () => {
      try { return !!kh.createInstance('componentCache').get('aborted_connection'); } catch (_) { return false; }
    };
    // Bypass DL (new_idea) opens app.html as its own tab, so this is the tab.
    const topLevel = () => { try { return window.top === window; } catch (_) { return false; } };

    let reloading = false;
    function reloadGame(why) {
      const now = Date.now();
      const recent = (readJson(RELOADS_KEY) || []).filter((t) => now - t < LOOP_CONFIG.reloadWindowMs);
      if (recent.length >= LOOP_CONFIG.maxReloads) {
        halt(`still failing after ${recent.length} reloads (${why})${topLevel()
          ? ' - session likely dead: reopen the game from Nutaku with Bypass DL' : ''}`);
        return;
      }
      writeJson(RELOADS_KEY, recent.concat(now));
      reloading = true;
      loopLog(`reloading the ${topLevel() ? 'tab' : 'game'}: ${why}`, 'err');
      // Without the #! route: booted on a route, the screen gets none of the params
      // it was opened with and errors (recorded on the quest screens). Bypass DL
      // hands the stored session over again on the fresh load.
      const bare = location.pathname + location.search;
      if (topLevel()) { location.replace(bare); return; }
      // In the Nutaku frame the wrapper's own reload brings a fresh session; a
      // cross-origin frame can't reload the tab.
      try { kh.postMessage('reload'); } catch (_) { location.replace(bare); }
      setTimeout(() => location.replace(bare), 15000);
    }

    // Last successful API response (any script's or the client's), on window so
    // both loop copies share one hook. XHR and fetch both covered: which one the
    // client's HttpConnection uses isn't recorded.
    const API_URL = /\/v1\//;
    function watchNetwork() {
      if (window.__khNetWatch) return;
      window.__khNetWatch = true;
      window.__khNetOkAt = 0;
      const ok = (url, status) => {
        if (status >= 200 && status < 400 && API_URL.test(String(url || ''))) window.__khNetOkAt = Date.now();
      };
      const send = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...args) {
        try { this.addEventListener('loadend', () => ok(this.responseURL, this.status)); } catch (_) { /* never break a request */ }
        return send.apply(this, args);
      };
      if (typeof window.fetch === 'function') {
        const fetch = window.fetch;
        window.fetch = function (...args) {
          const out = fetch.apply(this, args);
          out.then((res) => ok(res.url, res.status), () => {});
          return out;
        };
      }
    }

    // The popup is modal for real taps only: the scripts press, navigate and fight
    // through the client's API, so play went on under it (recorded, loop and
    // hoster alike). A popup with API responses after it is a single failed
    // request, often a script's own poll: OK (a 408's OK retries it). Only an
    // error with no response for errorReloadMs reloads. Not loop actions: the loop
    // counts every battle tick as one, and may be pressing the popup itself.
    // Session error is left up: its OK posts "reload", which in the Nutaku frame
    // reloads the game mid-battle.
    let errorSince = 0;
    let stalePressedAt = 0;
    function watchErrors() {
      if (!loopState.running || reloading) { errorSince = 0; return; }
      const popup = errorPopup();
      const aborted = connectionAborted();
      if (!popup && !aborted) {
        if (errorSince) loopLog('  error cleared, carrying on');
        errorSince = 0;
        return;
      }
      const text = popup ? nodeTexts(popup).join(' ') : '';
      const what = popup ? `"${text.slice(0, 90)}"` : 'connection aborted';
      const now = Date.now();
      if (!errorSince) {
        errorSince = now;
        loopLog(`error: ${what} - reloading in ${Math.round(LOOP_CONFIG.errorReloadMs / 1000)}s if nothing moves under it`, 'err');
        return;
      }
      const aliveAt = aborted ? 0 : window.__khNetOkAt || 0;
      if (now - Math.max(errorSince, aliveAt) >= LOOP_CONFIG.errorReloadMs) { reloadGame(what); return; }
      if (aliveAt <= errorSince || /session error/i.test(text) || now - stalePressedAt < 5000) return;
      stalePressedAt = now;
      const okBtn = ['blue_btn', 'btn_ok', 'btn_blue'].map((n) => findVisibleWidget(n, popup)).find(Boolean);
      if (okBtn && pressWidget(okBtn)) loopLog(`  game still running under ${what} - pressed its OK`);
    }

    // After a reload: back into the battle the loop was in, as the client does with
    // next_info after /start. If it doesn't come up, the setup screen's start is
    // refused with has_quest_in_progress and the client walks in itself.
    async function reenterBattle() {
      const saved = readJson(BATTLE_KEY);
      if (!saved?.battleId) return;
      if (Date.now() - saved.at > 2 * 3600000) { store.del(BATTLE_KEY); return; }
      const info = kh.createInstance('aQuestInfo');
      await info.get(true);
      const open = info.getInProgressQuest();
      if (!open) {
        loopLog(`  battle ${saved.battleId}: quest closed during the reload`);
        store.del(BATTLE_KEY);
        return;
      }
      if (saved.aQuestId != null && String(open.a_quest_id) !== String(saved.aQuestId)) {
        loopLog(`  open quest ${open.a_quest_id} isn't battle ${saved.battleId}'s, not re-entering`, 'err');
        store.del(BATTLE_KEY);
        return;
      }
      const params = {
        a_battle_id: saved.battleId,
        option_id: saved.optionId ?? null,
        a_quest_id: saved.aQuestId ?? open.a_quest_id,
        quest_id: saved.questId ?? open.quest_id,
        quest_type: saved.questType ?? open.type
      };
      loopLog(`  re-entering battle ${saved.battleId}`);
      setPhase(`re-entering battle ${saved.battleId}`, true);
      kh.createInstance('router').navigate(
        'battle', params, Object.assign({ ignoreImplicitRoute: false }, params));
      const deadline = Date.now() + LOOP_CONFIG.reenterWaitMs;
      while (Date.now() < deadline && !loopState.abort) {
        if (String(screenBattleId()) === String(saved.battleId)) return;
        await sleep(500);
      }
      const back = loopState.abort ? null : await recoverSetupParams();
      if (!back) return;
      setupParams = back;
      loopLog(`  battle ${saved.battleId} didn't come up - via the setup screen`, 'err');
      navigateToSetup(back);
    }

    function halt(reason) {
      if (loopState.abort) return;
      loopState.stopReason = reason;
      loopState.abort = true;
      store.del(RUN_KEY);
      store.del(BATTLE_KEY);
      store.del(SETUP_KEY);
      store.del(HOME_KEY);
      loopLog(`stopping: ${reason}`, 'err');
    }

    // A resume after a reload picks up the count under RUN_KEY.
    async function startLoop(resume = false) {
      if (disabled || loopState.running) return;
      if (!apiReady()) { loopLog('game not ready in this frame', 'err'); return; }
      if (window.khHost?.state?.running) { loopLog('the raid hoster is running - stop it first', 'err'); return; }
      if (rec.armed) { loopLog('REC is on - stop it first', 'err'); return; }
      // Auto only: a script pauses on anything unexpected (stalling the loop),
      // Off leaves battles to the player. setMode refuses others while running.
      if (control.mode !== 'auto') {
        loopLog(`mode ${control.mode} -> auto: the loop fights in Auto only`);
        setMode('auto');
      }
      LOOP_CONFIG.maxRuns = loopState.maxRunsSetting;
      loopState.running = true;
      loopState.abort = false;
      loopState.stopReason = null;
      loopState.runs = resume ? (Number(store.get(RUN_KEY)) || 0) : 0;
      loopState.wins = 0;
      loopState.defeats = 0;
      loopState.defeatStreak = 0;
      loopState.refillsLeft = LOOP_CONFIG.refillAp ? LOOP_CONFIG.maxRefills : 0;
      store.set(RUN_KEY, String(loopState.runs));
      paint();
      renderStats();
      setupParams = onSetupScreen() ? setupParamsFromScene() : null;
      if (resume && !setupParams) setupParams = readJson(SETUP_KEY);
      homeQuestId = resume ? store.get(HOME_KEY) : null;
      ladderCache = null;
      retryWaits = 0;
      setupSceneLogged = false;
      const target = LOOP_CONFIG.maxRuns > 0 ? `${LOOP_CONFIG.maxRuns} run(s)` : 'until Stop';
      loopLog(`loop started (${target})`);
      try {
        if (resume) {
          try { await reenterBattle(); } catch (err) {
            loopLog(`  re-entering the battle failed: ${String(err).slice(0, 120)}`, 'err');
          }
        }
        await runLoop();
      } finally {
        setFastAbility(false);
        setNoSummon(false);
        loopState.running = false;
        setPhase(loopState.stopReason ? `stopped: ${loopState.stopReason}` : 'idle');
        loopLog(`stopped after ${loopState.runs} run(s): ${loopState.wins} won, ${loopState.defeats} lost`);
        refreshPoints();
      }
    }

    // A battle in progress is still fought out by the main loop.
    function stopLoop() {
      if (!loopState.running) return;
      halt('stopped by you');
    }

    // ------------------------------------------------------------------ UI --

    // Own log, apart from the Ability tab's; errors marked (one-colour box).
    const logLines = [];
    function loopLog(msg, cls = '') {
      const text = `${new Date().toLocaleTimeString()}  ${cls === 'err' ? '✗ ' : ''}${msg}`;
      console.log(`[Kamihime loop] ${msg}`);
      logLines.push(text);
      while (logLines.length > 200) logLines.shift();
      if (!els.log) return;
      setLogText(els.log, logLines.join('\n'));
    }

    // Rebuilt with the panel (overlay.ensure()). tabDot: the tab button's dot.
    function mountUI(box, tabDot) {
      const label = 'color:#999;';
      const value = 'color:#eee;font-weight:normal;';
      els.ap = el('b', value, loopState.ap);
      els.runs = el('b', value);
      els.max = el('input', `${FIELD}width:44px;`);
      els.max.type = 'number';
      els.max.min = '0';
      els.max.step = '1';
      els.max.title = 'Runs to do, 0 = until Stop';
      els.max.value = String(loopState.maxRunsSetting);
      // Editable mid-run: shouldStop() reads maxRuns every tick.
      els.max.addEventListener('change', () => {
        const n = Math.floor(Number(els.max.value));
        loopState.maxRunsSetting = Number.isFinite(n) && n > 0 ? n : 0;
        els.max.value = String(loopState.maxRunsSetting);
        store.set(MAX_RUNS_KEY, String(loopState.maxRunsSetting));
        if (loopState.running) {
          LOOP_CONFIG.maxRuns = loopState.maxRunsSetting;
          renderStats();
        }
      });
      // Both read at every check, so editable mid-run.
      els.fallback = el('input', 'margin:0;');
      els.fallback.type = 'checkbox';
      els.fallback.checked = LOOP_CONFIG.itemFallback;
      els.fallback.title = 'Event raid: out of the required item, go down a difficulty';
      els.fallback.addEventListener('change', () => {
        LOOP_CONFIG.itemFallback = els.fallback.checked;
        store.set(FALLBACK_KEY, LOOP_CONFIG.itemFallback ? '1' : '0');
      });
      els.returnAt = el('input', `${FIELD}width:56px;`);
      els.returnAt.type = 'number';
      els.returnAt.min = '0';
      els.returnAt.step = '1';
      els.returnAt.title = 'Back to the starting difficulty once the item reaches this, 0 = stay down';
      els.returnAt.value = String(LOOP_CONFIG.itemReturnAt);
      els.returnAt.addEventListener('change', () => {
        const n = Math.floor(Number(els.returnAt.value));
        LOOP_CONFIG.itemReturnAt = Number.isFinite(n) && n > 0 ? n : 0;
        els.returnAt.value = String(LOOP_CONFIG.itemReturnAt);
        store.set(RETURN_AT_KEY, String(LOOP_CONFIG.itemReturnAt));
      });
      els.returnTo = el('select', FIELD);
      for (const [v, text] of [['ragnarok', 'Ragnarok'], ['ragnarok+', 'Ragnarok+'], ['start', 'start diff']]) {
        const o = el('option', '', text);
        o.value = v;
        els.returnTo.append(o);
      }
      els.returnTo.title = 'Difficulty to go back up to';
      els.returnTo.value = LOOP_CONFIG.itemReturnTo;
      els.returnTo.addEventListener('change', () => {
        LOOP_CONFIG.itemReturnTo = els.returnTo.value;
        store.set(RETURN_TO_KEY, LOOP_CONFIG.itemReturnTo);
      });
      els.fast = el('button', BUTTON, 'Fast');
      els.fast.title = 'No delay between abilities (0 s) while the loop runs';
      // abilityDelayMs is read at every wait, so a mid-run toggle applies at once.
      els.fast.onclick = () => {
        loopState.fast = !loopState.fast;
        store.set(FAST_KEY, loopState.fast ? '1' : '0');
        if (loopState.running) setFastAbility(loopState.fast);
        paint();
      };
      els.noSummon = el('button', BUTTON, 'No summon');
      els.noSummon.title = "Auto calls no eidolon while the loop runs, as the game's own auto";
      // readySummon reads CONFIG every turn, so a mid-run toggle applies at once.
      els.noSummon.onclick = () => {
        loopState.noSummon = !loopState.noSummon;
        store.set(NO_SUMMON_KEY, loopState.noSummon ? '1' : '0');
        if (loopState.running) setNoSummon(loopState.noSummon);
        paint();
      };
      els.go = el('button', BUTTON);
      els.go.onclick = () => (loopState.running ? stopLoop() : startLoop());
      els.copy = el('button', BUTTON, 'Copy log');
      els.copy.onclick = copyLog;
      els.phase = el('div', 'flex:1;min-width:0;color:#999;overflow:hidden;'
        + 'text-overflow:ellipsis;white-space:nowrap;');

      els.log = el('pre', 'margin:0;padding:4px 6px;white-space:pre-wrap;overflow:auto;'
        + 'flex:1;min-height:60px;max-height:40vh;color:#9cf;');
      setLogText(els.log, logLines.join('\n'));

      const head = el('div', 'display:flex;flex-direction:column;gap:4px;padding:4px 6px;'
        + 'border-bottom:1px solid #444;');
      const top = el('div', 'display:flex;gap:5px;align-items:center;');
      top.append(el('span', label, 'AP'), els.ap, el('span', label, 'Runs'), els.runs,
        el('span', 'flex:1;'), el('span', label, 'runs to do'), els.max, els.fast, els.noSummon, els.go);
      const bottom = el('div', 'display:flex;gap:5px;align-items:center;');
      bottom.append(els.phase, els.copy);
      // div, not label: a label's click would toggle the checkbox from the select.
      const items = el('div', 'display:flex;gap:5px;align-items:center;flex-wrap:wrap;');
      items.append(els.fallback, el('span', label, 'Out of item: lower diff; back to'),
        els.returnTo, el('span', label, 'at'), els.returnAt);
      head.append(top, items, bottom, el('div', 'color:#777;',
        'Auto only: Start switches to Auto; Script, Off and REC wait for Stop. 0 runs = until Stop.'));
      box.replaceChildren(head, els.log);
      els.dot = tabDot;
      els.box = box;
      paint();
      renderStats();
    }

    function paint() {
      if (!els.box) return;
      els.go.textContent = loopState.running ? 'Stop' : 'Start loop';
      els.go.style.background = loopState.running ? '#a33' : '#444';
      els.go.disabled = disabled;
      els.fast.style.background = loopState.fast ? '#2a6' : '#444';
      els.noSummon.style.background = loopState.noSummon ? '#2a6' : '#444';
      els.dot.style.background = !loopState.running ? '#555'
        : loopState.busy ? '#c84' : '#2a6';
      els.phase.textContent = loopState.phase;
      els.phase.title = loopState.phase;
      els.phase.style.color = loopState.stopReason && !loopState.running ? '#f77' : '#999';
    }

    function setPhase(text, busy = false) {
      loopState.phase = text;
      loopState.busy = busy;
      paint();
    }

    function renderStats() {
      if (!els.box) return;
      els.runs.textContent = LOOP_CONFIG.maxRuns > 0 && loopState.running
        ? `${loopState.runs}/${LOOP_CONFIG.maxRuns}` : String(loopState.runs);
      els.ap.textContent = loopState.ap;
    }

    async function refreshPoints() {
      try {
        const pts = await questPoints();
        loopState.ap = `${pts.ap ?? '--'}/${pts.max_ap ?? '--'}`;
        renderStats();
      } catch (_) { /* cosmetic */ }
    }

    async function copyLog() {
      const ok = await copyText(logLines.join('\n'));
      els.copy.textContent = ok ? `Copied ${logLines.length} lines` : 'Copy failed';
      setTimeout(() => { els.copy.textContent = 'Copy log'; }, 2000);
    }

    // Debug: what the screen exposes, hidden templates marked.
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
        battleId: screenBattleId(),
        onSetupScreen: onSetupScreen(),
        setupParams,
        popups: visiblePopupNodes().map((p) => ({
          name: p._name ?? null,
          buttons: popupButtons(p).map((b) => `${b.name}${b.enabled ? '' : ' (disabled)'}`)
        })),
        widgets: names
      };
    };

    // ------------------------------------------------------------- startup --

    const api = {
      start: startLoop, stop: stopLoop, CONFIG: LOOP_CONFIG, state: loopState, inspect, tick,
      get setupParams() { return setupParams; },
      set setupParams(p) { setupParams = p; }
    };

    // Not awaited: runs beside the main loop.
    const init = async () => {
      if (disabled) {
        setPhase('the standalone Quest Loop (or the panel) has the page - disable it to use this one');
        return;
      }
      setPhase('waiting for the game to load');
      while (!apiReady()) await sleep(2000);
      setPhase('idle');
      try { watchQuestStarts(); } catch (_) { /* re-armed every tick */ }
      try { watchRouter(); } catch (_) { /* re-armed every tick */ }
      watchNetwork();
      setInterval(watchErrors, 1000);
      window.khQuestLoop = api;
      refreshPoints();
      if (LOOP_CONFIG.resumeAfterReload && store.get(RUN_KEY)) {
        loopLog('resuming the loop that was running before the reload');
        startLoop(true);
      }
    };

    loopHooks.mount = mountUI;
    loopHooks.running = () => loopState.running;
    overlay.mountLoop();
    // Not a spread: it froze the setupParams getter's startup null.
    api.init = init;
    return api;
  })();

  // Console: khAbility.exit() / buttons() / party() / map(), record.start() / .stop() /
  // .list(); khAbility.loop (also window.khQuestLoop) is the quest loop.
  window.khAbility = {
    loop: questLoop,
    party: showParty, map: () => overlay.map(),
    exit: exitBattle, press: pressAdvance, tap: clickCanvas,
    buttons: screenButtons, advance: () => advanceButtons().map((n) => n._name),
    record: {
      start: startRecording, stop: () => stopRecording('stopped'), state: rec,
      list: loadRecordings
    },
    config: CONFIG, state: self
  };

  questLoop.init();

  while (true) {
    installRecorder();
    // REC whose battle is gone (lost, retreated, or a raid finished by others)
    // stops itself, or the panel stays in Off. Two polls in a row, so a
    // reload's scene swap isn't taken for leaving.
    if (rec.armed && rec.battleId != null) {
      if (currentBattleId() === rec.battleId) rec.missing = 0;
      else if ((rec.missing += 1) >= 2) stopRecording('left');
    }
    const scene = activeScene();
    overlay.ensure();
    followStory();
    if (control.mode !== 'off' && engageable(scene)) {
      const token = scene.__instanceId;
      const battleId = scene.getBattleId();
      if (self.lastSceneToken !== token && !settled.has(battleId)) {
        self.lastSceneToken = token;
        self.lastBattleId = battleId;
        // Drop the previous battle's result now: lastBattleId already points
        // here and the hoster reads the pair together.
        self.result = null;
        self.status = CONFIG.execute ? 'running' : 'dry-run';
        try {
          const result = await runBattle(scene);
          self.result = result;
          // Aborted runs stay eligible: a manual reload re-arms the bot.
          if (result.revived) {
            self.status = rearm(battleId, 'revived') ? 'resuming' : 'stalled';
          } else if (result.won || result.defeated || result.ended) {
            settled.add(battleId);
            self.status = 'complete';
          } else if (result.aborted || result.stopped) {
            // Stop waits for Resume / Từ đầu.
            self.status = result.stopped ? 'stopped' : 'aborted';
          } else {
            await sleep(CONFIG.resumeDelayMs);
            // Failures retire on a budget; a turn guard or cycle cap did no
            // reload, so re-arm.
            self.status = result.failed
              ? noteFailure(battleId, result.failureReason || 'request failed')
              : (rearm(battleId, result.turnGuard ? 'turn-guard'
                : result.stalled || 'no-terminal-outcome') ? 'resuming' : 'stalled');
          }
        } catch (error) {
          // Drop the previous run's result, or it reads as this battle's.
          self.result = null;
          self.error = String(error);
          console.error('[Kamihime]', error);
          await sleep(CONFIG.resumeDelayMs);
          self.status = noteFailure(battleId, `error: ${String(error)}`);
        }
        if (self.status === 'complete' || self.status === 'error') releaseBossScript();
      }
    }
    await sleep(CONFIG.pollMs);
  }
})();
