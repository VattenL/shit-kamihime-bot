# Kamihime Project Automation Bots

A collection of Python automation bots for Kamihime Project running in the Zen browser. Uses OpenCV template matching and pyautogui to automate repetitive in-game tasks.

## Requirements

- Python 3.8+
- Windows (uses `pygetwindow`, `pyautogui`)
- Zen browser with the game open

## Installation

```bash
python -m venv venv
.\venv\Scripts\activate
pip install opencv-python numpy mss pyautogui pygetwindow keyboard mouse pillow
```

For the API bots in `bots/api/`, which drive a real browser instead of the
screen:

```bash
pip install playwright
playwright install chromium
```

For the OCR-based `main.py`, also install:

```bash
pip install easyocr
# For GPU support: install PyTorch from https://pytorch.org/get-started/locally/
```

## Scripts

Screen-reading bots live in `bots/screen/`. They drive the game by matching
template images against the screen and moving the real cursor.

| Script                          | Description                                                  |
| ------------------------------- | ------------------------------------------------------------ |
| `bots/screen/raid.py`           | Auto join and battle raids from the raid list                |
| `bots/screen/host.py`           | Host raids across all 6 elements, then switches to `raid.py` |
| `bots/screen/elem.py`           | Farm element quests                                          |
| `bots/screen/gem.py`            | Farm gem quests                                              |
| `bots/screen/mat.py`            | Farm material quests                                         |
| `bots/screen/orc_event.py`      | Auto the orc event                                           |
| `bots/screen/tower_event.py`    | Auto the tower/union event                                   |
| `bots/screen/raid_turn_guard.py`| Raid bot that watches the turn counter                       |
| `bots/screen/main.py`           | Original OCR-based bot (legacy, uses easyocr)                |

API-driven bots live in `bots/api/`. They talk to the game's own JavaScript
through Playwright instead of reading the screen, so nothing depends on where
the window sits or what the display scale is.

| Script                   | Description                                               |
| ------------------------ | --------------------------------------------------------- |
| `bots/api/raid_api.py`   | API port of `raid.py`                                     |
| `bots/api/host_api.py`   | API port of `host.py`                                     |
| `bots/api/kh_browser.py` | Shared browser plumbing for both (not run directly)       |
| `bots/api/api_sniffer.py`| Records the game's network traffic to `api_dumps/`         |

Userscripts in `userscripts/` run inside the browser under Tampermonkey. See
`docs/ANDROID.md` for the phone port.

| Script                                           | Description                                |
| ------------------------------------------------ | ------------------------------------------ |
| `kamihime_host.user.js`                          | Hosts every available raid, per element    |
| `kamihime_quest_loop.user.js`                    | Re-runs one quest until Stop (`elem.py`)   |
| `kamihime_ability_priority.user.js`              | Fights a battle on a fixed ability order   |
| `kamihime_ability_priority.android.user.js`      | Phone port of the above                    |
| `kamihime_ability_priority.safari.user.js`       | Safari port of the above                   |
| `kamihime_reload.user.js`                        | Reload helper used by the API bots         |
| `kh_probe.user.js`, `kh_touch_bridge.user.js`    | Diagnostics and touch shim                 |

`tools/` holds one-off helpers: `check.py` (live capture preview),
`rescale_test.py` (template scale checker), `mouse_test.py`, `test.py`.

## Usage

1. Open the game in the Zen browser
2. Run the desired script:
   ```bash
   python bots/screen/raid.py
   python bots/screen/host.py
   python bots/screen/elem.py
   python bots/screen/gem.py
   python bots/screen/mat.py
   python bots/screen/orc_event.py
   python bots/screen/tower_event.py
   ```
   Paths in the bots are anchored to the repo, so it does not matter which
   directory you launch from.

### Without screen reading

`bots/api/host_api.py` is `host.py` with every pixel check replaced by a
question asked of the game's own JavaScript. It needs no window focus, no
calibration and no cursor, and it does not depend on a userscript manager.

Like `host.py`, it drains an element from the bottom up — host the easiest
raid still available, fight it, come back, repeat — keeps each element's top
raid, and only then moves to the next element.

```bash
python bots/api/host_api.py                          # read-only dry run
python bots/api/host_api.py --execute --inject       # host and clear
python bots/api/host_api.py --execute --inject --then-raid
python bots/api/host_api.py --leave-open             # host only, never fight
python bots/api/host_api.py --attach 9333            # drive a browser you already run
```

`--inject` loads `kamihime_ability_priority.user.js` through Playwright, so the
fighting works with no userscript manager installed. Without it (and without
`--leave-open`) the loop sits on the first battle forever, and it says so.

Log in once in the window it opens; the profile is kept in `.sniff-profile/`.
Zen cannot be driven — see `bots/api/kh_browser.py` for the browser matrix.
3. On first run (or after resolution change), the bot auto-calibrates by scanning for a known anchor image on screen
4. The bot locates the game window and starts automating

## Controls

- `ESC` — Kill the bot immediately
- `Space` — Pause / Resume (available in `raid.py`, `host.py`, `elem.py`, `orc_event.py`, `tower_event.py`, `mat.py`)

Both apply to the screen-reading bots only; the API bots stop on Ctrl-C.

## How It Works

`bots/screen/screen_grab.py` is the core library used by every screen-reading
bot. It provides:

- **Auto-calibration** — Detects screen resolution and computes a scale factor by matching a known anchor image at multiple sizes. Persisted in `.env` so it only recalibrates when resolution changes.
- **Template matching** — Uses `cv2.matchTemplate` with scale-aware resizing to find UI elements regardless of display scaling.
- **Transparent image matching** — Supports RGBA templates with alpha masks for matching non-rectangular UI elements.
- **Multi-occurrence clicking** — Can count and click specific instances of repeated UI elements (e.g., multiple raid entries).

All reference images are stored in `resource/`.

## Project Structure

```
.
├── bots/
│   ├── screen/           # Template-matching bots; drive the real cursor
│   │   ├── screen_grab.py    # Core image matching and click library
│   │   ├── raid.py           # Raid joining bot
│   │   ├── host.py           # Raid hosting bot
│   │   ├── elem.py           # Element quest bot
│   │   ├── gem.py            # Gem quest bot
│   │   ├── mat.py            # Material quest bot
│   │   ├── orc_event.py      # Orc event bot
│   │   ├── tower_event.py    # Tower event bot
│   │   ├── raid_turn_guard.py
│   │   └── main.py           # Legacy OCR-based bot
│   └── api/              # Playwright bots; talk to the game's own JS
│       ├── kh_browser.py     # Shared browser plumbing
│       ├── raid_api.py       # API port of raid.py
│       ├── host_api.py       # API port of host.py
│       └── api_sniffer.py    # Network capture -> api_dumps/
├── userscripts/          # Tampermonkey scripts (host, ability priority, ...)
├── tools/                # One-off helpers (capture preview, scale checker)
├── docs/                 # ANDROID.md, PATCHNOTES.md, PATCHNOTES_DISCORD.md
├── data/                 # Committed sample captures
├── resource/             # Reference images for template matching
├── api_dumps/            # Sniffer and probe output (gitignored)
├── .env                  # Auto-generated calibration data
└── shit-kamihime-bot/    # Older version of the bot (archived)
```
