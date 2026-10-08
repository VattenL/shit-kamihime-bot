"""
screen_ratio_checker_gui.py

1. Captures the screen with mss
2. Finds the anchor image on screen using OpenCV template matching
3. Records the anchor's on-screen bounding box ratio
4. Finds each other image on screen and compares its ratio to the anchor's
5. No files are saved — read only

Requirements:
    pip install pillow mss opencv-python numpy
"""

import tkinter as tk
from tkinter import ttk, messagebox
from pathlib import Path
from PIL import Image
import mss
import cv2
import numpy as np
from math import gcd

SUPPORTED = {".png", ".jpg", ".jpeg", ".bmp", ".tiff", ".webp"}
MATCH_THRESHOLD = 0.80  # Confidence threshold for template matching (0-1)


def get_image_files(folder: Path):
    return [f for f in sorted(folder.iterdir()) if f.suffix.lower() in SUPPORTED]


def get_subfolders():
    # The folders to pick a template set from live in the repo, not beside this
    # tool -- `resource/` above all.
    root = Path(__file__).resolve().parents[1]
    return [f for f in sorted(root.iterdir())
            if f.is_dir() and not f.name.startswith(".")]


def simplify_ratio(w, h):
    divisor = gcd(int(w), int(h))
    return f"{w // divisor}:{h // divisor}"


def capture_screen():
    """Capture the full screen as a numpy array (BGR for OpenCV)."""
    with mss.mss() as sct:
        monitor = sct.monitors[0]  # All monitors combined
        screenshot = sct.grab(monitor)
        img = Image.frombytes("RGB", screenshot.size, screenshot.rgb)
        return cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)


def find_on_screen(screen_bgr, template_path: Path, scales=None):
    """
    Try to find template_path on screen using multi-scale template matching.
    Returns (x, y, w, h, confidence) of best match or None if not found.
    """
    if scales is None:
        scales = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.5, 2.0]

    template = cv2.imread(str(template_path))
    if template is None:
        return None

    screen_gray = cv2.cvtColor(screen_bgr, cv2.COLOR_BGR2GRAY)
    th, tw = template.shape[:2]

    best = None  # (confidence, x, y, w, h)

    for scale in scales:
        resized_w = int(tw * scale)
        resized_h = int(th * scale)
        if resized_w < 10 or resized_h < 10:
            continue
        if resized_w > screen_bgr.shape[1] or resized_h > screen_bgr.shape[0]:
            continue

        resized = cv2.resize(template, (resized_w, resized_h))
        resized_gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)

        result = cv2.matchTemplate(screen_gray, resized_gray, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)

        if best is None or max_val > best[0]:
            best = (max_val, max_loc[0], max_loc[1], resized_w, resized_h)

    if best and best[0] >= MATCH_THRESHOLD:
        conf, x, y, w, h = best
        return (x, y, w, h, conf)

    return None


