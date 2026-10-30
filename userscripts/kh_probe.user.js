// ==UserScript==
// @name         Kamihime Client Probe
// @namespace    local.kamihime.tools
// @version      0.5.1
// @description  Dump which game globals exist, what input arrives, and the tail of the client's XHR log.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/*
// @match        https://r.kamihimeproject.net/front/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';
  if (window.__khProbeInstalled) return;
  window.__khProbeInstalled = true;

  // Instrumentation has to be in place before the client runs, so it is
  // installed at document-start; the overlay waits for cocos to show up.
  const counts = { mousedown: 0, touchstart: 0, click: 0, pointerdown: 0 };
  Object.keys(counts).forEach((type) => {
    window.addEventListener(type, () => { counts[type] += 1; }, true);
  });

  let lastError = '-';
  window.addEventListener('error', (event) => {
    lastError = String(event.message || event.error || '').slice(0, 80);
  }, true);

  // A stalled title screen is usually a failed request, not a missed click.
  const calls = [];
  const open_ = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.addEventListener('loadend', () => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '').slice(0, 40);
      calls.push(this.status + ' ' + path);
      if (calls.length > 4) calls.shift();
    });
    return open_.apply(this, arguments);
  };

  const safe = (fn) => { try { return fn(); } catch (e) { return 'ERR:' + e.message; } };

  const start = () => {
    // The wrapper frame (nutaku_main_pc.html) has no cocos runtime and nothing
    // worth reporting, and its overlay sat on top of the game's own buttons.
    if (typeof cc === 'undefined') { setTimeout(start, 500); return; }

    // Whether the synthetic mouse events actually reach the engine, rather
    // than merely reaching the page, is the whole question.
    let handled = 0;
    const im = cc.inputManager;
    if (im && typeof im.handleTouchesBegin === 'function' && !im.__khHooked) {
      im.__khHooked = true;
      const begin = im.handleTouchesBegin.bind(im);
      im.handleTouchesBegin = function (touches) { handled += 1; return begin(touches); };
    }

    const box = document.createElement('pre');
    box.style.cssText = [
      'position:fixed', 'left:0', 'top:0', 'z-index:2147483647',
      'max-width:60vw', 'max-height:40vh', 'overflow:hidden',
      'pointer-events:none',
      'margin:0', 'padding:6px', 'background:rgba(0,0,0,.85)',
      'color:#0f0', 'font:11px/1.3 monospace', 'white-space:pre-wrap'
    ].join(';');
    document.documentElement.appendChild(box);

    const report = () => {
      const scene = safe(() => cc.director.getRunningScene());
      box.textContent = [
        'url      ' + location.pathname,
        'cc ' + typeof cc + '  kh ' + typeof kh
          + '  createInstance ' + safe(() => typeof kh.createInstance),
        'InABattles ' + safe(() => typeof kh.Api.InABattles),
        'battleWorld ' + safe(() => typeof kh.createInstance('battleWorld')),
        'getBattleId ' + safe(() => scene && typeof scene.getBattleId),
        'isMobile ' + safe(() => String(cc.sys.isMobile))
          + '  render ' + safe(() => (cc._renderType === cc.game.RENDER_TYPE_WEBGL ? 'webgl' : 'canvas')),
        'events   ' + Object.keys(counts).map((k) => k + '=' + counts[k]).join(' '),
        'error    ' + lastError,
        'inputMgr ' + safe(() => typeof cc.inputManager)
          + '  handleTouchesBegin=' + handled,
        'scene kids ' + safe(() => {
          const kids = scene && scene.getChildren ? scene.getChildren() : [];
          return kids.length + ':' + kids.slice(0, 4)
            .map((k) => (k.getName && k.getName()) || (k.__classname__ || '?')).join(',');
        }),
        'xhr      ' + (calls.length ? calls.join('\n         ') : 'none')
      ].join('\n');
    };

    report();
    setInterval(report, 2000);
  };

  start();
})();
