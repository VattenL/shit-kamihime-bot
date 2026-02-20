# shit-kamihime-bot
shit bot for kamihime

## Yêu cầu

- Python 3.8+
- GPU NVIDIA (khuyến nghị để chạy OCR nhanh hơn)

## Cài đặt

```bash
# Tạo virtual environment
python -m venv venv

# Kích hoạt venv
.\venv\Scripts\activate  # Windows
source venv/bin/activate  # Linux/Mac

# Cài đặt thư viện
pip install -r requirements.txt
```

**Lưu ý:** Nếu muốn dùng GPU, cài PyTorch theo hướng dẫn tại https://pytorch.org/get-started/locally/

## Sử dụng

1. Mở game trong trình duyệt Zen
2. Chạy script tương ứng:
   ```bash
   python episode.py      # Chạy episode
   python element_quest.py # Farm element
   python gem_quest.py     # Farm gem
   python raid.py          # Auto raid
   ```
3. Click vào góc trên trái và góc dưới phải của vùng game để chọn region
4. Bot sẽ tự động nhận diện và click

## Phím tắt

- `ESC` - Dừng bot ngay lập tức

## Thư viện sử dụng

- `easyocr` - Nhận diện text từ ảnh
- `pyautogui` - Tự động hóa chuột/bàn phím
- `pygetwindow` - Quản lý cửa sổ
- `keyboard` / `mouse` - Bắt sự kiện input
