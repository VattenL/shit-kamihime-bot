import cv2
import numpy as np
import mss
import pyautogui
from pathlib import Path

# --- GLOBAL VARIABLES ---
# This holds the scale multiplier. 1.0 means 100% (No change).
GLOBAL_SCALE = 1.0

# Repo root, two levels up from bots/screen/.
ROOT = Path(__file__).resolve().parents[2]

_ENV_PATH = ROOT / ".env"


def _template(path):
    r"""Resolve a template path against the REPO, not the shell.

    Every bot names its images as `resource\foo.png`, and a relative path is
    resolved against the current working directory -- so the same call found
    the image when run from the repo root and silently found nothing (the read
    returns None, which reads as "button not on screen") from anywhere else.
    Anchoring to ROOT makes where you launched from stop mattering.
    """
    p = Path(str(path).replace("\\", "/"))
    return str(p if p.is_absolute() else ROOT / p)

def _get_screen_resolution():
    """Returns the current primary screen resolution as a 'WxH' string."""
    with mss.mss() as sct:
        m = sct.monitors[1]
        return f"{m['width']}x{m['height']}"

def _read_env() -> dict:
    """Parse .env into a key-value dict. Returns empty dict if file missing."""
    if not _ENV_PATH.exists():
        return {}
    result = {}
    for line in _ENV_PATH.read_text().splitlines():
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            key, _, val = line.partition("=")
            result[key.strip()] = val.strip()
    return result

def _write_env(data: dict):
    """Write a key-value dict back to .env, preserving order."""
    lines = [f"{k}={v}" for k, v in data.items()]
    _ENV_PATH.write_text("\n".join(lines) + "\n")

def _load_scale_from_env():
    """
    Read GLOBAL_SCALE, CALIBRATED, and SCREEN_RESOLUTION from .env.
    Writes defaults for any missing keys.
    """
    global GLOBAL_SCALE
    data = _read_env()
    changed = False

    if "GLOBAL_SCALE" in data:
        try:
            GLOBAL_SCALE = float(data["GLOBAL_SCALE"])
            print(f"[env] Loaded GLOBAL_SCALE={GLOBAL_SCALE}")
        except ValueError:
            print(f"[env] Invalid GLOBAL_SCALE in .env, using default {GLOBAL_SCALE}")
            data["GLOBAL_SCALE"] = str(GLOBAL_SCALE)
            changed = True
    else:
        data["GLOBAL_SCALE"] = str(GLOBAL_SCALE)
        changed = True

    if "CALIBRATED" not in data:
        data["CALIBRATED"] = "false"
        changed = True

    if "SCREEN_RESOLUTION" not in data:
        data["SCREEN_RESOLUTION"] = ""
        changed = True

    if changed:
        _write_env(data)
        print(f"[env] Wrote missing defaults to {_ENV_PATH.name}")

def _save_scale_to_env():
    """Write GLOBAL_SCALE, CALIBRATED=true, and current SCREEN_RESOLUTION to .env."""
    data = _read_env()
    data["GLOBAL_SCALE"] = f"{GLOBAL_SCALE:.4f}"
    data["CALIBRATED"] = "true"
    data["SCREEN_RESOLUTION"] = _get_screen_resolution()
    _write_env(data)
    print(f"[env] Saved — Scale: {GLOBAL_SCALE:.4f} | Resolution: {data['SCREEN_RESOLUTION']}")

def needs_calibration() -> bool:
    """
    Returns True if calibration is needed:
      - Never been calibrated before, OR
      - Screen resolution has changed since last calibration.
    Call this before calibrate_screen_scale() to decide whether to recalibrate.
    """
    data = _read_env()

    if data.get("CALIBRATED", "false").lower() != "true":
        print("[env] No previous calibration found. Calibration required.")
        return True

    saved_res = data.get("SCREEN_RESOLUTION", "")
    current_res = _get_screen_resolution()
    if saved_res != current_res:
        print(f"[env] Screen resolution changed: {saved_res} → {current_res}. Recalibration required.")
        return True

    print(f"[env] Calibration up to date. Scale: {data.get('GLOBAL_SCALE')} | Resolution: {current_res}")
    return False

# Load on startup
_load_scale_from_env()


