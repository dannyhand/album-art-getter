#!/usr/bin/env python3
"""Makes every icon and card picture from the SVGs in icons/ and from cards.html.

    python3 tools/claude/make-icons.py

Needs rsvg-convert, Pillow and Playwright (Chromium), and the fonts Archivo Black and DM Sans
for the cards. Nothing here runs during a build: the pictures are kept in the repo.
"""
import io
import pathlib
import subprocess

from PIL import Image, ImageChops, ImageDraw
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
ICONS = ROOT / "icons"
DESKTOP = ROOT / "desktop/src-tauri/icons"
CARDS = ROOT / "cards"

# File name -> width and height
CARD_SIZES = {
    "link-preview.png": (1200, 630),           # og:image in index.html
    "github-social-preview.png": (1280, 640),  # repo Settings > General > Social preview
    "google-play-feature.png": (1024, 500),    # Play Console > Store listing > Feature graphic
}


def draw(svg, size):
    """Draws an SVG from icons/ as a square picture of size x size pixels."""
    png = subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), str(ICONS / svg)],
                         check=True, capture_output=True).stdout
    return Image.open(io.BytesIO(png)).convert("RGBA")


def tile(size, margin=0.0, radius=0.2):
    """The icon as a tile with rounded, transparent corners, for desktops. margin is the empty
    space on each side and radius the size of the corners, both as a part of the tile."""
    inner = round(size * (1 - 2 * margin))
    icon = draw("icon.svg", inner)
    big = Image.new("L", (inner * 4, inner * 4), 0)   # 4 times the size, for smooth corners
    ImageDraw.Draw(big).rounded_rectangle((0, 0, inner * 4 - 1, inner * 4 - 1), inner * 4 * radius, fill=255)
    icon.putalpha(ImageChops.multiply(icon.getchannel("A"), big.resize((inner, inner), Image.LANCZOS)))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(icon, ((size - inner) // 2,) * 2)
    return out


def maskable(size):
    """The icon a little smaller on its own background. Browsers that cut a Home Screen icon to
    a shape only promise to keep the middle 80%."""
    inner = round(size * 0.88)
    icon = draw("icon.svg", inner)
    out = Image.new("RGBA", (size, size), icon.getpixel((0, 0)))
    out.paste(icon, ((size - inner) // 2,) * 2)
    return out


def small_or_tile(size):
    """The picture for one desktop size: up to 32 pixels only the sleeve, which stays clear."""
    return draw("favicon.svg", size) if size <= 32 else tile(size)


def save(picture, path, opaque=False):
    """Saves a PNG as small as it gets. opaque drops the transparency, which iPhones show as black."""
    (picture.convert("RGB") if opaque else picture).save(path, optimize=True)
    print(f"{path.relative_to(ROOT)}  {picture.width}x{picture.height}  {path.stat().st_size / 1024:.1f} KB")


def save_ico(path, sizes, make):
    """Saves a Windows/browser .ico with one picture for each size, drawn by make(size)."""
    pictures = [make(s) for s in sizes]
    pictures[-1].save(path, format="ICO", sizes=[(s, s) for s in sizes], append_images=pictures[:-1])
    print(f"{path.relative_to(ROOT)}  {sizes}  {path.stat().st_size / 1024:.1f} KB")


def website_and_phone_icons():
    """icons/: browser tabs, Home Screens, Google Play, and the sources for the Android build."""
    save(draw("icon.svg", 512), ICONS / "icon-512.png")
    save(draw("icon.svg", 192), ICONS / "icon-192.png")
    save(maskable(512), ICONS / "icon-maskable-512.png", opaque=True)
    save(draw("icon.svg", 180), ICONS / "apple-touch-icon.png", opaque=True)
    save(draw("icon-mono.svg", 512), ICONS / "icon-mono-512.png")
    save_ico(ICONS / "favicon.ico", [16, 32, 48], lambda s: draw("favicon.svg", s))


def desktop_icons():
    """desktop/src-tauri/icons/: Windows, macOS and Linux. Mac icons have a margin around them."""
    save(small_or_tile(32), DESKTOP / "32x32.png")
    save(tile(128), DESKTOP / "128x128.png")
    save(tile(256), DESKTOP / "128x128@2x.png")
    save(tile(512), DESKTOP / "icon.png")
    save_ico(DESKTOP / "icon.ico", [16, 24, 32, 48, 64, 256], small_or_tile)
    mac = {s: tile(s, margin=0.098, radius=0.225) for s in (32, 64, 128, 256, 512, 1024)}
    mac[1024].save(DESKTOP / "icon.icns", append_images=[mac[s] for s in mac if s != 1024])
    print(f"{(DESKTOP / 'icon.icns').relative_to(ROOT)}  {(DESKTOP / 'icon.icns').stat().st_size / 1024:.1f} KB")


def cards():
    """cards/: opens cards.html at each card's size and saves what it shows."""
    CARDS.mkdir(exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, (width, height) in CARD_SIZES.items():
            page = browser.new_page(viewport={"width": width, "height": height})
            page.goto((pathlib.Path(__file__).parent / "cards.html").as_uri())
            for font in ("Archivo Black", "DM Sans"):
                if not has_font(page, font):
                    raise SystemExit(f"Install the font {font} first")
            save(Image.open(io.BytesIO(page.screenshot())), CARDS / name, opaque=True)
        browser.close()


def has_font(page, name):
    """True if the font is installed: text set in it isn't as wide as in the fallback font."""
    return page.evaluate("""(name) => {
        const c = document.createElement('canvas').getContext('2d');
        const width = (font) => { c.font = `40px ${font}`; return c.measureText('Album Art Getter').width; };
        return ['serif', 'monospace'].every((f) => width(`"${name}", ${f}`) !== width(f));
    }""", name)


if __name__ == "__main__":
    website_and_phone_icons()
    desktop_icons()
    cards()
