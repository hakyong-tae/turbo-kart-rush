# Drift Kart — Verse8 등록 에셋 / Verse8 listing assets

2026-11-23 제작. 게임 이름이 Drift Dash GP에서 Drift Kart(드리프트 카트)로 바뀐 뒤의 세트.
Made 2026-11-23, after the rename from Drift Dash GP to Drift Kart.

> 영상(mp4)은 용량 때문에 저장소에 넣지 않고 GitHub 릴리스에 첨부했다: https://github.com/hakyong-tae/turbo-kart-rush/releases/tag/marketing-2026-11-23
> The mp4 files are not in the repository; download them from the release above.

| 파일 / File | 규격 / Spec | 용도 / Use |
|---|---|---|
| `drift-kart_thumbnail_ko-en_1080x1080.png` | 1080×1080 | 1:1 썸네일, 한글+영문 제목 / 1:1 thumbnail, KO + EN title |
| `drift-kart_thumbnail_ko-en_1024x1024.png` | 1024×1024 | 같은 그림 1024 / same at 1024 |
| `drift-kart_gameplay_13s_1080x1080.mp4` (릴리스) | 1080×1080, 13초, 30fps, 무음, 8.3MB | 정사각 플레이 영상 / square gameplay clip |
| `drift-kart_preview_landscape_1920x1080_10mb.mp4` (릴리스) | 1920×1080, 10MB 이하 | 가로 미리보기 / landscape preview |
| `drift-kart_preview_portrait_1080x1620_10mb.mp4` (릴리스) | 1080×1620, 10MB 이하 | 세로 미리보기 / portrait preview |

- 10MB 이하 미리보기는 `marketing/crazygames`의 36MB 영상을 `tools/preview_10mb.py`로 다시 압축한 것.
  The ≤10 MB previews are the CrazyGames videos re-encoded with `tools/preview_10mb.py`.
- 정사각 영상은 `tools/square.py`, 썸네일은 `tools/thumb.mjs`로 만든다.
