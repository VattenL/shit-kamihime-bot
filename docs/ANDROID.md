# Running the ability bot on Android

`kamihime_ability_priority.android.user.js` is the phone port of
`kamihime_ability_priority.user.js`. The battle logic is identical; the port
only adds what a phone needs — a touch-to-mouse bridge — plus the findings
below about what Android actually requires.

Verified on a Firefox 156 / Android 17 (API 37) x86_64 emulator against the
Nutaku build of Kamihime Project R.

## Requirements

| | Required | Notes |
|---|---|---|
| Browser | **Firefox for Android** | Needs extension support. Chrome for Android has none. |
| Extension | **Tampermonkey** (5.5.0 tested) | Installed from addons.mozilla.org; it is on Firefox Android's supported list. |
| Script | `kamihime_ability_priority.android.user.js` | Matches `https://gnkh-api-r.prod.nkh.dmmgames.com/front/*`, runs at `document-start`. |
| Page setting | **Desktop site = ON** for the game tab | Mandatory, see "Why Desktop site is not optional". |
| Device RAM | ~3 GB free for the browser | The cocos tab alone measured ~2 GB RSS. |
| Account | Logged into Nutaku in that browser | The bot drives the client; it does not log in. |

Not required, despite being the first thing that looks necessary: a faked
screen size. The client boots fine at a stock 1080x2400 @420dpi phone
(CSS viewport ~360px) — the 960x640 canvas just scales down. No
`wm size` / `wm density` override is needed.

## Install

1. Install Firefox for Android, then Tampermonkey from
   `https://addons.mozilla.org/android/addon/tampermonkey/`.
2. Add the script. Either way works:

   - **Paste it.** Tampermonkey → Dashboard → **+** (new script) → select all,
     paste the contents of `kamihime_ability_priority.android.user.js`, save.
     Nothing else needed.
   - **Install from a URL**, which is worth the setup only if you expect to
     iterate on the file, since Tampermonkey can then pull updates: serve the
     repo with `python -m http.server 8765` and open
     `http://<host>:8765/userscripts/kamihime_ability_priority.android.user.js` in
     Firefox.
     Tampermonkey intercepts the `.user.js` URL and shows its install page.
     The host is `10.0.2.2` from an emulator, the PC's LAN address from a real
     phone. Note that `file://` does **not** trigger Tampermonkey, so a file
     copied onto the phone has to be pasted rather than opened.
3. Open the game, then turn on **⋮ → Desktop site** for that tab. The setting
   is per tab: a tab opened fresh starts with it off and the game will refuse
   to boot.

The script reports through `console.info` / `console.error` exactly like the
desktop one, and keeps its state on `window.__kamihimeAbilityPriority`. Neither
is readable on a phone without remote debugging — see **Diagnostics** below for
what to do when something looks wrong.

## Why Desktop site is not optional

Nutaku ships a PC-only build and gates it **server side**. `front/start.js`
does not build the game itself:

```js
nutakuApi.requestGameServer(start_url, {}, 'GET', true, gadgets.io.ContentType.TEXT)
  .done(function (response) { ... gameDiv.replaceWith(html); });
```

It asks the game server for markup and injects whatever comes back. With a
phone User-Agent the server returns "The current device used it not supported",
and cocos never loads — no `cc`, no `kh`, nothing for the bot to drive.

The choice is made from the real **User-Agent header**, which a page-context
userscript cannot change. That is why `CONFIG.spoofDesktop` (which masks
`navigator.userAgent` and friends) is off by default: it does not lift this
gate. It is kept for any build whose device check is client side.

## Why the touch bridge exists

With Desktop site on, the client believes it is on a PC, so `cc.sys.isMobile`
is false and cocos registers **mouse** handlers only. Firefox on Android
delivers touch and pointer events and never synthesises mouse ones, so every
tap is dropped by the game. Measured on the title screen:

```
events   mousedown=0  touchstart=2  click=0  pointerdown=2
```

The script re-dispatches each touch on the canvas as `mousedown` / `mousemove`
/ `mouseup` / `click`, after which the same taps register:

```
events   mousedown=4  touchstart=4  click=4  pointerdown=4
```

`kh_touch_bridge.user.js` does the same job standalone and claims the same
`window.__khTouchBridgeInstalled` flag, so having both installed is safe — one
tap never becomes two clicks.

## Frame layout (Nutaku build)

| Frame | Contents |
|---|---|
| `/front/nutaku_main_pc.html` | Wrapper. Has a `kh` of its own **without** `createInstance`. |
| `/front/cocos2d-proj/components-pc/top/app.html` | Title screen and news. `kh.Api.InABattles` and `battleWorld` are absent here. |
| `/front/cocos2d-proj/components-pc/game/app.html` | Lobby **and** battle. `kh.Api.InABattles` is a function, `battleWorld` an object. |

The DMM build puts the battle at the same `game/app.html` path, which is what
the desktop script's narrower `@match` targets. The Android port matches the
whole `/front/` tree instead and decides per frame at runtime, so a build that
moves the path does not silently disable it — frames without a battle just idle.

## Known limits

- **Not yet exercised in a real battle on Android.** Everything up to the
  lobby is verified: the client boots, the script runs in `game/app.html`, and
  the APIs it calls (`kh.Api.InABattles`, `battleWorld`) are present. The
  in-battle loop itself has only been proven on desktop.
- **Background throttling is untested.** An emulator screen never sleeps. On a
  real phone, Firefox throttles `setTimeout` in backgrounded tabs and with the
  screen off, which would stall `pollMs` / `abilityDelayMs`. Keep the tab in
  the foreground and the screen awake, or expect the loop to crawl.
- **Memory.** A 4 GB emulator went into swap thrash and became unresponsive
  with the game plus ~19 tabs open; 8 GB was comfortable. Keep tab count low.
- **Kiwi Browser does not work** on Android 15+ devices with 16KB memory
  pages: its Chromium is 4KB-aligned and `libchrome.so` dies on load with
  `SIGTRAP` before the UI appears. It has been discontinued since 2024, so this
  will not be fixed.
- **There is no mobile client to fall back to.** With a phone User-Agent the
  Nutaku build loads no `components-sp` bundle at all — unlike the DMM build,
  it has no SP client.

## Diagnostics

`kh_probe.user.js` is a read-only overlay for when something does not work on a
device with no console. Install it the same way. It paints the page with:
which globals exist in each frame, whether `kh.Api.InABattles` and
`battleWorld` are present, `cc.sys.isMobile` and the renderer, counters for
`mousedown` / `touchstart` / `click` / `pointerdown`, whether cocos's own
`inputManager.handleTouchesBegin` was reached, the running scene's children,
the last script error, and the tail of the client's XHR log with status codes.

Every claim in this document was read off that overlay.
