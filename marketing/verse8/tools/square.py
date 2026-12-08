#!/usr/bin/env python3
"""Verse8 square gameplay video for Drift Kart, cut from the capture-v2.mjs race frames.

  WORK=<dir with race/<circuit>/f0000.jpg + scores.json> OUT=<dir> python3 square.py

1080x1080, 30 fps, 13.0 s, H.264, no audio, under the store's 10 MB cap. Six circuits of 65 frames
each: the centre 1620x1620 of each 2880x1620 frame, scaled to 1080. Real gameplay at real speed,
HUD hidden, no title card (the footage carries no edition name, so it suits either edition).
"""
import json, os, subprocess

WORK, OUT = os.environ['WORK'], os.environ['OUT']
FPS, CUT = 30, 65
ORDER = ['sunny-circuit', 'neon-nexus', 'stunt-park', 'magma-ridge', 'frostbite-falls', 'coral-coast']

def score(a):
    if not a: return 0
    return (1.2 if a['drift'] else 0) + 0.4 * a['drift'] + 1.5 * a['boost'] + 0.5 * min(a['pack'], 3) + min(a['hit'], 3) + 1.5 * a['air'] + a['star'] - 3.0 * a['spin']

starts = []
for slug in ORDER:
    v = [score(a) for a in json.load(open(f'{WORK}/race/{slug}/scores.json'))]
    best = max(range(0, len(v) - CUT + 1), key=lambda i: sum(v[i:i + CUT]))
    starts.append((slug, best))
    print(f'{slug}: frames {best}-{best + CUT - 1}  score {sum(v[best:best + CUT]) / CUT:.2f}')

args = ['ffmpeg', '-y', '-loglevel', 'error']
for slug, st in starts:
    args += ['-framerate', str(FPS), '-start_number', str(st), '-i', f'{WORK}/race/{slug}/f%04d.jpg']
vf = 'crop=1620:1620:630:0,scale=1080:1080:flags=lanczos:in_color_matrix=bt601:out_color_matrix=bt709:in_range=pc:out_range=tv'
parts = [f'[{i}:v]trim=end_frame={CUT},setpts=PTS-STARTPTS,{vf},setsar=1,format=yuv420p[c{i}]' for i in range(len(starts))]
parts.append(''.join(f'[c{i}]' for i in range(len(starts))) + f'concat=n={len(starts)}:v=1:a=0[v]')
out = f'{OUT}/drift-kart_gameplay_13s_1080x1080.mp4'
# Two passes at a fixed rate: 5.4 Mbps x 13 s is about 8.8 MB, under the 10 MB cap.
COLOUR = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']
common = args + ['-filter_complex', ';'.join(parts), '-map', '[v]', '-an', '-r', str(FPS), '-c:v', 'libx264', '-preset', 'slow',
                 '-b:v', '5400k', '-maxrate', '7000k', '-bufsize', '10M', '-pix_fmt', 'yuv420p', *COLOUR, '-passlogfile', f'{WORK}/pass-square']
subprocess.run(common + ['-pass', '1', '-f', 'null', '/dev/null'], check=True)
subprocess.run(common + ['-pass', '2', '-movflags', '+faststart', out], check=True)
print('wrote', out, f'{os.path.getsize(out) / 1048576:.2f} MB')
