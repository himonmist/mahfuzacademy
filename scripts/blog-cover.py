#!/usr/bin/env python3
"""Blog cover in the house style (1376x768 JPEG, under 120 KB).

  python3 -I scripts/blog-cover.py --title "AI for doctors in Bangladesh" --category Healthcare \
      --out public/img/blog/<slug>.jpg [--photo public/img/trainer.jpg] [--theme teal|violet|orange|sky|green]

The title should be the short topic (2 to 6 words), not the full article title.
"""
import argparse, os, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, H = 1376, 768
THEMES = {
    'teal':   ((14, 124, 134), (22, 163, 74)),
    'green':  ((21, 128, 61), (13, 148, 136)),
    'violet': ((76, 29, 149), (14, 124, 134)),
    'orange': ((194, 65, 12), (219, 39, 119)),
    'sky':    ((29, 95, 175), (14, 124, 134)),
}
LIME = (200, 240, 60)

def font(bold, size):
    names = (['Inter-Bold.otf', 'DejaVuSans-Bold.ttf', 'LiberationSans-Bold.ttf'] if bold
             else ['Inter-Regular.otf', 'DejaVuSans.ttf', 'LiberationSans-Regular.ttf'])
    dirs = ['/usr/share/fonts/opentype/inter', '/usr/share/fonts/truetype/dejavu', '/usr/share/fonts/truetype/liberation', '/usr/share/fonts']
    for n in names:
        for d in dirs:
            p = os.path.join(d, n)
            if os.path.exists(p):
                return ImageFont.truetype(p, size)
    return ImageFont.load_default(size)

def wrap(draw, text, f, width):
    lines, cur = [], ''
    for w in text.split():
        t = (cur + ' ' + w).strip()
        if draw.textlength(t, font=f) <= width: cur = t
        else: lines.append(cur); cur = w
    if cur: lines.append(cur)
    return lines

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--title', required=True); ap.add_argument('--category', required=True)
    ap.add_argument('--out', required=True); ap.add_argument('--photo', default=os.path.join(ROOT, 'public/img/trainer.jpg'))
    ap.add_argument('--theme', default='teal', choices=THEMES)
    a = ap.parse_args()
    c1, c2 = THEMES[a.theme]
    # diagonal gradient
    grad = Image.new('RGB', (W, H))
    px = grad.load()
    for y in range(H):
        for x in range(0, W, 2):
            t = (x / W * 0.7 + y / H * 0.3)
            col = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
            px[x, y] = col
            if x + 1 < W: px[x + 1, y] = col
    img = grad.convert('RGBA')
    deco = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(deco)
    d.ellipse((990, -260, 1560, 400), fill=(255, 255, 255, 30))
    d.ellipse((-160, 520, 340, 1020), fill=(255, 255, 255, 26))
    img = Image.alpha_composite(img, deco)
    draw = ImageDraw.Draw(img)
    x0 = 80
    # brand line
    fb = font(True, 30)
    s1, s2, s3 = 'MAHFUZ', 'ACADEMY', '  ·  BLOG'
    def spaced(x, y, s, fill):
        for ch in s:
            draw.text((x, y), ch, font=fb, fill=fill); x += draw.textlength(ch, font=fb) + 5
        return x
    x = spaced(x0, 82, s1, (255, 255, 255)); x = spaced(x, 82, s2, LIME); spaced(x, 82, s3, (255, 255, 255))
    # category pill
    fp = font(True, 26)
    tw = draw.textlength(a.category, font=fp)
    draw.rounded_rectangle((x0, 150, x0 + tw + 40, 196), radius=23, fill=LIME)
    draw.text((x0 + 20, 157), a.category, font=fp, fill=(16, 32, 31))
    # title
    size = 76
    while True:
        ft = font(True, size)
        lines = wrap(draw, a.title, ft, 760)
        if len(lines) <= 3 or size <= 52: break
        size -= 4
    y = 236
    for ln in lines[:4]:
        draw.text((x0, y), ln, font=ft, fill=(255, 255, 255)); y += int(size * 1.12)
    # byline
    draw.text((x0, 676), 'MD Hasan Mahfuz  ·  mahfuzacademy.site', font=font(False, 28), fill=(255, 255, 255))
    # round photo with lime ring
    if a.photo and os.path.exists(a.photo):
        D = 370
        ph = Image.open(a.photo).convert('RGB')
        s = min(ph.size); ph = ph.crop(((ph.width - s) // 2, 0, (ph.width - s) // 2 + s, s)).resize((D, D), Image.LANCZOS)
        mask = Image.new('L', (D, D), 0); ImageDraw.Draw(mask).ellipse((0, 0, D, D), fill=255)
        cx, cy = 1110, 400
        shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(shadow).ellipse((cx - D // 2 - 6, cy - D // 2 + 10, cx + D // 2 + 18, cy + D // 2 + 26), fill=(0, 0, 0, 70))
        img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(14)))
        draw = ImageDraw.Draw(img)
        draw.ellipse((cx - D // 2 - 12, cy - D // 2 - 12, cx + D // 2 + 12, cy + D // 2 + 12), fill=LIME)
        img.paste(ph, (cx - D // 2, cy - D // 2), mask)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    img.convert('RGB').save(a.out, 'JPEG', quality=82, optimize=True, progressive=True)
    print(a.out, os.path.getsize(a.out) // 1024, 'KB')

if __name__ == '__main__':
    main()
