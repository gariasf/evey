import sys
from pathlib import Path
from PIL import Image

timer_strip = (0, 384, 800, 480)
directory = Path(sys.argv[1])
for screenshot in sorted(directory.glob("*.screenshot.png")):
    name = screenshot.name.removesuffix(".screenshot.png")
    grey = Image.open(screenshot).convert("L")
    grey_pixels = sum(count for level, count in enumerate(grey.histogram()) if 0 < level < 255)
    frame = grey.point(lambda level: 255 if level >= 128 else 0).convert("1", dither=Image.Dither.NONE)
    outputs = {name: frame}
    if name.startswith("step-"):
        outputs[f"{name}-timer"] = frame.crop(timer_strip)
    for output_name, image in outputs.items():
        image.save(directory / f"{output_name}.png", optimize=True)
        (directory / f"{output_name}.bin").write_bytes(image.tobytes())
        png_bytes = (directory / f"{output_name}.png").stat().st_size
        print(f"{output_name}: {image.width}x{image.height} png_bytes={png_bytes} raw_bytes={len(image.tobytes())} grey_pixels_before_threshold={grey_pixels}")
    screenshot.unlink()