# --- CALIBRATION FUNCTIONS ---
def calibrate_screen_scale(anchor_image_path, confidence=0.8):
    """
    Finds a static (non-transparent) anchor image on screen to determine
    the user's screen scale using a fast coarse-to-fine search.
    Updates GLOBAL_SCALE automatically and saves it to .env.

    Args:
        anchor_image_path (str): Path to the anchor image.
        confidence (float): Match confidence threshold (0-1).

    Returns:
        bool: True if calibration succeeded, False otherwise.
    """
    global GLOBAL_SCALE
    print(f"Calibrating screen scale using '{anchor_image_path}'...")

    template_color = cv2.imread(_template(anchor_image_path), cv2.IMREAD_COLOR)
    if template_color is None:
        print(f"  Error: Could not load anchor image '{anchor_image_path}'")
        return False

    template_gray = cv2.cvtColor(template_color, cv2.COLOR_BGR2GRAY)
    orig_h, orig_w = template_gray.shape[:2]

    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_bgra = np.array(sct.grab(monitor))
        screen_gray = cv2.cvtColor(screen_bgra, cv2.COLOR_BGRA2GRAY)

    screen_h, screen_w = screen_gray.shape[:2]

    # --- PASS 1: Coarse sweep across a wide range ---
    coarse_scales = np.linspace(0.25, 3.0, 56)  # ~0.05 step
    best_val, best_scale = -1.0, 1.0

    for scale in coarse_scales:
        new_w, new_h = int(orig_w * scale), int(orig_h * scale)
        if new_w < 8 or new_h < 8 or new_w > screen_w or new_h > screen_h:
            continue

        resized = cv2.resize(template_gray, (new_w, new_h))
        result = cv2.matchTemplate(screen_gray, resized, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, _ = cv2.minMaxLoc(result)

        if max_val > best_val:
            best_val, best_scale = max_val, scale

        if max_val >= confidence:
            break  # Early exit if already confident enough

    # --- PASS 2: Fine-tune around the best coarse result ---
    fine_scales = np.linspace(max(0.1, best_scale - 0.06), best_scale + 0.06, 25)

    for scale in fine_scales:
        new_w, new_h = int(orig_w * scale), int(orig_h * scale)
        if new_w < 8 or new_h < 8 or new_w > screen_w or new_h > screen_h:
            continue

        resized = cv2.resize(template_gray, (new_w, new_h))
        result = cv2.matchTemplate(screen_gray, resized, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, _ = cv2.minMaxLoc(result)

        if max_val > best_val:
            best_val, best_scale = max_val, scale

    if best_val >= confidence:
        GLOBAL_SCALE = best_scale
        _save_scale_to_env()
        print(f"  Calibration complete. Scale: {GLOBAL_SCALE:.4f}x  |  Confidence: {best_val:.4f}")
        return True

    print(f"  Calibration failed. Best confidence was {best_val:.4f} (need {confidence}). Anchor not found on screen.")
    return False


def calibrate_screen_scale_transparent(anchor_image_path, confidence=0.8):
    """
    Finds a transparent (RGBA) anchor image on screen to determine
    the user's screen scale using a fast coarse-to-fine search.
    Updates GLOBAL_SCALE automatically and saves it to .env.

    Args:
        anchor_image_path (str): Path to the transparent anchor image (must have alpha channel).
        confidence (float): Match confidence threshold (0-1).

    Returns:
        bool: True if calibration succeeded, False otherwise.
    """
    global GLOBAL_SCALE
    print(f"Calibrating screen scale (transparent) using '{anchor_image_path}'...")

    template_bgra = cv2.imread(_template(anchor_image_path), cv2.IMREAD_UNCHANGED)
    if template_bgra is None:
        print(f"  Error: Could not load anchor image '{anchor_image_path}'")
        return False

    if template_bgra.ndim < 3 or template_bgra.shape[2] != 4:
        print(f"  Error: '{anchor_image_path}' has no alpha channel. Use calibrate_screen_scale() instead.")
        return False

    orig_h, orig_w = template_bgra.shape[:2]

    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_bgra = np.array(sct.grab(monitor))
        screen_bgr = cv2.cvtColor(screen_bgra, cv2.COLOR_BGRA2BGR)

    screen_h, screen_w = screen_bgr.shape[:2]

    def match_at_scale(scale):
        new_w, new_h = int(orig_w * scale), int(orig_h * scale)
        if new_w < 8 or new_h < 8 or new_w > screen_w or new_h > screen_h:
            return -1.0

        resized_bgra = cv2.resize(template_bgra, (new_w, new_h), interpolation=cv2.INTER_AREA)
        template_color = resized_bgra[:, :, :3]
        alpha_mask = resized_bgra[:, :, 3].astype(np.uint8)

        result = cv2.matchTemplate(
            screen_bgr, template_color,
            cv2.TM_CCOEFF_NORMED,
            mask=alpha_mask
        )
        result = _drop_nonfinite(result)
        _, max_val, _, _ = cv2.minMaxLoc(result)
        return float(max_val)

    # --- PASS 1: Coarse sweep ---
    coarse_scales = np.linspace(0.25, 3.0, 56)
    best_val, best_scale = -1.0, 1.0

    for scale in coarse_scales:
        max_val = match_at_scale(scale)
        if max_val > best_val:
            best_val, best_scale = max_val, scale
        if max_val >= confidence:
            break

    # --- PASS 2: Fine-tune ---
    fine_scales = np.linspace(max(0.1, best_scale - 0.06), best_scale + 0.06, 25)

    for scale in fine_scales:
        max_val = match_at_scale(scale)
        if max_val > best_val:
            best_val, best_scale = max_val, scale

    if best_val >= confidence:
        GLOBAL_SCALE = best_scale
        _save_scale_to_env()
        print(f"  Calibration complete. Scale: {GLOBAL_SCALE:.4f}x  |  Confidence: {best_val:.4f}")
        return True

    print(f"  Calibration failed. Best confidence was {best_val:.4f} (need {confidence}). Anchor not found on screen.")
    return False


# --- CORE FUNCTIONS ---
def _drop_nonfinite(result):
    """Masked TM_CCOEFF_NORMED divides by zero over flat screen areas and yields
    inf/NaN there. minMaxLoc then reports inf as the best score, which passes
    any confidence -- a "match" on a blank patch. Zero them out instead."""
    return np.nan_to_num(result, nan=0.0, posinf=0.0, neginf=0.0)

def _group_matches(rectangles):
    """Merge overlapping hit boxes and return them in reading order.

    groupRectangles rejects any cluster of groupThreshold boxes or fewer, so with
    threshold 1 a match where only one pixel cleared the confidence vanished
    (undercounts). Listing every box twice turns a lone hit into a cluster of
    two; real clusters average out the same.

    Its output order isn't guaranteed either, and index_to_click (e.g. -1 for
    the last raid_hook) assumes top-to-bottom, left-to-right. Boxes within half
    a box height of each other count as one row so 1px jitter can't reorder it.
    """
    grouped, _ = cv2.groupRectangles(rectangles * 2, groupThreshold=1, eps=0.2)
    boxes = sorted((tuple(int(v) for v in r) for r in grouped), key=lambda r: (r[1], r[0]))
    ordered, row = [], []
    for box in boxes:
        if row and box[1] - row[0][1] > box[3] // 2:
            ordered += sorted(row)  # (x, y, w, h) tuples sort by x first
            row = []
        row.append(box)
    ordered += sorted(row)
    return ordered

def find_transparent_image_bounds(template_path=r'resource\game_frame.png', confidence=0.8):
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen = np.array(sct.grab(monitor))
        screen = cv2.cvtColor(screen, cv2.COLOR_BGRA2BGR)

        template_bgra = cv2.imread(_template(template_path), cv2.IMREAD_UNCHANGED)

        if template_bgra is None:
            print(f"Error: Could not load '{template_path}'")
            return None

        if len(template_bgra.shape) < 3 or template_bgra.shape[2] != 4:
            print(f"Error: '{template_path}' does not have a transparency channel. Use the regular function.")
            return None

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_bgra.shape[1] * GLOBAL_SCALE)
            new_h = int(template_bgra.shape[0] * GLOBAL_SCALE)
            template_bgra = cv2.resize(template_bgra, (new_w, new_h))
        # -------------------------

        h, w = template_bgra.shape[:2]
        template_color = template_bgra[:, :, :3]
        alpha_mask = template_bgra[:, :, 3]

        result = cv2.matchTemplate(screen, template_color, cv2.TM_CCOEFF_NORMED, mask=alpha_mask)
        result = _drop_nonfinite(result)
        min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(result)

        if max_val >= confidence:
            top_left_x, top_left_y = max_loc
            bottom_right_x = top_left_x + w
            bottom_right_y = top_left_y + h

            return {
                "top_left": (top_left_x, top_left_y),
                "bottom_right": (bottom_right_x, bottom_right_y),
                "width": w,
                "height": h,
                "confidence": max_val
            }
        else:
            return None

def click_button(path, confidence=0.80):
    bounds = find_transparent_image_bounds(path, confidence=confidence)
    if not bounds:
        return None

    top_left_x = bounds["top_left"][0]
    top_left_y = bounds["top_left"][1]

    center_x = top_left_x + (bounds["width"] // 2)
    center_y = top_left_y + (bounds["height"] // 2)

    pyautogui.click(center_x, center_y)

def click_button_x_times(template_path, x, confidence=0.8):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)

        template_color = cv2.imread(_template(template_path), cv2.IMREAD_COLOR)

        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_color.shape[1] * GLOBAL_SCALE)
            new_h = int(template_color.shape[0] * GLOBAL_SCALE)
            template_color = cv2.resize(template_color, (new_w, new_h))
        # -------------------------

        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)

        if max_val >= confidence:
            h, w = template_color.shape[:2]

            center_x = max_loc[0] + (w // 2)
            center_y = max_loc[1] + (h // 2)

            for i in range(x):
                pyautogui.click(center_x, center_y)
            return True
        else:
            print(f"Could not click. '{template_path}' not found.")
            return False

def move_to_button(path):
    bounds = find_transparent_image_bounds(path, confidence=0.90)
    if not bounds:
        return None

    top_left_x = bounds["top_left"][0]
    top_left_y = bounds["top_left"][1]

    center_x = top_left_x + (bounds["width"] // 2)
    center_y = top_left_y + (bounds["height"] // 2)

    pyautogui.moveTo(center_x, center_y)

def image_exists_in_region(template_path, confidence=0.7):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)

        template_color = cv2.imread(_template(template_path), cv2.IMREAD_COLOR)

        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_color.shape[1] * GLOBAL_SCALE)
            new_h = int(template_color.shape[0] * GLOBAL_SCALE)
            template_color = cv2.resize(template_color, (new_w, new_h))
        # -------------------------

        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, _ = cv2.minMaxLoc(result)

        return max_val >= confidence

def click_image_in_region(template_path, confidence=0.8):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)

        template_color = cv2.imread(_template(template_path), cv2.IMREAD_COLOR)

        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_color.shape[1] * GLOBAL_SCALE)
            new_h = int(template_color.shape[0] * GLOBAL_SCALE)
            template_color = cv2.resize(template_color, (new_w, new_h))
        # -------------------------

        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)

        if max_val >= confidence:
            h, w = template_color.shape[:2]

            center_x = max_loc[0] + (w // 2)
            center_y = max_loc[1] + (h // 2)

            pyautogui.click(center_x, center_y)
            return True
        else:
            return False

def count_image_occurrences_color(template_path, confidence=0.8):
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_chunk = np.array(sct.grab(monitor))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)

        template_color = cv2.imread(_template(template_path), 1)

        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return 0

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_color.shape[1] * GLOBAL_SCALE)
            new_h = int(template_color.shape[0] * GLOBAL_SCALE)
            template_color = cv2.resize(template_color, (new_w, new_h))
        # -------------------------

        h, w = template_color.shape[:2]

        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        locations = np.where(result >= confidence)
        points = list(zip(*locations[::-1]))

        if not points:
            return 0

        rectangles = []
        for p in points:
            rectangles.append([int(p[0]), int(p[1]), w, h])

        rectangles = _group_matches(rectangles)

        return len(rectangles)

