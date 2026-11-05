// ==UserScript==
// @name         Kamihime Client Probe
// @namespace    local.kamihime.tools
// @version      0.7.0
// @description  Dump which game globals exist, what input arrives, and the tail of the client's XHR log.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/*
// @match        https://r.kamihimeproject.net/front/*
// @match        https://www.nutaku.net/games/kamihime-r/*
// @match        https://gi.nutaku.com/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @inject-into  page
// ==/UserScript==

(() => {
  'use strict';
  if (window.__khProbeInstalled) return;
  window.__khProbeInstalled = true;

  const safe = (fn) => { try { return fn(); } catch (e) { return 'ERR:' + e.message; } };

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
  // Nutaku puts gameType/pc on the game server URL; the rest of the query
  // (code, id) is a session and stays out of the overlay.
  const calls = [];
  const describe = (url) => {
    const u = safe(() => new URL(String(url), location.href));
    if (typeof u !== 'object') return String(url).slice(0, 40);
    const keep = ['gameType', 'pc'].filter((k) => u.searchParams.has(k))
      .map((k) => k + '=' + u.searchParams.get(k)).join('&');
    return u.host.split('.')[0] + u.pathname.slice(0, 36) + (keep ? ' ?' + keep : '');
  };
  const record = (status, url, text) => {
    const hit = /support/i.test(text || '') ? '  << ' + text.match(/[^<>"]{0,40}support[^<>"]{0,20}/i)[0] : '';
    calls.push(status + ' ' + describe(url) + hit);
    if (calls.length > 6) calls.shift();
  };
  const open_ = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.addEventListener('loadend', () => {
      record(this.status, url, safe(() => (this.responseType === '' || this.responseType === 'text') ? this.responseText.slice(0, 4000) : ''));
    });
    return open_.apply(this, arguments);
  };
  const fetch_ = window.fetch;
  if (fetch_) {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url);
      return fetch_.apply(this, arguments).then((res) => {
        res.clone().text().then((text) => record(res.status, url, text.slice(0, 4000)), () => record(res.status, url, ''));
        return res;
      });
    };
  }

  // One small tag per frame the script got into, so "no overlay" can be told
  // apart from "not injected" (iOS Userscripts may skip cross-origin frames).
  const tag = document.createElement('div');
  tag.textContent = 'probe ' + location.pathname.split('/').slice(-3).join('/');
  tag.style.cssText = 'position:fixed;right:0;bottom:0;z-index:2147483647;pointer-events:none;'
    + 'padding:2px 4px;background:rgba(0,0,0,.7);color:#ff0;font:10px monospace';
  const showTag = () => (document.body || document.documentElement).appendChild(tag);
  if (document.documentElement) showTag(); else document.addEventListener('DOMContentLoaded', showTag);

  // Frames without cocos (Nutaku pages, the wrapper) only get a one-line-wide
  // strip at the bottom: which device Nutaku decided on and what it fetched.
  const lite = () => {
    tag.style.maxWidth = '100vw';
    tag.style.whiteSpace = 'pre-wrap';
    tag.style.left = '0';
    tag.textContent = [
      location.host.split('.')[0] + location.pathname.slice(0, 50),
      'ua ' + navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90),
      'platform ' + navigator.platform + '  touch ' + navigator.maxTouchPoints
        + '  gameType ' + safe(() => (window.playData || window.quickGIUserData || {}).gameType),
      ...calls
    ].join('\n');
  };

  let waited = 0;
  const start = () => {
    // The wrapper frame (nutaku_main_pc.html) has no cocos runtime and nothing
    // worth reporting, and its overlay sat on top of the game's own buttons.
    if (typeof cc === 'undefined') {
      waited += 500;
      if (waited >= 3000) lite();
      setTimeout(start, 500);
      return;
    }
    tag.remove();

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
        'ua       ' + navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 70),
        'screen   ' + innerWidth + 'x' + innerHeight + ' @' + devicePixelRatio,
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
