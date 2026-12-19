# -*- coding: utf-8 -*-
"""公式ページ用：hp-shots.js で撮ったコマから GIF と画像を作る。
使い方: python toolsgif.py <hp-shots の出力フォルダ> <site_work フォルダ>
  demo_tools.gif（800×450）, feat_xls_desk.jpg, feat_xls_preview.jpg, feat_tools.jpg"""
import os, sys, json
from PIL import Image, ImageDraw, ImageFilter

cap, out = sys.argv[1], sys.argv[2]
meta = json.load(open(os.path.join(cap, 'frames.json'), encoding='utf-8'))
W, H = meta['W'], meta['H']; OW, OH = 800, 450

def cursor(im, p):
    if not p: return
    x, y = p['x'], p['y']; d = ImageDraw.Draw(im)
    pts = [(0, 0), (0, 21), (5, 16), (9, 25), (13, 23), (9, 15), (16, 15)]
    d.polygon([(x + a, y + b) for a, b in pts], fill='white', outline='black')

def window(bg, fg, box):
    im = bg.copy().convert('RGB')
    im = Image.blend(im, Image.new('RGB', im.size, (30, 34, 40)), 0.25)       # 後ろのデスクを少し暗く
    sh = Image.new('RGBA', im.size, (0, 0, 0, 0)); ImageDraw.Draw(sh).rectangle([box['x'] + 6, box['y'] + 10, box['x'] + box['w'] + 6, box['y'] + box['h'] + 10], fill=(0, 0, 0, 110))
    im = Image.alpha_composite(im.convert('RGBA'), sh.filter(ImageFilter.GaussianBlur(10))).convert('RGB')
    im.paste(fg.convert('RGB'), (box['x'], box['y'])); return im

frames, durs = [], []
for f in meta['frames']:
    im = Image.open(os.path.join(cap, 'frames', f['file'])).convert('RGB')
    if f.get('overlay'): im = window(Image.open(os.path.join(cap, f['bg'])), im, f['overlay'])
    cursor(im, f.get('cur'))
    frames.append(im.resize((OW, OH), Image.LANCZOS)); durs.append(f['hold'])
# 共通のパレット（色のちらつきを防ぐ）
pal = Image.new('RGB', (OW, OH * 4)); [pal.paste(frames[i], (0, OH * k)) for k, i in enumerate([0, len(frames) // 3, 2 * len(frames) // 3, -1])]
pal = pal.quantize(colors=200, method=Image.Quantize.MEDIANCUT)
q = [fr.quantize(palette=pal, dither=Image.Dither.NONE) for fr in frames]
q[0].save(os.path.join(out, 'demo_tools.gif'), save_all=True, append_images=q[1:], duration=durs, loop=0, optimize=True, disposal=1)
Image.open(os.path.join(cap, 'desk.png')).convert('RGB').save(os.path.join(out, 'feat_xls_desk.jpg'), quality=86, optimize=True)
Image.open(os.path.join(cap, 'preview.png')).convert('RGB').save(os.path.join(out, 'feat_xls_preview.jpg'), quality=86, optimize=True)
t = window(Image.open(os.path.join(cap, 'desk_bg.png')), Image.open(os.path.join(cap, 'tool_done.png')), meta['frames'][-1]['overlay'])
t.save(os.path.join(out, 'feat_tools.jpg'), quality=86, optimize=True)
for n in ('demo_tools.gif', 'feat_xls_desk.jpg', 'feat_xls_preview.jpg', 'feat_tools.jpg'): print(n, os.path.getsize(os.path.join(out, n)))
