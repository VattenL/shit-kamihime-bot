import mss
import numpy as np
import cv2

def show_live_capture(x, y, w, h):
    with mss.mss() as sct:
        # Define the capture area
        region = {"top": y, "left": x, "width": w, "height": h}

        while True:
            # 1. Grab the frame
            sct_img = sct.grab(region)

            # 2. Convert to a NumPy array
            # mss returns BGRA; OpenCV uses BGR
            frame = np.array(sct_img)
            frame = cv2.cvtColor(frame, cv2.COLOR_BGRA2BGR)

            # 3. Display the image in a window
            cv2.imshow('Live Capture', frame)

            # 4. Press 'q' to quit the window
            if cv2.waitKey(1) & 0xFF == ord('q'):
                break

        cv2.destroyAllWindows()

# Run the display
show_live_capture(1072, 159, 1453, 968)