def click_specific_occurrence(template_path, index_to_click=0, confidence=0.8):
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_chunk = np.array(sct.grab(monitor))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)

        template_color = cv2.imread(_template(template_path), 1)

        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False

        # --- THE SCALING BLOCK ---
        if GLOBAL_SCALE != 1.0:
            new_w = int(template_color.shape[1] * GLOBAL_SCALE)
            new_h = int(template_color.shape[0] * GLOBAL_SCALE)
            template_color = cv2.resize(template_color, (new_w, new_h))
        # -------------------------

        h, w = template_color.shape[:2]
        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)

        locations = np.where(result >= confidence)
        points = list(zip(*locations[::-1]))

        if not points:
            print("Image not found on screen.")
            return False

        rectangles = []
        for p in points:
            rectangles.append([int(p[0]), int(p[1]), w, h])

        rectangles = _group_matches(rectangles)

        if not -len(rectangles) <= index_to_click < len(rectangles):
            return False

        target_rect = rectangles[index_to_click]
        box_x, box_y, box_w, box_h = target_rect

        center_x = box_x + (box_w // 2)
        center_y = box_y + (box_h // 2)

        pyautogui.click(x=center_x, y=center_y)
        return True


if __name__ == "__main__":
    print(count_image_occurrences_color(r'resource\limit_reached.png', confidence=0.85))