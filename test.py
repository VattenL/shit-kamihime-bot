import pyautogui
import time
import keyboard
import sys
import mouse

def quit_script():
    print("\n[!] Killswitch activated. Exiting...")
    # os._exit(0) is a "hard" exit that kills the whole process immediately
    import os
    os._exit(0)

keyboard.add_hotkey('esc', quit_script)
print("Scanning position. Press ESC to stop.")

while True:
    # 2. This line pauses the script until the left mouse button is pressed
    mouse.wait(button='left', target_types=['down'])
    
    # 3. Get and print the position immediately upon clicking
    x, y = pyautogui.position()
    print(f"Clicked at -> X: {x} | Y: {y}")
    
    # 4. Small delay to prevent a single click from registering twice 
    # (Optional, but recommended)
    mouse.wait(button='left', target_types=['up'])
    