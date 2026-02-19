# No longer in use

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

def main():
    total_loops = 15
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
                if "Eidolons" in text: # Eidolon choose
                    pyautogui.click(reg_x + 658, reg_y + 355 + 100)
                    time.sleep(2)
                    pyautogui.click(reg_x + 901, reg_y + 911)
                    time.sleep(2)
                    found = True
                    break
                
                elif "Confirmation of" in text: # Raids using materials
                    pyautogui.click(reg_x + 891, reg_y + 671)
                    time.sleep(2)
                    found = True
                    break
                
                elif "rank up" in text.lower(): # Case level up
                    pyautogui.click(reg_x + 716, reg_y + 738)
                    time.sleep(2)
                    found = True
                    break
                
                elif "Not enough" in text: # Refill
                    pyautogui.click(reg_x + 858, reg_y + 748) # (1930, 907)
                    time.sleep(2)
                    pyautogui.click(reg_x + 748, reg_y + 696) # (1820, 855)
                    time.sleep(2)
                    found = True
                    break

                if "off" in text.lower():
                    # For the absolute position (2461, 1053)
                    pyautogui.click(reg_x + 1389, reg_y + 894)
                    time.sleep(1)
                    
                elif "Cancel" in text or "Amon" in text:
                    # In Battle Sequence
                    time.sleep(3)
                    # pyautogui.click(reg_x + 568, reg_y + 792)  # Cancel (1640, 951)
                    # time.sleep(0.5)
                    pyautogui.click(reg_x + 1324, reg_y + 289) # Soul (2396, 448)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 1205, reg_y + 629) # 1st skill (2277, 788)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 1360, reg_y + 639) # 2nd skill (2432, 798)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 1352, reg_y + 776) # Up burst (2424, 935)
                    time.sleep(6.7)
                    pyautogui.click(reg_x + 1212, reg_y + 769) # Full burst (2284, 928)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 999, reg_y + 843)  # Attack (2071, 1002)
                    time.sleep(2)
                    pyautogui.click(reg_x + 51, reg_y + 920)   # Reload (1123, 1079)
                    time.sleep(2)
                    found = True
                    break

                elif "because all the" in text or "Next" in text: # Finish Battle
                    pyautogui.click(reg_x + 736, reg_y + 568) # (1808, 727)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 961, reg_y + 858) # (2033, 1017)
                    time.sleep(2)
                    found = True
                    completed_loops += 1
                    break

                elif "MVP" in text or "Rank" in text: # Retry screen
                    pyautogui.click(reg_x + 759, reg_y + 845) # (1831, 1004)
                    time.sleep(1.5)
                    pyautogui.click(reg_x + 1013, reg_y + 897) # (2085, 1056)
                    time.sleep(2)
                    found = True
                    break

            time.sleep(1)
    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()
        
if __name__ == "__main__":
    main()