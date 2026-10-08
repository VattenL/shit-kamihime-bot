// ==UserScript==
// @name         Kamihime Touch Bridge
// @namespace    local.kamihime.tools
// @version      1.0.0
// @description  Feed touch input to the PC client, which only listens for mouse events.
// @match        https://gnkh-api-r.prod.nkh.dmmgames.com/front/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// ==/UserScript==

(() => {
  'use strict';
  if (window.__khTouchBridgeInstalled) return;
  window.__khTouchBridgeInstalled = true;

  // The Nutaku build is PC-only, so with a desktop user agent cc.sys.isMobile is
  // false and cocos registers mouse handlers only. Firefox on Android delivers
  // touch and pointer events, never mouse ones, so every tap is dropped by the
  // game. Re-dispatch each touch as the mouse event the engine is waiting for.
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

  const at = (event) => event.changedTouches && event.changedTouches[0];

  window.addEventListener('touchstart', (event) => {
    const touch = at(event);
    if (touch) send('mousedown', touch, 1);
  }, true);

  window.addEventListener('touchmove', (event) => {
    const touch = at(event);
    if (touch) send('mousemove', touch, 1);
  }, true);

  const release = (event) => {
    const touch = at(event);
    if (!touch) return;
    send('mouseup', touch, 0);
    send('click', touch, 0);
  };
  window.addEventListener('touchend', release, true);
  window.addEventListener('touchcancel', release, true);
})();
