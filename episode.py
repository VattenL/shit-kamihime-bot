from PIL import Image
import numpy as np
import pygetwindow as gw
import pyautogui
import time
import keyboard
import os
import tkinter as tk
from tkinter import simpledialog
import mouse
import screen_grab

def quit_script():
    print("\n[!] Killswitch activated. Exiting...")
    os._exit(0)

keyboard.add_hotkey('esc', quit_script)

def color_check(base_x, base_y):
    return pyautogui.pixelMatchesColor(base_x + 1400, base_y + 900, (90, 90, 90), tolerance=3)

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
    window = is_on_top(name)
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


def main():
    count = 0
    check = False
    no_raid_check = False
    if is_opened("Zen"):
        # Pick game region
        target_region = screen_grab.find_transparent_image_bounds(r'resource\test_region.png', confidence=0.85)
        while True:
            # if not target_region:
            #     target_region = side_region
            # else:
            if target_region:
                tl = target_region["top_left"]
                br = target_region["bottom_right"]
                
                base_x = tl[0]
                base_y = tl[1]
                
                base_x_2 = br[0]
                base_y_2 = br[1]
                offset_y = 320
                
                print(f"Top-Left is at: X={tl[0]}, Y={tl[1]}")
                print(f"Bottom-Right is at: X={br[0]}, Y={br[1]}")
                last_time = time.monotonic()
                while count <= 3:
                    if screen_grab.image_exists_in_region(r'resource\server_error.png', confidence=0.9):
                        # print("error")
                        pyautogui.press('f5')
                        time.sleep(3)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\OK.png', confidence=0.8):
                        # print("ok")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\OK.png', confidence=0.8)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\skip.png', confidence=0.9):
                        # print("skip")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\skip.png', confidence=0.9)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\skip_2.png', confidence=0.99):
                        # print("skip2")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\skip_2.png', confidence=0.99)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\skip_3.png', confidence=0.99):
                        # print("skip3")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\skip_3.png', confidence=0.99)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\return_ep.png', confidence=0.9):
                        # print("return")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\return_ep.png', confidence=0.9)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\ep_1.png', confidence=0.99):
                        # print("ep1")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\ep_1.png', confidence=0.9)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\ep_2.png', confidence=0.9):
                        # print("ep2")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\ep_2.png', confidence=0.9)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\ep_3.png', confidence=0.9):
                        # print("ep3")
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\ep_3.png', confidence=0.9)
                        continue
                    
                    if screen_grab.image_exists_in_region(r'resource\char_frame.png'):
                        screen_grab.click_specific_occurrence(r'resource\char_frame.png', index_to_click=0, confidence=0.85)

    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()
        
if __name__ == "__main__":
    main()