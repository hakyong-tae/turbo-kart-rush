# Drift Kart — 원스토어 등록 에셋 / ONE store kit

2026-11-23 제작. 게임 저장소 커밋 `527f23b`(이름 Drift Kart, 그래픽 개편 후)의 기본판에서 찍었다.
게임 저장소의 `marketing/onestore-kit/`(2026-10-21, 옛 이름·옛 화면)를 대체한다.

> 영상(mp4)은 용량 때문에 저장소에 넣지 않고 GitHub 릴리스에 첨부했다: https://github.com/hakyong-tae/turbo-kart-rush/releases/tag/marketing-2026-11-23
> The mp4 files are not in the repository; download them from the release above.

## 파일 / Files

| 파일 / File | 규격 / Spec | 내용 / Content |
|---|---|---|
| `00_STORE_TEXT.md` | — | 제목 · 장르/태그 · 짧은/긴 설명(KO → EN) · 결제/광고 · 크레딧 / listing copy |
| `graphic_1024x578.png` | 1024×578 | 대표 이미지: 워드마크 + 한 줄 소개 + 드리프트 컷 / feature graphic |
| `thumbnail_1024x1024.png`, `thumbnail_1080x1080.png` | 1:1 | 썸네일(영문 워드마크 + 한글 제목) / square thumbnail |
| `gameplay_13s_1080x1080.mp4` | 1080×1080, 30fps, 13초, 무음, 8.7MB | 플레이 영상(서킷 6곳) / gameplay video, silent |
| `ScreenShots/screenshot-01.png` | 1280×720 | 타이틀 · 로비 / title & lobby |
| `ScreenShots/screenshot-02.png` | 1280×720 | 레이서 선택(16명) / racer select |
| `ScreenShots/screenshot-03.png` | 1280×720 | 서킷 선택(16개) · 모드 · 그랑프리 / circuit, mode and Grand Prix select |
| `ScreenShots/screenshot-04.jpg` | 1280×720 | 부스트 · 슬립스트림(마그마 리지) / boost and slipstream |
| `ScreenShots/screenshot-05.jpg` | 1280×720 | 아이템 접전 · 후방 미러(코럴 코스트) / item scramble with the rear-view mirror |
| `ScreenShots/screenshot-06.jpg` | 1280×720 | 출발 직후 그리드 / the pack off the start line |
| `ScreenShots/screenshot-07.png` | 1280×720 | 차고 · 프리셋 / garage presets |
| `ScreenShots/screenshot-08.png` | 1280×720 | 레이스 결과 / results |
| `ScreenShots/phone-1.png` | 1280×720 | 폰 가로: 로비 / phone landscape: lobby |
| `ScreenShots/phone-2.jpg` | 1280×720 | 폰: 추월 · 터치 버튼(네온 넥서스) / overtake, touch buttons |
| `ScreenShots/phone-3.jpg` | 1280×720 | 폰: 레이스(네온 넥서스) / race |
| `ScreenShots/phone-4.png` | 1280×720 | 폰: 차고 / garage |
| `ScreenShots/phone-5.png` | 1280×720 | 폰: 오늘의 도전 / daily challenge |

- 스크린샷은 캡션·오버레이 없는 실제 게임 화면이다. 빌드 표시와 개발용 오버레이만 숨겼다. / Raw in-game screens; only the build badge and dev overlays are hidden.
- 모든 스크린샷 1280×720(16:9), 파일당 1MB 이하. 영상 10MB 이하. / All screenshots 1280×720, ≤ 1 MB each; the video is under 10 MB.
- 게임은 가로 전용이라 세로 스크린샷은 없다. / Landscape only, so no portrait shots.

## 알아둘 점

- **대표 이미지와 썸네일의 그림은 연출 컷이다.** 실제 레이스의 드리프트 순간을 카트 옆 카메라로 다시 찍으면서, 가까운 경쟁 카트 4대를 플레이어가 지나온 길 위에 옮겨 그렸다. 스크린샷과 영상은 연출 없는 실제 화면이다.
- 스크린샷은 기존 계정 상태(코인 300, 서킷 16개 열림)로 찍었다. 새 계정은 서킷 4개로 시작한다.
- 차고 스크린샷은 로컬 모의 결제(실제 결제 아님)로 차고 패스 보유 상태를 만든 뒤 찍었다.
- 결과 화면(08)은 `527f23b` 기준이다. 폰에서 넘치는 문제를 고치는 중이라 배치가 조금 달라질 수 있다.
- 문안의 숫자는 코드에서 다시 셌다(레이서 16 · 서킷 16 · 아이템 14 · 컵 5 · 광고 4종). 아이템 이름 "파란 등껍질"은 예전 문안 그대로 두었다.

## 다시 만들기 / Regenerate

게임 저장소의 `tools/marketing/shots.mjs` · `graphic.mjs`를 쓴다. 지금 게임에서는 두 군데를 고쳐야 돈다(`tools-patches/`에 차이를 넣어 두었다. 게임 저장소에는 아직 반영되지 않았다).

- `lib.mjs`: 새 저장은 곧바로 첫 레이스로 들어가므로 기존 계정 저장을 심고, 출석 창을 닫고, 결과 화면 자동 진행을 끈다.
- `graphic.mjs`: 한 줄 소개를 그라데이션 알약에서 노란 번호판 모양으로 바꿨다.

```bash
npx vite --port 4941 --strictPort &
SCENES=lobby,racers,tracks,garage node tools/marketing/shots.mjs desktop
SCENES=drift,item,pack,results TRACKS=3,10 node tools/marketing/shots.mjs desktop
TRACKS=9 node tools/marketing/shots.mjs phone
ZOOM=1.25 FOCUS=0.5,0.53 AT=0.72,0.55 node tools/marketing/graphic.mjs <드리프트 컷 1920×1080 png>
```

썸네일과 영상은 `../v8-assets/tools/`의 `thumb.mjs` · `square.py`, 드리프트 컷은 `../crazygames-assets/tools/capture-v2.mjs`로 만든다.
