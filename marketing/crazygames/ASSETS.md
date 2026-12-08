# Drift Kart — CrazyGames 커버·미리보기 영상 / Covers and preview videos

2차 제작 2026-11-23. 게임 저장소 커밋 `35d35c5`(그래픽 개편 + 2차 수정)의 CrazyGames판 개발 서버(`vite --mode crazygames`, `?gfx=high`)에서 찍었다.
1차(2026-11-20, 그래픽 개편 전) 커버는 이 파일들의 이전 커밋(git 기록)에 있다.

> 영상(mp4)은 용량 때문에 저장소에 넣지 않고 GitHub 릴리스에 첨부했다: https://github.com/hakyong-tae/turbo-kart-rush/releases/tag/marketing-2026-11-23
> The mp4 files are not in the repository; download them from the release above.

## 파일 / Files

| 파일 | 규격 | 용도 |
|---|---|---|
| `cover_landscape_1920x1080.png` | 1920×1080 (16:9) | 가로 커버 / Landscape cover |
| `cover_portrait_800x1200.png` | 800×1200 (2:3) | 세로 커버 / Portrait cover |
| `cover_square_800x800.png` | 800×800 (1:1) | 정사각 커버 / Square cover |
| `preview_landscape_1920x1080.mp4` | 1920×1080, 30fps, 17.8초, 무음, 36MB | 가로 미리보기 / Landscape preview |
| `preview_portrait_1080x1620.mp4` | 1080×1620 (2:3), 30fps, 17.8초, 무음, 36MB | 세로 미리보기 / Portrait preview |
| `keyart/keyart_sunny_2880x1620.jpg` | 2880×1620 | 커버 원본 컷(글자 없음) |
| `keyart/logo-trim.png` | 투명 배경 | 게임 안 워드마크 DRIFT KART |

## 1차와 달라진 점

- 커버: 출발 직후 컷 → **드리프트 중인 컷**. 카트가 화면의 3분의 1을 차지하고 경쟁 카트 4대가 뒤따른다. 서킷은 Sunny Circuit(밝은 하늘).
- 영상: 새 그래픽(조명·하늘·잔디·타이어 자국)으로 다시 찍었다. 컷 순서는 Sunny Circuit → Neon Nexus → Stunt Park → Magma Ridge → Frostbite Falls → Coral Coast.

## CrazyGames 규격 대조 (docs.crazygames.com/requirements/game-covers, 26-11-20 확인)

- 커버 3종(16:9 1920×1080, 2:3 800×1200, 1:1 800×800), 같은 그림: 충족
- 커버 글자는 게임 제목만, 테두리·아이콘·스토어 로고 없음: 충족(게임 안 워드마크만. 배경에 서킷 간판 글자가 작게 보인다)
- 영상 2종(16:9 1080p, 2:3 1080p), 15~20초, 50MB 이하, 무음: 충족(ffprobe로 확인: h264, 30fps, 17.8초, 오디오 트랙 없음)
- 영상에 홍보 문구·아이콘·검은 띠·마우스 커서 없음, 배속 없음(1/30초 스텝 캡처): 충족
- 첫 프레임은 커버(0.4초), 이후 실제 플레이 6컷 × 2.9초

## 알아둘 점

- **커버는 연출한 컷이다.** 실제 레이스에서 플레이어 카트가 드리프트하는 순간에 멈추고 카트 옆 낮은 카메라로 다시 찍었는데,
  그 순간 경쟁 카트가 화면에 없어서 가장 가까운 경쟁 카트 4대를 플레이어가 방금 지나온 길 위(4~16m 뒤)에 옮겨 그렸다.
  카트·서킷·효과는 전부 게임 그대로이고 합성한 것은 워드마크뿐이다. 플레이어 카트의 드리프트는 자동 주행에 드리프트 입력을 더해 낸 것이다.
- **영상은 연출 없는 실제 레이스다.** 개발용 자동 주행(`?auto=1`, 하드 AI)이 플레이어 카트를 몰았고 HUD만 숨겼다. 그래서 영상에는 드리프트가 거의 없다.
- 가로 영상은 2880×1620 캡처를 1.2배 당겨 1920×1080으로 줄였고, 세로 영상은 같은 프레임의 가운데 1080×1620이다.
- 가로 커버 왼쪽 위에 피트 건물의 회색 벽이 조금 보인다.

## 다시 만들기 / Regenerate

```bash
# 1) 게임 폴더에서 CrazyGames판 개발 서버
cd "/Users/hytae/Downloads/Drift Dash GP" && npx vite --mode crazygames --port 4942 --strictPort

# 2) 캡처 (WORK = 임시 폴더, 서킷당 약 1분. 하나씩 포그라운드로)
cd tools
WORK=/tmp/dk node logo.mjs
python3 -c "from PIL import Image; im=Image.open('/tmp/dk/logo.png'); b=im.getbbox(); im.crop((b[0]-8,b[1]-8,b[2]+8,b[3]+8)).save('/tmp/dk/logo-trim.png')"
WORK=/tmp/dk SHOWOFF=1 CAMS=d1,d2,d3,e1 NEAR=2 EVERY=18 MAX=14 STAGE=1 node capture-v2.mjs hero "Sunny Circuit" 80 5
for t in "Sunny Circuit" "Neon Nexus" "Stunt Park" "Magma Ridge" "Frostbite Falls" "Coral Coast"; do WORK=/tmp/dk node capture-v2.mjs race "$t" 24 7; done

# 3) 커버 → 영상 (커버가 먼저: 영상 첫 프레임에 쓴다)
WORK=/tmp/dk OUT=.. FOCUS=0.5,0.53 node covers-v2.mjs /tmp/dk/hero/sunny-circuit/<고른 컷>.jpg
WORK=/tmp/dk OUT=.. CUTS="sunny-circuit:0-720,neon-nexus:0-720,stunt-park:0-720,magma-ridge:0-720,frostbite-falls:0-720,coral-coast:0-720" python3 video.py
```

- `capture-v2.mjs hero`: `SHOWOFF=1`은 자동 주행에 드리프트 입력을 더한다. `NOSTAGE=1`을 주면 경쟁 카트를 옮기지 않는다(그러면 `NEAR=0`이어야 컷이 나온다).
- `covers-v2.mjs`의 `FOCUS`는 원본 컷에서 플레이어 카트의 위치(가로, 세로 비율)다.
- 레이스는 매번 다르게 흘러가므로 다시 찍으면 장면이 달라진다. 커버 컷은 `hero/` 후보를 눈으로 고른다.
- `logo.mjs`·`video.py`·`capture.mjs`·`covers.mjs`는 1차 때 그대로다(`capture.mjs`·`covers.mjs`는 1차 커버용).
