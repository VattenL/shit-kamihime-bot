// ==UserScript==
// @name         Kamihime Battle Reload
// @namespace    local.kamihime.tools
// @version      1.0.1
// @description  Programmatic reload / next-stage / end for the current battle. No hardcoded battle id.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-pc/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-pc/game/app.html*
// @run-at       document-idle
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';

  if (window.__khReloadInstalled) return;
  window.__khReloadInstalled = true;

  // Reload spam guard. NOT a delay: the first call fires immediately, and any
  // further call inside the window is dropped. A reload is a 6-request burst
  // (websocket_domain, start, gained_items, all_effect_id_list, 2x
  // help_request/possibility), so this caps a runaway loop. Normal play never
  // hits it -- observed human reload gaps are 16s at the very fastest.
  const MIN_INTERVAL_MS = 5000;
  const READY_TIMEOUT_MS = 30000; // how long waitReady() waits for the rebuilt scene

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hasGame = () => typeof cc !== 'undefined' && typeof kh !== 'undefined';

  // Battle scenes expose getBattleId(); other scenes (mypage, quest list) do not.
  const battleScene = () => {
    if (!hasGame()) return null;
    const scene = cc.director.getRunningScene();
    return scene && typeof scene.getBattleId === 'function' ? scene : null;
  };
  const world = () => {
    if (typeof kh?.createInstance !== 'function') throw new Error('kh not ready');
    return kh.createInstance('battleWorld');
  };


  // --- raid support ("rescue") requests -------------------------------------
  // Mirrors RaidHelpRequestStatus.requestHelp, which is what the btn_rescue /
  // btn_request_rescue checkbox popup calls. Server enforces a 5 min cooldown
  // per target; sending while on cooldown is a no-op that returns
  // status:"request_already_send".
  const HELP_TYPES = ['to_all', 'to_friends', 'to_union_members'];

  // Construct fresh rather than using the apiBattle DI singleton: KHApiBattle's
  // ctor snapshots getBattleId() from the running scene, so a cached instance
  // goes stale across battles.
  const battleApi = () => {
    if (!battleScene()) throw new Error('not in a battle scene');
    return new kh.Api.InABattles();
  };
  const helpStatus = () => {
    try { return kh.createInstance('raidHelpRequestStatus') || null; } catch (_) { return null; }
  };
  const unwrap = (res) => res?.body || res;
  const cooldownOf = (block) =>
    block && 'time_limit' in block ? Math.max(block.time_limit - Date.now() / 1000, 0) : 0;

  const help = {
    // Fresh possibility check. Returns the raw server block.
    status: async () => {
      const scene = battleScene();
      if (!scene) throw new Error('not in a battle scene');
      return unwrap(await battleApi().getHelpRequestPossibility(scene.getQuestType()));
    },

    // Per-target { status, cooldown } summary, plus raid_full.
    summary: async () => {
      const s = await help.status();
      const out = { raidFull: s.raid_full, targets: {} };
      for (const t of HELP_TYPES) {
        out.targets[t] = { status: s[t]?.status ?? null, cooldown: cooldownOf(s[t]) };
      }
      out.canSend = !s.raid_full && HELP_TYPES.some((t) => s[t]?.status === 'usable');
      return out;
    },

    canSend: async () => (await help.summary()).canSend,

    // Send the request. Defaults to all three targets, same as the popup with
    // every checkbox ticked. Pass {all,friends,union} to narrow it.
    // force=false skips the send when nothing is currently 'usable'.
    send: async ({ all = true, friends = true, union = true, force = false } = {}) => {
      const scene = battleScene();
      if (!scene) throw new Error('not in a battle scene');
      if (!force) {
        const s = await help.status();
        if (s.raid_full) return { skipped: 'raid_full' };
        all = all && s.to_all?.status === 'usable';
        friends = friends && s.to_friends?.status === 'usable';
        union = union && s.to_union_members?.status === 'usable';
        if (!all && !friends && !union) return { skipped: 'on_cooldown' };
      }
      // Prefer the game's own object so the popup/UI state updates with us.
      const hs = helpStatus();
      if (hs && typeof hs.requestHelp === 'function') {
        return unwrap(await hs.requestHelp(all, friends, union));
      }
      return unwrap(await battleApi().postHelpRequest(all, friends, union, scene.getQuestType()));
    },

    // "Relief subjugation" — the separate rescue-completion request.
    relief: async () => {
      const scene = battleScene();
      if (!scene) throw new Error('not in a battle scene');
      return unwrap(await battleApi().postReliefSubjugation(scene.getQuestType()));
    },
  };

  let lastAt = 0;
  let busy = false;

  // Mirrors KHRaidReloadButton._onReload -> KHReloadButton._onReload
  // -> BattleWorld.reloadBattle(isNextStage).
  // Everything resolves off the running scene, so it is battle-agnostic.
  const fire = (isNextStage) => {
    const scene = battleScene();
    if (!scene) throw new Error('not in a battle scene');
    const now = Date.now();
    if (busy || now - lastAt < MIN_INTERVAL_MS) return false;
    busy = true;
    lastAt = now;
    try {
      // Raid override: drop queued scenario playback and pubsub listeners first,
      // otherwise the rebuilt scene replays stale animations.
      try { kh.createInstance('scenarioPlayer').clearScenarioQueue(); } catch (_) {}
      try { kh.createInstance('pubsubBattle').removeAllEventListeners(); } catch (_) {}
      world().reloadBattle(isNextStage === true);
      return true;
    } finally {
      // reloadBattle tears the scene down; release the lock once the new one is up.
      setTimeout(() => { busy = false; }, MIN_INTERVAL_MS);
    }
  };

  const api = {
    // --- state ---
    get ready() { return battleScene() !== null; },
    get battleId() { return battleScene()?.getBattleId?.() ?? null; },
    get questType() { return battleScene()?.getQuestType?.() ?? null; },
    isReloaded: () => { try { return world().isReloaded(); } catch (_) { return false; } },

    // --- actions ---
    reload: () => fire(false),      // reload button
    nextStage: () => fire(true),    // "Next" button (_gotoNextStage)
    end: () => world().endBattle(), // finish battle

    // Refetch battle state WITHOUT rebuilding the scene. Cheap; use this when
    // you only need fresh numbers, not a visual reset.
    refresh: async () => {
      const scene = battleScene();
      if (!scene) throw new Error('not in a battle scene');
      const res = await new kh.Api.InABattles().getStart(scene.getQuestType());
      return res?.body || res;
    },

    // Press any cocos widget by name, no real mouse.
    // Mirrors kh.NextButton.emulateNextButtonPress.
    press: (widgetName) => {
      const ui = world()._battleUI || battleScene()?._battleUI;
      const wgt = ui?.getWidgetByName(widgetName);
      if (!wgt) throw new Error('widget not found: ' + widgetName);
      wgt.extractCurrentTouchEvent().emulateTouchEnded();
      return true;
    },

    // After reload() the scene is destroyed and rebuilt, so every kh object
    // reference you held is stale. Await this before touching the battle again.
    // NOTE: battleId is unchanged across a reload, so you cannot use it to
    // detect that the rebuild happened.
    waitReady: async (timeoutMs = READY_TIMEOUT_MS) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const scene = battleScene();
        if (scene && !busy) {
          try {
            if (world().characterAbilityList) return true;
          } catch (_) {}
        }
        await sleep(250);
      }
      throw new Error('waitReady timed out');
    },

    // reload() then wait for the rebuilt scene.
    help,

    reloadAndWait: async (timeoutMs) => {
      if (!fire(false)) return false;
      await sleep(500);
      await api.waitReady(timeoutMs);
      return true;
    },
  };

  window.khReload = api;

  // Ctrl+Shift+R inside the game frame.
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      try { api.reload(); } catch (err) { console.error('[khReload]', err); }
    }
  }, true);

  console.info('[khReload] ready — khReload.reload() / .nextStage() / .end() / .refresh() / .press(name)');
})();
