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
        
def click_on_text_x_times(s, bbox, text, reg_x, reg_y, times):
    if s in text:
        tl = bbox[0]
        br = bbox[2]
        
        # 2. Calculate the center relative to the screenshot
        center_x = (tl[0] + br[0]) // 2
        center_y = (tl[1] + br[1]) // 2
        
        # 3. Add the region's origin to get absolute screen coordinates
        abs_x = reg_x + center_x
        abs_y = reg_y + center_y
        for i in range (times):
            pyautogui.click(abs_x, abs_y)

def main():
    total_loops = 200
    completed_loops = 0
    found  = False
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
                    break
                
                elif "Confirmation of" in text: # Raids using materials
                    pyautogui.click(reg_x + 891, reg_y + 671)
                    time.sleep(2)
                    break
                
                elif "rank up" in text.lower(): # Case level up
                    if not found:
                        pyautogui.click(reg_x + 716, reg_y + 738)
                        time.sleep(2)
                        found = True
                    else:
                        break
                
                elif "Not enough" in text: # Refill
                    pyautogui.click(reg_x + 858, reg_y + 748) # (1930, 907)
                    time.sleep(2)
                    pyautogui.click(reg_x + 748, reg_y + 696) # (1820, 855)
                    time.sleep(2)
                    found = True
                    break
                
                elif "Friend Request" in text:
                    # For absolute position (1968, 861)
                    pyautogui.click(reg_x + 896, reg_y + 702)
                    time.sleep(2)
                    # For absolute position (1819, 717)
                    pyautogui.click(reg_x + 747, reg_y + 558)
                    break
                    
                elif "Medea" in text:
                    # In Battle Sequence
                    sub_region = (reg_x + 1087, reg_y + 855, 324, 98)
                    temp = take_screenshot(sub_region)
                    for (bbox2, text2, prob2) in temp:
                        if "Off" in text2:
                            click_on_text_x_times("Off", bbox2, text2, reg_x + 1087, reg_y + 855, 2)
                            time.sleep(1)
                    pyautogui.click(reg_x + 999, reg_y + 843)
                    time.sleep(1)
                    break

                elif "Next" in text: # Finish Battle
                    pyautogui.click(reg_x + 736, reg_y + 568) # (1808, 727)
                    time.sleep(0.5)
                    pyautogui.click(reg_x + 961, reg_y + 858) # (2033, 1017)
                    time.sleep(2)
                    completed_loops += 1
                    break

                elif "MAX" in text: # Retry screen
                    pyautogui.click(reg_x + 1013, reg_y + 897) # (2085, 1056)
                    time.sleep(2)
                    break

            time.sleep(1)
    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()
        
if __name__ == "__main__":
    main()