import easyocr
from PIL import Image
import numpy as np
import torch
import pygetwindow as gw
import pyautogui
import time
import keyboard
import os
import tkinter as tk
from tkinter import simpledialog
import mouse

def quit_script():
    print("\n[!] Killswitch activated. Exiting...")
    os._exit(0)

keyboard.add_hotkey('esc', quit_script)

def is_on_top(name):
    active_window = gw.getActiveWindow()

    # Check if any window is actually focused
    if active_window is None:
        return False

    # Check if the target name is in the active window's title
    if name.lower() in active_window.title.lower():
        # Double check it isn't minimized (some apps stay 'active' while minimizing)
        if not active_window.isMinimized:
            return active_window
    return None

def is_opened(name):
    window = is_on_top("Zen")
    if window:
        return True
    return False

def switch_to_window(title):
    try:
        # Find the window
        win = gw.getWindowsWithTitle(title)[0]
        
        # Bring it to front
        if win.isMinimized:
            win.restore()
        
        win.activate()
        print(f"Switched to {title}")
    except IndexError:
        print("Window not found.")

reader = easyocr.Reader(['en'], gpu=True)

def take_screenshot(target_region):
    screenshot = pyautogui.screenshot(region=target_region)
    frame = np.array(screenshot)
    results = reader.readtext(frame)
    return results

def click_on_text(s, bbox, text, reg_x, reg_y):
    if s in text:
        tl = bbox[0]
        br = bbox[2]
        
        # 2. Calculate the center relative to the screenshot
        center_x = (tl[0] + br[0]) // 2
        center_y = (tl[1] + br[1]) // 2
        
        # 3. Add the region's origin to get absolute screen coordinates
        abs_x = reg_x + center_x
        abs_y = reg_y + center_y
        pyautogui.click(abs_x, abs_y)

def main():
    total_loops = 74
    completed_loops = 0
    if is_opened("Zen"):
        # Pick game region
        print("Upper left: ")
        mouse.wait(button='left', target_types=['down'])
        reg_x, reg_y = pyautogui.position()
        mouse.wait(button='left', target_types=['up'])

        print("Lower right: ")
        mouse.wait(button='left', target_types=['down'])
        x2, y2 = pyautogui.position()
        mouse.wait(button='left', target_types=['up'])

        target_region = (reg_x, reg_y, x2 - reg_x, y2 - reg_y)
        
        while completed_loops < total_loops:
            
            results = take_screenshot(target_region)
            
            for (bbox, text, prob) in results:
                if "Favorite" in text:
                    pyautogui.click(reg_x + 333, reg_y + 409)
                    time.sleep(1)
                    continue
                elif "Confirm Episode" in text:
                    pyautogui.click(reg_x + 333, reg_y + 409)
                    time.sleep(1)
                    # For absolute position (1633, 889)
                    pyautogui.click(reg_x + 561, reg_y + 730)

                    # For absolute position (1906, 1014)
                    pyautogui.click(reg_x + 834, reg_y + 855)
                elif "Encounter" in text:
                    tl = bbox[0]
                    br = bbox[2]
                    
                    # 2. Calculate the center relative to the screenshot
                    center_x = (tl[0] + br[0]) // 2 # type: ignore
                    center_y = (tl[1] + br[1]) // 2 # type: ignore
                    
                    # 3. Add the region's origin to get absolute screen coordinates
                    abs_x = reg_x + center_x
                    abs_y = reg_y + center_y
                    pyautogui.click(abs_x, abs_y)
                    time.sleep(1)
                elif "AUTO" in text:
                    pyautogui.click(reg_x + 1157, reg_y + 719)
                    time.sleep(1)
                    # For absolute position (1135, 566)
                    pyautogui.click(reg_x + 63, reg_y + 407)

                    # For absolute position (1946, 745)
                    pyautogui.click(reg_x + 874, reg_y + 586)
                elif "Summary" in text:
                    pyautogui.click(reg_x + 886, reg_y + 656)
                    time.sleep(1)
                elif "Quest Results" in text:
                    pyautogui.click(reg_x + 561, reg_y + 893)
                    time.sleep(1)
                elif "Quest Completed" in text:
                    pyautogui.click(reg_x + 759, reg_y + 641)
                    time.sleep(1)
                    completed_loops += 1
                    break

            time.sleep(1)
    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()
        
if __name__ == "__main__":
    main()