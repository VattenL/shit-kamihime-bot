// ==UserScript==
// @name         Kamihime Battle Speed (iOS)
// @namespace    local.kamihime.tools
// @version      1.0.1
// @description  Speed up battle animations through the cocos scheduler time scale.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/cocos2d-proj/components-sp/game/app.html*
// @match        https://r.kamihimeproject.net/front/cocos2d-proj/components-sp/game/app.html*
// @run-at       document-idle
// @grant        none
// @inject-into  page
// ==/UserScript==

// Built from kamihime_speed.user.js 1.0.1 by
// tools/build_userscripts_ios.py for Safari + Userscripts on the SP client.
// Edit the source and rebuild; changes made here are overwritten.

(() => {
  'use strict';

  if (window.__khSpeedInstalled) return;
  window.__khSpeedInstalled = true;

  const CONFIG = {
    speeds: [1, 2, 3, 4, 6, 8],
    // set() from the console takes anything in this range.
    min: 0.25,
    max: 20,
    battleOnly: true,
    pollMs: 500
  };
  const STORE_KEY = 'khSpeed';

  // Scales cc actions, spine and anything else stepped by the scheduler's dt.
  // The game's own setTimeout waits and audio run at normal speed.
  const scheduler = () => {
    try { return cc.director.getScheduler(); } catch (_) { return null; }
  };
  const inBattle = () => {
    try {
      const scene = cc.director.getRunningScene();
      return !!scene && typeof scene.getBattleId === 'function';
    } catch (_) { return false; }
  };

  const valid = (value) => Number.isFinite(value) && value >= CONFIG.min && value <= CONFIG.max;

  const load = () => {
    try {
      const value = Number(localStorage.getItem(STORE_KEY));
      return valid(value) ? value : 1;
    } catch (_) { return 1; }
  };
  const save = (value) => {
    try { localStorage.setItem(STORE_KEY, String(value)); } catch (_) {}
  };

  let speed = load();
  let applied = false;

  const button = document.createElement('div');
  Object.assign(button.style, {
    position: 'fixed', left: '6px', bottom: '6px', zIndex: 2147483647,
    padding: '2px 8px', font: 'bold 12px sans-serif', color: '#fff',
    background: 'rgba(0,0,0,.6)', border: '1px solid #888', borderRadius: '4px',
    cursor: 'pointer', userSelect: 'none'
  });
  const render = () => {
    button.textContent = `x${speed}`;
    button.style.borderColor = speed > 1 ? '#f80' : '#888';
  };

  const tick = () => {
    const sched = scheduler();
    if (!sched) return;
    const want = !CONFIG.battleOnly || inBattle() ? speed : 1;
    if (want === 1 && !applied) return;
    if (sched.getTimeScale() !== want) sched.setTimeScale(want);
    applied = want !== 1;
  };

  const set = (value) => {
    value = Number(value);
    if (!valid(value)) return false;
    speed = value;
    save(value);
    render();
    tick();
    return true;
  };

  // cocos listens for mouse events on the page; keep the button's own off it.
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']) {
    button.addEventListener(type, (event) => event.stopPropagation());
  }
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    const next = CONFIG.speeds.find((value) => value > speed) ?? CONFIG.speeds[0];
    set(next);
  });

  render();
  document.body.appendChild(button);
  setInterval(tick, CONFIG.pollMs);

  window.__kamihimeSpeed = {
    get: () => speed,
    set,
    timeScale: () => scheduler()?.getTimeScale?.() ?? null
  };
})();
