import cv2
import numpy as np
import mss
import pyautogui

# --- GLOBAL VARIABLES ---
# This holds the scale multiplier. 1.0 means 100% (No change).
GLOBAL_SCALE = 1.0 

# --- CALIBRATION FUNCTION ---
def calibrate_screen_scale(anchor_image_path, confidence=0.8):
    """
    Finds a static anchor image at multiple sizes to determine the user's screen scale.
    Updates GLOBAL_SCALE automatically.
    """
    global GLOBAL_SCALE
    print(f"Calibrating screen resolution using '{anchor_image_path}'...")
    
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_chunk = np.array(sct.grab(monitor))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        template_color = cv2.imread(anchor_image_path, cv2.IMREAD_COLOR)
        if template_color is None:
            print(f"Error: Could not load anchor image '{anchor_image_path}'")
            return False
            
        original_h, original_w = template_color.shape[:2]
        
        scales = np.linspace(1.0, 2.0, 100)[::-1]
        
        for scale in scales:
            new_w = int(original_w * scale)
            new_h = int(original_h * scale)
            
            if new_w > screen_color.shape[1] or new_h > screen_color.shape[0]:
                continue
                
            resized_template = cv2.resize(template_color, (new_w, new_h))
            result = cv2.matchTemplate(screen_color, resized_template, cv2.TM_CCOEFF_NORMED)
            _, max_val, _, _ = cv2.minMaxLoc(result)
            
            if max_val >= confidence:
                GLOBAL_SCALE = scale
                print(f"Calibration Complete! Screen scale locked at: {GLOBAL_SCALE:.2f}x")
                return True
                
        print("Calibration Failed: Could not find the anchor image on screen.")
        return False

def calibrate_screen_scale_transparent(anchor_image_path, confidence=0.8):
    """
    Finds a transparent anchor image at multiple sizes to determine the user's screen scale.
    Updates GLOBAL_SCALE automatically.
    """
    global GLOBAL_SCALE
    print(f"Calibrating using transparent anchor '{anchor_image_path}'...")
    
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen = np.array(sct.grab(monitor))
        screen = cv2.cvtColor(screen, cv2.COLOR_BGRA2BGR) # Screen is 3 channels
        
        # 1. Load UNCHANGED to keep the alpha channel
        template_bgra = cv2.imread(anchor_image_path, cv2.IMREAD_UNCHANGED)
        
        if template_bgra is None:
            print(f"Error: Could not load anchor '{anchor_image_path}'")
            return False
            
        # Safety Check: Ensure it actually has 4 channels
        if len(template_bgra.shape) < 3 or template_bgra.shape[2] != 4:
            print(f"Error: Anchor '{anchor_image_path}' lacks transparency. Use the standard calibrate function.")
            return False
            
        original_h, original_w = template_bgra.shape[:2]
        
        # Test scales from 50% up to 150%
        scales = np.linspace(0.5, 1.5, 21)[::-1] 
        
        for scale in scales:
            new_w = int(original_w * scale)
            new_h = int(original_h * scale)
            
            if new_w > screen.shape[1] or new_h > screen.shape[0]:
                continue
                
            # 2. Resize the full 4-channel image
            resized_bgra = cv2.resize(template_bgra, (new_w, new_h))
            
            # 3. Split into color and mask AFTER resizing
            template_color = resized_bgra[:, :, :3]
            alpha_mask = resized_bgra[:, :, 3]
            
            # 4. Match using TM_CCORR_NORMED and the mask!
            result = cv2.matchTemplate(screen, template_color, cv2.TM_CCORR_NORMED, mask=alpha_mask)
            _, max_val, _, _ = cv2.minMaxLoc(result)
            
            if max_val >= confidence:
                GLOBAL_SCALE = scale
                print(f"Calibration Complete! Screen scale locked at: {GLOBAL_SCALE:.2f}x")
                return True
                
        print("Calibration Failed: Could not find the transparent anchor image on screen.")
        return False

# --- CORE FUNCTIONS ---
def find_transparent_image_bounds(template_path=r'resource\game_frame.png', confidence=0.8):
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen = np.array(sct.grab(monitor))
        screen = cv2.cvtColor(screen, cv2.COLOR_BGRA2BGR) 
        
        template_bgra = cv2.imread(template_path, cv2.IMREAD_UNCHANGED)
        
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
        
        result = cv2.matchTemplate(screen, template_color, cv2.TM_CCORR_NORMED, mask=alpha_mask)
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
        
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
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
        
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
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
        
        if max_val >= confidence:
            return True
        else:
            return False
        
def click_image_in_region(template_path, confidence=0.8):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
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
        
        template_color = cv2.imread(template_path, 1)
        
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
            
        rectangles, _ = cv2.groupRectangles(rectangles, groupThreshold=1, eps=0.2)
        
        return len(rectangles)
    
def click_specific_occurrence(template_path, index_to_click=0, confidence=0.8):
    with mss.mss() as sct:
        monitor = sct.monitors[1]
        screen_chunk = np.array(sct.grab(monitor))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        template_color = cv2.imread(template_path, 1)
        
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
            
        rectangles, _ = cv2.groupRectangles(rectangles, groupThreshold=1, eps=0.2)
        
        if index_to_click >= len(rectangles):
            return False
            
        target_rect = rectangles[index_to_click]
        box_x, box_y, box_w, box_h = target_rect
        
        center_x = box_x + (box_w // 2)
        center_y = box_y + (box_h // 2)
        
        pyautogui.click(x=center_x, y=center_y)
        
        return True
    
if __name__ == "__main__":
    print(count_image_occurrences_color(r'resource\battle_count.png'))