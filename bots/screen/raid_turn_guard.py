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
    is_paused = not is_paused
    if is_paused:
        print("\n[!] Bot PAUSED. Press 'space' again to resume.")
    else:
        print("\n[!] Bot RESUMED. Back to work!")


keyboard.add_hotkey('space', toggle_pause)
keyboard.add_hotkey('esc', quit_script)


def color_check(base_x, base_y):
    return pyautogui.pixelMatchesColor(
        base_x + 1400, base_y + 900, (90, 90, 90), tolerance=3
    )


def is_on_top(name):
    active_window = gw.getActiveWindow()
    if active_window is None:
        return False
    if name.lower() in active_window.title.lower() and not active_window.isMinimized:
        return active_window
    return None


def is_opened(name):
    return bool(is_on_top(name))


def switch_to_window(title):
    try:
        win = gw.getWindowsWithTitle(title)[0]
        if win.isMinimized:
            win.restore()
        win.activate()
        print(f"Switched to {title}")
    except IndexError:
        print("Window not found.")


def main():
    count = 0
    no_repeat = True
    check = False
    error_check = True
    cancel_check = False

    if is_opened("Zen"):
        if screen_grab.needs_calibration():
            if not screen_grab.calibrate_screen_scale(
                r'resource\start_game.png', confidence=0.9
            ):
                print("CRITICAL ERROR: Could not find the anchor image to calibrate.")
                print("Trying with raid button...")
                if not screen_grab.calibrate_screen_scale(
                    r'resource\raid_button.png', confidence=0.9
                ):
                    print("Make sure the game is visible!")
                    return

        target_region = screen_grab.find_transparent_image_bounds(
            r'resource\test_region.png', confidence=0.85
        )
        while True:
            if target_region:
                tl = target_region["top_left"]
                br = target_region["bottom_right"]
                base_x = tl[0]
                base_y = tl[1]
                base_x_2 = br[0]
                base_y_2 = br[1]

                print(f"Top-Left is at: X={tl[0]}, Y={tl[1]}")
                print(f"Bottom-Right is at: X={br[0]}, Y={br[1]}")
                last_time = 0

                while count <= 3:
                    while is_paused:
                        time.sleep(0.5)

                    if screen_grab.image_exists_in_region(
                        r'resource\server_error.png', confidence=0.9
                    ):
                        if error_check:
                            error_check = False
                            pyautogui.click(base_x + 10, base_y + 10)
                            time.sleep(0.5)
                            pyautogui.press('f5')
                            time.sleep(1)
                            pyautogui.press('enter')
                            time.sleep(3)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\ended.png', confidence=0.8
                    ):
                        screen_grab.click_image_in_region(
                            r'resource\OK.png', confidence=0.8
                        )
                        time.sleep(1)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\OK.png', confidence=0.9
                    ):
                        time.sleep(0.5)
                        if not screen_grab.image_exists_in_region(
                            r'resource\in_battle.png', confidence=0.9
                        ):
                            screen_grab.click_image_in_region(
                                r'resource\OK.png', confidence=0.9
                            )
                        elif screen_grab.image_exists_in_region(
                            r'resource\cancel.png', confidence=0.9
                        ):
                            screen_grab.click_image_in_region(
                                r'resource\cancel.png', confidence=0.9
                            )
                            cancel_check = True
                        else:
                            continue

                    if screen_grab.image_exists_in_region(
                        r'resource\refill.png', confidence=0.9
                    ):
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\use.png')
                        time.sleep(2)
                        screen_grab.click_image_in_region(r'resource\OK.png')
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\send.png', confidence=0.9
                    ):
                        screen_grab.click_image_in_region(r'resource\send.png')
                        time.sleep(1)
                        continue

                    if screen_grab.image_exists_in_region(r'resource\raid_button.png'):
                        screen_grab.click_image_in_region(r'resource\raid_button.png')
                        time.sleep(0.5)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\start_game.png', confidence=0.85
                    ):
                        error_check = True
                        time.sleep(2)
                        screen_grab.click_image_in_region(
                            r'resource\start_game.png'
                        )
                        time.sleep(0.5)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\result.png', confidence=0.9
                    ):
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\return.png')
                        if no_repeat:
                            count = max(0, count - 1)
                            no_repeat = False
                        time.sleep(0.5)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\no_raid.png', confidence=0.99
                    ):
                        screen_grab.click_image_in_region(
                            r'resource\event_reload.png', confidence=0.9
                        )
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(
                            r'resource\regular.png', confidence=0.9
                        )

                    if count == 3 and not screen_grab.image_exists_in_region(
                        r'resource\unconfirmed.png', confidence=0.97
                    ):
                        while not screen_grab.image_exists_in_region(
                            r'resource\unconfirmed.png', confidence=0.97
                        ):
                            if screen_grab.image_exists_in_region(
                                r'resource\rank_up.png', confidence=0.8
                            ):
                                screen_grab.click_image_in_region(
                                    r'resource\OK.png', confidence=0.9
                                )
                                break
                            screen_grab.click_image_in_region(
                                r'resource\event_reload.png', confidence=0.9
                            )
                            time.sleep(1)
                            screen_grab.click_image_in_region(
                                r'resource\regular.png', confidence=0.9
                            )
                            time.sleep(2)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\raid_list.png', confidence=0.9
                    ):
                        count = screen_grab.count_image_occurrences_color(
                            r'resource\battle_count.png', confidence=0.9
                        )
                        time.sleep(0.5)
                        while screen_grab.image_exists_in_region(
                            r'resource\unconfirmed.png', confidence=0.975
                        ):
                            time.sleep(0.5)
                            screen_grab.click_image_in_region(
                                r'resource\unconfirmed.png', confidence=0.975
                            )
                            time.sleep(0.5)
                            count -= screen_grab.count_image_occurrences_color(
                                r'resource\success.png'
                            )
                            count = max(0, count)
                            time.sleep(0.5)
                            screen_grab.click_image_in_region(
                                r'resource\batch_check.png', confidence=0.975
                            )
                            time.sleep(0.5)
                            if count == 3:
                                break
                        if count + 1 > screen_grab.count_image_occurrences_color(
                            r'resource\bp.png'
                        ):
                            screen_grab.click_image_in_region(
                                r'resource\event_reload.png', confidence=0.9
                            )
                            time.sleep(0.5)
                            screen_grab.click_image_in_region(
                                r'resource\regular.png', confidence=0.9
                            )
                        screen_grab.click_specific_occurrence(
                            r'resource\bp.png', index_to_click=count, confidence=0.85
                        )
                        time.sleep(0.5)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\eido_pick.png', confidence=0.9
                    ):
                        time.sleep(0.5)
                        no_repeat = True
                        screen_grab.click_specific_occurrence(
                            r'resource\eido_choose.png', index_to_click=1
                        )
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\go_to_quest.png', confidence=0.9
                    ):
                        time.sleep(1)
                        screen_grab.click_image_in_region(
                            r'resource\go_to_quest.png', confidence=0.9
                        )
                        last_time = time.monotonic()
                        continue

                    if screen_grab.image_exists_in_region(r'resource\win_raid.png'):
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\win_raid.png')
                        time.sleep(0.5)
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\continue.png', confidence=0.9
                    ):
                        screen_grab.click_image_in_region(
                            r'resource\cancel.png', confidence=0.9
                        )
                        time.sleep(1)
                        screen_grab.click_image_in_region(
                            r'resource\quest_list.png', confidence=0.8
                        )
                        continue

                    if (
                        screen_grab.image_exists_in_region(
                            r'resource\resus.png', confidence=0.85
                        )
                        or screen_grab.image_exists_in_region(
                            r'resource\continue.png', confidence=0.85
                        )
                    ):
                        if screen_grab.image_exists_in_region(
                            r'resource\resus.png', confidence=0.85
                        ):
                            screen_grab.click_image_in_region(r'resource\resus.png')
                            time.sleep(1)
                        screen_grab.click_image_in_region(
                            r'resource\cancel.png', confidence=0.85
                        )
                        time.sleep(0.5)
                        screen_grab.click_image_in_region(r'resource\quest_list.png')
                        count += 1
                        continue

                    if screen_grab.image_exists_in_region(
                        r'resource\in_battle.png', confidence=0.8
                    ):
                        time.sleep(0.5)
                        attack_armed = True
                        while screen_grab.image_exists_in_region(
                            r'resource\in_battle.png', confidence=0.9
                        ):
                            current_time = time.monotonic()
                            if current_time - last_time >= 60:
                                pyautogui.click(base_x + 50, base_y_2 - 50)
                                last_time = time.monotonic()

                            if not check:
                                if screen_grab.image_exists_in_region(
                                    r'resource\auto_off.png', confidence=0.9
                                ):
                                    screen_grab.click_button_x_times(
                                        r'resource\auto_off.png', 2
                                    )
                                    check = True
                                else:
                                    check = False

                            # Keep these guards unchanged from raid.py.
                            if screen_grab.image_exists_in_region(
                                r'resource\server_error.png', confidence=0.9
                            ):
                                pyautogui.click(base_x * 2, base_y * 2)
                                break
                            if screen_grab.image_exists_in_region(
                                r'resource\cancel.png', confidence=0.9
                            ):
                                if not cancel_check:
                                    screen_grab.click_image_in_region(
                                        r'resource\cancel.png', confidence=0.9
                                    )
                                    cancel_check = True
                            if screen_grab.image_exists_in_region(
                                r'resource\quest_list.png', confidence=0.9
                            ):
                                screen_grab.click_image_in_region(
                                    r'resource\quest_list.png', confidence=0.9
                                )
                                cancel_check = False

                            # The attack button is the turn-complete signal:
                            # once visible, click the fixed attack spot exactly
                            # once, then wait for it to disappear/reappear.
                            attack_visible = screen_grab.image_exists_in_region(
                                r'resource\attack.png', confidence=0.9
                            )
                            if not attack_visible:
                                attack_armed = True
                            elif attack_armed:
                                pyautogui.click(base_x + 50, base_y_2 - 50)
                                attack_armed = False
                                last_time = time.monotonic()
                            time.sleep(0.15)
                        continue
    else:
        print('Is minimized')
        switch_to_window("Zen")
        main()


if __name__ == "__main__":
    main()
