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
    
is_paused = False

def toggle_pause():
    global is_paused
    # This flips the variable: if True it becomes False, if False it becomes True
    is_paused = not is_paused 
    
    if is_paused:
        print("\n[!] Bot PAUSED. Press 'space' again to resume.")
    else:
        print("\n[!] Bot RESUMED. Back to work!")

keyboard.add_hotkey('space', toggle_pause)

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

element = [
    r'resource\water.png',
    r'resource\wind.png',
    r'resource\elec.png',
    r'resource\light.png',
    r'resource\dark.png',
    r'resource\phantom.png'
]

def main():
    count = 0
    no_repeat = True
    check = False
    error_check = True
    cancel_check = False
    if is_opened("Zen"):
        if screen_grab.needs_calibration():
            if not (screen_grab.calibrate_screen_scale(r'resource\start_game.png', confidence=0.9)):
                print("CRITICAL ERROR: Could not find the anchor image to calibrate.")
                print("Trying with raid button...")
                if not (screen_grab.calibrate_screen_scale(r'resource\raid_button.png', confidence=0.9)):
                    print("Make sure the game is visible!")
                    return
        # Pick game region
        target_region = screen_grab.find_transparent_image_bounds(r'resource\test_region.png', confidence=0.85)

        # Handler functions for if-blocks (no-argument functions)
        def handle_server_error():
            nonlocal error_check
            if screen_grab.image_exists_in_region(r'resource\server_error.png', confidence=0.9):
                if error_check:
                    error_check = False
                    pyautogui.click(base_x + 10, base_y + 10)
                    time.sleep(0.5)
                    pyautogui.press('f5')
                    time.sleep(3)
                return True
            return False

        def handle_OK():
            nonlocal cancel_check
            if screen_grab.image_exists_in_region(r'resource\OK.png', confidence=0.9):
                # print("ok")
                time.sleep(0.5)
                if not screen_grab.image_exists_in_region(r'resource\in_battle.png', confidence=0.9):
                    screen_grab.click_image_in_region(r'resource\OK.png', confidence=0.9)
                elif screen_grab.image_exists_in_region(r'resource\cancel.png', confidence=0.9):
                    screen_grab.click_image_in_region(r'resource\cancel.png', confidence=0.9)
                    cancel_check = True
                else:
                    return True
                return True
            return False

        def handle_refill():
            if screen_grab.image_exists_in_region(r'resource\refill.png', confidence=0.9):
                # print("refill")
                # Click 1: (Originally 1503, 931)
                time.sleep(0.5)
                screen_grab.click_image_in_region(r'resource\use.png')
                time.sleep(2)
                # Click 2: (Originally 1348, 877)
                screen_grab.click_image_in_region(r'resource\OK.png')
                return True
            return False

        def handle_send():
            if screen_grab.image_exists_in_region(r'resource\send.png', confidence=0.9):
                screen_grab.click_image_in_region(r'resource\send.png')
                time.sleep(1)
                return True
            return False

        def handle_quest():
            if screen_grab.image_exists_in_region(r'resource\quest.png'):
                screen_grab.click_image_in_region(r'resource\quest.png')
                time.sleep(0.5)
                return True
            return False

        def handle_raid_quest():
            if screen_grab.image_exists_in_region(r'resource\raid_quest.png'):
                screen_grab.click_image_in_region(r'resource\raid_quest.png')
                time.sleep(0.5)
                return True
            return False

        def handle_start_game():
            nonlocal error_check
            if screen_grab.image_exists_in_region(r'resource\start_game.png', confidence=0.85):
                error_check = True
                screen_grab.click_image_in_region(r'resource\start_game.png')
                time.sleep(0.5)
                return True
            return False

        def handle_result():
            nonlocal no_repeat, count
            if screen_grab.image_exists_in_region(r'resource\result.png', confidence=0.9):
                # print("result")
                time.sleep(0.5)
                screen_grab.click_image_in_region(r'resource\return.png')
                if no_repeat:
                    no_repeat = False
                time.sleep(0.5)
                return True
            return False

        def handle_eido_pick():
            nonlocal no_repeat, last_time
            if screen_grab.image_exists_in_region(r'resource\eido_pick.png', confidence=0.9):
                # print("eido pick")
                time.sleep(0.5)
                no_repeat = True
                screen_grab.click_specific_occurrence(r'resource\eido_choose.png', index_to_click=1)
                time.sleep(2)
                screen_grab.click_image_in_region(r'resource\go_to_quest.png', confidence=0.9)
                time.sleep(0.5)
                last_time = time.monotonic()
                return True
            return False

        def handle_win_raid():
            if screen_grab.image_exists_in_region(r'resource\win_raid.png'):
                # print("next")
                time.sleep(0.5)
                screen_grab.click_image_in_region(r'resource\win_raid.png')
                time.sleep(0.5)
                return True
            return False

        def handle_in_battle():
            nonlocal last_time, check
            if screen_grab.image_exists_in_region(r'resource\in_battle.png', confidence=0.8):
                # print("in battle")
                time.sleep(0.5)
                # print(last_time)
                while screen_grab.image_exists_in_region(r'resource\in_battle.png', confidence=0.9):
                    current_time = time.monotonic()
                    if current_time - last_time >= 100:
                        pyautogui.click(base_x + 50, base_y_2 - 50)
                        last_time = time.monotonic()
                        # print("done")
                    if not check:
                        if screen_grab.image_exists_in_region(r'resource\auto_off.png', confidence=0.9):
                            screen_grab.click_button_x_times(r'resource\auto_off.png', 2)
                            time.sleep(0.5)
                            check = True
                        else:
                            check = False
                    if screen_grab.image_exists_in_region(r'resource\server_error.png', confidence=0.9):
                        pyautogui.click(base_x * 2, base_y * 2)
                        break
                    if screen_grab.image_exists_in_region(r'resource\attack.png', confidence=0.9):
                        screen_grab.click_image_in_region(r'resource\attack.png', confidence=0.9)
                return True
            return False
        
        def handle_host_list():
            nonlocal count
            if count == 6: 
                return False
            if screen_grab.image_exists_in_region(r'resource\host_list.png'):
                ap_count = screen_grab.count_image_occurrences_color(r'resource\raid_hook.png', confidence=0.85)
                time.sleep(2)
                if (ap_count > 0) and (ap_count <= 2):
                    # print(ap_count)
                    screen_grab.click_image_in_region(r'resource\down.png')
                    time.sleep(1.5)
                    if screen_grab.count_image_occurrences_color(r'resource\raid_hook.png', confidence=0.85) == 0:
                        screen_grab.click_image_in_region(element[count], confidence=0.85)
                        count += 1
                        handle_host_list()
                        time.sleep(2)
                screen_grab.click_specific_occurrence(r'resource\raid_hook.png', -1)
                time.sleep(2)
                handle_OK()
                if screen_grab.image_exists_in_region(r'resource\challenge.png', confidence=0.85):
                    screen_grab.click_image_in_region(r'resource\challenge.png')
                    time.sleep(2)
                handle_refill()
            else:
                handle_server_error()
                handle_OK()
                handle_refill()
                handle_send()
                handle_quest()
                handle_raid_quest()
                handle_start_game()
                handle_result()
                handle_eido_pick()
                handle_win_raid()
                handle_in_battle()
            return True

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
                last_time = 0
                while count != 7:
                    handle_host_list()
                    if count == 7:
                        print("Over, switching to raid.py...")
                        pyautogui.press('f5')
                        time.sleep(2)
                        pyautogui.press('enter')
                        time.sleep(5)
                        import subprocess
                        subprocess.Popen(["python", "raid.py"])
                        return
    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()
        
if __name__ == "__main__":
    main()