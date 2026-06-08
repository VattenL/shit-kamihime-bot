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

For the OCR-based `main.py`, also install:

```bash
pip install easyocr
# For GPU support: install PyTorch from https://pytorch.org/get-started/locally/
```

## Scripts

| Script             | Description                                                    |
| ------------------ | -------------------------------------------------------------- |
| `raid.py`        | Auto join and battle raids from the raid list                  |
| `host.py`        | Host raids across all 6 elements, then switches to `raid.py` |
| `elem.py`        | Farm element quests                                            |
| `gem.py`         | Farm gem quests                                                |
| `mat.py`         | Farm material quests                                           |
| `orc_event.py`   | Auto the orc event                                             |
| `tower_event.py` | Auto the tower/union event                                     |
| `main.py`        | Original OCR-based bot (legacy, uses easyocr)                  |

## Usage

1. Open the game in the Zen browser
2. Run the desired script:
   ```bash
   python raid.py
   python host.py
   python elem.py
   python gem.py
   python mat.py
   python orc_event.py
   python tower_event.py
   ```
3. On first run (or after resolution change), the bot auto-calibrates by scanning for a known anchor image on screen
4. The bot locates the game window and starts automating

## Controls

- `ESC` — Kill the bot immediately
- `Space` — Pause / Resume (available in `raid.py`, `host.py`, `elem.py`, `orc_event.py`, `tower_event.py`, `mat.py`)

## How It Works

`screen_grab.py` is the core library used by all bots. It provides:

- **Auto-calibration** — Detects screen resolution and computes a scale factor by matching a known anchor image at multiple sizes. Persisted in `.env` so it only recalibrates when resolution changes.
- **Template matching** — Uses `cv2.matchTemplate` with scale-aware resizing to find UI elements regardless of display scaling.
- **Transparent image matching** — Supports RGBA templates with alpha masks for matching non-rectangular UI elements.
- **Multi-occurrence clicking** — Can count and click specific instances of repeated UI elements (e.g., multiple raid entries).

All reference images are stored in `resource/`.

## Project Structure

```
.
├── screen_grab.py        # Core image matching and click automation library
├── raid.py               # Raid joining bot
├── host.py               # Raid hosting bot
├── elem.py               # Element quest bot
├── gem.py                # Gem quest bot
├── mat.py                # Material quest bot
├── orc_event.py          # Orc event bot
├── tower_event.py        # Tower event bot
├── main.py               # Legacy OCR-based bot
├── resource/             # Reference images for template matching
├── .env                  # Auto-generated calibration data
└── shit-kamihime-bot/    # Older version of the bot (archived)
```
