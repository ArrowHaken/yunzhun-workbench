"""Private stdin/stdout worker. The OCR models are bundled with the wheel."""
import base64
import io
import json
import sys

import cv2
import numpy as np
from PIL import Image, ImageOps
from rapidocr_onnxruntime import RapidOCR

cv2.setNumThreads(1)
engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)


def read(data):
    with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as photo:
        if photo.width * photo.height > 24000000 or min(photo.size) < 48:
            return []
        photo.thumbnail((1440, 1440))
        image = ImageOps.exif_transpose(photo).convert("RGB")
    if image.height > image.width:
        image = image.transpose(Image.Transpose.ROTATE_90)
    pixels = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)
    rows, _ = engine(pixels)
    if not rows or len(rows) > 160:
        return []
    tokens = []
    for box, text, score in rows:
        x, y = zip(*box)
        if len(text) <= 72:
            tokens.append([text, round(float(score), 4), min(x), min(y), max(x), max(y)])
    return tokens


for line in sys.stdin.buffer:
    try:
        result = read(base64.b64decode(line.strip(), validate=True))
    except Exception:
        result = None
    print(json.dumps(result, separators=(",", ":")), flush=True)
