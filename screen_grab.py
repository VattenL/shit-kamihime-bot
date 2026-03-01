import cv2
import numpy as np
import mss
import pyautogui

def find_transparent_image_bounds(template_path=r'resource\game_frame.png', confidence=0.8):
    with mss.mss() as sct:
        # 1. Capture the primary monitor
        monitor = sct.monitors[1]
        screen = np.array(sct.grab(monitor))
        screen = cv2.cvtColor(screen, cv2.COLOR_BGRA2BGR) # Drop screen alpha
        
        # 2. Load the template image UNCHANGED to keep the alpha channel
        template_bgra = cv2.imread(template_path, cv2.IMREAD_UNCHANGED)
        
        if template_bgra is None:
            print(f"Error: Could not load '{template_path}'")
            return None
            
        # Safety Check: Ensure the image actually has transparency (4 channels: B, G, R, Alpha)
        if len(template_bgra.shape) < 3 or template_bgra.shape[2] != 4:
            print(f"Error: '{template_path}' does not have a transparency channel. Use the regular function.")
            return None

        # 3. Get the exact width (w) and height (h)
        # We use [:2] to ignore the channel count and only grab height and width
        h, w = template_bgra.shape[:2]
        
        # 4. Split the template into Color and Mask
        template_color = template_bgra[:, :, :3] 
        alpha_mask = template_bgra[:, :, 3]      
        
        # 5. Search for the template on the screen
        # TM_CCORR_NORMED is required when using a mask
        result = cv2.matchTemplate(screen, template_color, cv2.TM_CCORR_NORMED, mask=alpha_mask)
        min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(result)
        
        # 6. Check if it meets your confidence threshold
        if max_val >= confidence:
            
            # max_loc is ALWAYS the Top-Left corner (x, y)
            top_left_x, top_left_y = max_loc
            
            # Bottom-Right is just the Top-Left plus the image dimensions
            bottom_right_x = top_left_x + w
            bottom_right_y = top_left_y + h
            
            # Return the exact same dictionary format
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
        
    # Get the top-left starting point
    top_left_x = bounds["top_left"][0]
    top_left_y = bounds["top_left"][1]
    
    # Calculate the center by adding half the width and half the height
    center_x = top_left_x + (bounds["width"] // 2)
    center_y = top_left_y + (bounds["height"] // 2)
    
    pyautogui.click(center_x, center_y)
    
def click_button_x_times(template_path, x, confidence=0.8):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        
        # 1. Grab the screen
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        # 2. Load the template
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False
            
        # 3. Match the template
        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        
        # We need max_loc this time to get the X and Y coordinates!
        _, max_val, _, max_loc = cv2.minMaxLoc(result)
        
        # 4. If found, calculate center and click
        if max_val >= confidence:
            h, w = template_color.shape[:2]
            
            # max_loc[0] is X, max_loc[1] is Y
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
        
    # Get the top-left starting point
    top_left_x = bounds["top_left"][0]
    top_left_y = bounds["top_left"][1]
    
    # Calculate the center by adding half the width and half the height
    center_x = top_left_x + (bounds["width"] // 2)
    center_y = top_left_y + (bounds["height"] // 2)
    
    pyautogui.moveTo(center_x, center_y)
    
def image_exists_in_region(template_path, confidence=0.7):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        # 4. Grab the screen using our converted coordinates
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False
            
        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, _ = cv2.minMaxLoc(result)
        
        if max_val >= confidence:
            return True
        else:
            return False
        
def click_image_in_region(template_path, confidence=0.8):
    with mss.mss() as sct:
        mss_region = sct.monitors[1]
        
        # 1. Grab the screen
        screen_chunk = np.array(sct.grab(mss_region))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        # 2. Load the template
        template_color = cv2.imread(template_path, cv2.IMREAD_COLOR)
        
        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return False
            
        # 3. Match the template
        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        
        # We need max_loc this time to get the X and Y coordinates!
        _, max_val, _, max_loc = cv2.minMaxLoc(result)
        
        # 4. If found, calculate center and click
        if max_val >= confidence:
            h, w = template_color.shape[:2]
            
            # max_loc[0] is X, max_loc[1] is Y
            center_x = max_loc[0] + (w // 2)
            center_y = max_loc[1] + (h // 2)
            
            pyautogui.click(center_x, center_y)
            return True
            
        else:
            # print(f"Could not click. '{template_path}' not found.")
            return False
        
def count_image_occurrences_color(template_path, confidence=0.8):
    with mss.mss() as sct:
        # 1. Grab the screen and convert to standard 3-channel color (BGR)
        monitor = sct.monitors[1]
        screen_chunk = np.array(sct.grab(monitor))
        screen_color = cv2.cvtColor(screen_chunk, cv2.COLOR_BGRA2BGR)
        
        # 2. Load the template in color (1 equals cv2.IMREAD_COLOR)
        template_color = cv2.imread(template_path, 1)
        
        if template_color is None:
            print(f"Error: Could not load '{template_path}'")
            return 0
            
        # 3. Get exact height (h) and width (w), ignoring the 3 color channels
        h, w = template_color.shape[:2]
        
        # 4. Scan the screen using the color images
        result = cv2.matchTemplate(screen_color, template_color, cv2.TM_CCOEFF_NORMED)
        
        # 5. Find ALL locations that beat the confidence threshold
        locations = np.where(result >= confidence)
        points = list(zip(*locations[::-1]))
        
        if not points:
            return 0
            
        # 6. Create rectangles and merge overlapping ones
        rectangles = []
        for p in points:
            rectangles.append([int(p[0]), int(p[1]), w, h])
            
        # Merge overlapping boxes so one button doesn't count as 15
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
        
        # --- NEW CLICKING LOGIC ---
        
        # 1. Check if the index they want actually exists
        if index_to_click >= len(rectangles):
            # print(f"Error: You asked for index {index_to_click}, but only found {len(rectangles)} images.")
            return False
            
        # 2. Grab the specific rectangle the user asked for (rectangles[x])
        target_rect = rectangles[index_to_click]
        
        # 3. Unpack the four values from that specific rectangle
        box_x, box_y, box_w, box_h = target_rect
        
        # 4. Calculate the center point
        center_x = box_x + (box_w // 2)
        center_y = box_y + (box_h // 2)
        
        # 5. Click it
        pyautogui.click(x=center_x, y=center_y)
        
        return True

# --- How to use it ---
if __name__ == "__main__":
    icon_count = count_image_occurrences_color(r'resource\success.png', confidence=0.85)
    click_specific_occurrence(r'resource\bp.png', index_to_click=0, confidence=0.85)