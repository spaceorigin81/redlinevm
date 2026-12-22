"""Pillar 1C — Scanned Redline PDF Computer Vision Fallback (OpenCV).

Provides morphological horizontal-line detection for scanned/rasterized pages
where physical strikethrough bars cross OCR word boxes. Requires optional
dependencies (`pip install -e .[vision]`) — never fakes CV detections when absent.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class DetectedHorizontalBar:
    x0: int
    y0: int
    x1: int
    y1: int
    thickness: int


def is_opencv_available() -> bool:
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401

        return True
    except ImportError:
        return False


def detect_strikethrough_bars(image_bytes: bytes, *, min_width_px: int = 18) -> list[DetectedHorizontalBar]:
    """Detect physical horizontal lines/bars on a rasterized contract page using OpenCV."""
    try:
        import cv2
        import numpy as np
    except ImportError as exc:
        raise RuntimeError(
            "Scanned PDF CV fallback requires opencv-python-headless and numpy "
            "(install with: pip install opencv-python-headless numpy)."
        ) from exc

    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    if img is None:
        raise ValueError("Could not decode page image bytes.")

    # Adaptive binary inverse so dark ink lines become foreground (255)
    bw = cv2.adaptiveThreshold(
        img, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 15, 10
    )
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (max(10, min_width_px), 1))
    horizontal = cv2.morphologyEx(bw, cv2.MORPH_OPEN, kernel, iterations=1)

    contours, _ = cv2.findContours(horizontal, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    bars: list[DetectedHorizontalBar] = []
    for cnt in contours:
        x, y, w, h = cv2.boundingRect(cnt)
        if w >= min_width_px and h <= 8:
            bars.append(
                DetectedHorizontalBar(
                    x0=int(x), y0=int(y), x1=int(x + w), y1=int(y + h), thickness=int(h)
                )
            )
    bars.sort(key=lambda b: (b.y0, b.x0))
    return bars