def run_check(folder: Path, anchor_name: str, log):
    log("📸 Capturing screen...\n")
    screen = capture_screen()
    log(f"   Screen size: {screen.shape[1]}x{screen.shape[0]}\n")
    log(f"{'─' * 52}\n")

    # Find anchor on screen
    anchor_path = folder / anchor_name
    log(f"🔍 Looking for anchor: {anchor_name}\n")
    anchor_match = find_on_screen(screen, anchor_path)

    if anchor_match is None:
        log("❌ Anchor not found on screen. Aborting.\n")
        return

    ax, ay, aw, ah, aconf = anchor_match
    anchor_ratio = aw / ah
    anchor_simple = simplify_ratio(aw, ah)
    log(f"✅ Anchor found! On-screen size: {aw}x{ah}  |  Ratio: {anchor_simple} ({anchor_ratio:.4f})  |  Confidence: {aconf:.2f}\n")
    log(f"{'─' * 52}\n")

    # Check all other images
    images = get_image_files(folder)
    for img_path in images:
        if img_path.name == anchor_name:
            continue

        log(f"🔍 {img_path.name}\n")
        match = find_on_screen(screen, img_path)

        if match is None:
            log(f"   ⚠️  Not found on screen — skipping\n\n")
            continue

        ix, iy, iw, ih, iconf = match
        img_ratio = iw / ih
        img_simple = simplify_ratio(iw, ih)
        diff = img_ratio - anchor_ratio
        pct = (abs(diff) / anchor_ratio) * 100
        direction = "wider" if diff > 0 else "narrower"
        match_str = "✅ matches anchor" if abs(diff) < 0.01 else f"⚠️  {pct:.1f}% {direction} than anchor"

        log(f"   On-screen: {iw}x{ih}  |  Ratio: {img_simple} ({img_ratio:.4f})  |  Conf: {iconf:.2f}\n")
        log(f"   {match_str}\n\n")

    log("✅ Done!")


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Screen Ratio Checker")
        self.resizable(False, False)
        self.configure(padx=20, pady=20, bg="#1e1e2e")

        style = ttk.Style(self)
        style.theme_use("clam")
        style.configure("TLabel", background="#1e1e2e", foreground="#cdd6f4", font=("Segoe UI", 10))
        style.configure("TCombobox", font=("Segoe UI", 10))
        style.configure("Header.TLabel", font=("Segoe UI", 14, "bold"), foreground="#cba6f7")

        ttk.Label(self, text="Screen Ratio Checker", style="Header.TLabel").grid(
            row=0, column=0, columnspan=2, pady=(0, 16), sticky="w")

        # Folder picker
        ttk.Label(self, text="Image folder:").grid(row=1, column=0, sticky="w", pady=4)
        self.folder_var = tk.StringVar()
        self.folder_combo = ttk.Combobox(self, textvariable=self.folder_var, width=36, state="readonly")
        self.folder_combo.grid(row=1, column=1, sticky="ew", padx=(10, 0))
        self.folder_combo.bind("<<ComboboxSelected>>", self.on_folder_selected)

        # Anchor picker
        ttk.Label(self, text="Anchor image:").grid(row=2, column=0, sticky="w", pady=4)
        self.anchor_var = tk.StringVar()
        self.anchor_combo = ttk.Combobox(self, textvariable=self.anchor_var, width=36, state="readonly")
        self.anchor_combo.grid(row=2, column=1, sticky="ew", padx=(10, 0))

        # Run button
        run_btn = tk.Button(self, text="🖥️  Capture & Check", command=self.on_run,
                            bg="#cba6f7", fg="#1e1e2e", font=("Segoe UI", 10, "bold"),
                            relief="flat", padx=12, pady=6, cursor="hand2")
        run_btn.grid(row=3, column=0, columnspan=2, pady=(16, 8), sticky="ew")

        # Log box
        self.log_box = tk.Text(self, height=16, width=56, bg="#181825", fg="#a6e3a1",
                               font=("Courier New", 9), relief="flat", state="disabled")
        self.log_box.grid(row=4, column=0, columnspan=2, pady=(8, 0))

        self.load_folders()

    def load_folders(self):
        folders = get_subfolders()
        self.folder_map = {f.name: f for f in folders}
        self.folder_combo["values"] = list(self.folder_map.keys())
        if folders:
            self.folder_combo.current(0)
            self.on_folder_selected()

    def on_folder_selected(self, event=None):
        folder_name = self.folder_var.get()
        folder = self.folder_map.get(folder_name)
        if folder:
            images = get_image_files(folder)
            self.anchor_combo["values"] = [f.name for f in images]
            if images:
                self.anchor_combo.current(0)

    def log(self, msg):
        self.log_box.configure(state="normal")
        self.log_box.insert("end", msg)
        self.log_box.see("end")
        self.log_box.configure(state="disabled")
        self.update()

    def on_run(self):
        folder_name = self.folder_var.get()
        anchor_name = self.anchor_var.get()
        if not folder_name or not anchor_name:
            messagebox.showwarning("Missing input", "Please select a folder and an anchor image.")
            return
        self.log_box.configure(state="normal")
        self.log_box.delete("1.0", "end")
        self.log_box.configure(state="disabled")
        folder = self.folder_map[folder_name]
        try:
            run_check(folder, anchor_name, self.log)
        except Exception as e:
            self.log(f"\n❌ Error: {e}\n")


if __name__ == "__main__":
    app = App()
    app.mainloop()