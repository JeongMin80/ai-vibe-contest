# 환한길 · 밤길 안심 경로

> 빠른 길 말고, 환하고 안전한 길로.

공공데이터(CCTV, 보안등, 안전비상벨)로 **길마다 안전 점수**를 매겨, 늦은 밤 걸어서 귀가하는 대학생에게 **조금 돌아가더라도 더 밝고 안전한 길**을 추천하는 웹서비스입니다.

2026학년도 AI 활용 역량강화 프로그램 · AI 바이브 코딩 챌린지 출품작

| | |
|---|---|
| 🌐 **서비스 주소** | **https://hwanhangil.vercel.app** (휴대폰·PC 브라우저, 설치·로그인 없음) |
| 👀 **바로 보기** | 첫 화면의 **"예시 경로로 먼저 보기"** → 전주교대 → 한옥마을: 거의 같은 시간에 어두운 길 400m 줄임 |
| 🎬 **시연 영상** | [docs/demo/hwanhangil-demo.mp4](docs/demo/hwanhangil-demo.mp4) (자막, 약 95초) |
| 🗺️ **서비스 지역** | 전주(전북대·전주교대), 군산(국립군산대), 제주(제주대) 주변 |
| ✅ **실제 사이트 점검** | 18단계 모두 통과, 오류 0건 → [docs/live-check.md](docs/live-check.md) |

## 화면

| 첫 화면 | 안심 경로 | 두 경로 비교 | 길 안내 | 가까운 안전한 곳 |
|---|---|---|---|---|
| ![첫 화면](docs/screenshots/01-home.png) | ![안심 경로](docs/screenshots/02-route.png) | ![두 경로 비교](docs/screenshots/02b-route-compare.png) | ![길 안내](docs/screenshots/03-navigation.png) | ![주변](docs/screenshots/04-safe-nearby.png) |

휴대폰에서는 경로를 찾으면 결과 창이 접혀 지도가 넓게 보이고, "두 경로 비교 · 조건 바꾸기"를 누르면 펼쳐집니다.

## 핵심 기능

- **안심 경로**: 최단 경로와 안심 경로를 나란히 비교하고, 무엇이 나아지는지 한 줄로 알려 줍니다("거의 같은 시간에, 어두운 길을 400m 줄여요"). 피한 어두운 길은 지도에 빨간 점선과 이름표로 표시합니다.
  - 안전 우선 정도: 조금 · 보통 · 최대
  - 해가 지면(그날의 실제 일몰 시각) 조명 없는 산길·공원길을 더 피합니다.
- **길 안내**: 남은 거리, 지금 걷는 길의 안전 정도, 앞쪽 어두운 구간 예고. 경로 이탈·어두운 길·도착을 음성과 진동으로 알려 줍니다.
- **가족 알림**: 📨 출발 알리기(도착 예정 시각 + 경로 링크), 📨 도착 알리기. 예상보다 한참 늦으면 휴대폰이 먼저 **"괜찮으세요?"**라고 묻고, 버튼 하나로 지금 위치를 보낼 수 있습니다.
- **가까운 안전한 곳**: 가장 가까운 지구대·24시 편의점·안전비상벨까지 안심 경로, 112 바로 걸기.
- **그 밖에**: 장소 검색, 집까지 버튼 한 번(내 장소 저장), 경로 공유 링크, 시민 제보(가로등 고장·매우 어두움 → 14일 동안 경로에 반영), 홈 화면 설치(PWA)와 인터넷 없이 쓰기.

## 어떻게 동작하나요

![서비스 구조](docs/diagrams/architecture.png)

1. **데이터 준비**: 도로를 구간으로 나누고 구간마다 50m 안 CCTV, 30m 안 조명, 100m 안 비상벨을 세어 0~100점을 매깁니다(CCTV 40% · 조명 35% · 도로 종류 20% · 비상벨 5%).
2. **경로 계산**: `비용 = 거리 × (1 + 안전 가중치 × 위험도)`가 가장 작은 길을 찾습니다. 계산은 **사용자 휴대폰 안에서** 해서 서버 부담이 없고, 출발·도착 위치를 서버로 보내지 않습니다.
3. **낙인 없는 기준**: 범죄 통계를 쓰지 않고 "안전시설이 있는 곳"만 기준으로 삼아, 특정 동네를 위험 지역으로 낙인찍지 않습니다.

## AI로 만든 과정 (바이브 코딩)

AI 코딩 도구 **Claude Code**와 함께 만들었습니다. 사람이 방향과 규칙을 정하고, AI가 **구현 → 자동 점검 → 화면 확인 → 배포 → 기록**을 한 바퀴로 29번 반복했습니다.

- [개발기록.md](개발기록.md): 단계마다 과정 · 문제 · 판단
- [작업일지.md](작업일지.md): 루프마다 한 일 · 바뀐 파일 · 검증 · 커밋
- [개선목록.md](개선목록.md): 사용자 의견과 개선 항목 순서
- [기능정의서.md](기능정의서.md): 기능 정의
- [제출정리.md](제출정리.md): **지원서 작성 가이드** (항목별 붙여 넣을 글, 시연 영상 대본, 제출 체크리스트)

## 사용 데이터

| 데이터 | 출처 |
|---|---|
| CCTV 위치 | 행정안전부_CCTV정보 조회서비스 (공공데이터포털) |
| 안전비상벨 위치 | 행정안전부_안전비상벨위치정보 조회서비스 (공공데이터포털) |
| 보안등 위치 | 행정안전부_전국보안등정보표준데이터 (공공데이터포털, 시 기관코드로 거름) |
| 큰길 가로등 (추정) | OpenStreetMap 도로 종류로 추정 (실제 위치 데이터는 전주시 자체 키 필요) |
| 편의점·지구대, 장소 검색 | 카카오 로컬 API (실시간 조회, 저장하지 않음) |
| 시민 제보 | Supabase (서울 리전) |
| 도로망·배경 지도 | © OpenStreetMap 기여자 (ODbL) |

**한계**: 캠퍼스 안 CCTV는 공개되지 않아 포함하지 않았고, 제주는 공개된 CCTV가 약 200곳뿐이라 점수가 낮게 나올 수 있습니다. 안전 점수는 참고 지표이며, 위급할 때는 112에 신고하세요.

## 개발 환경에서 실행하기

```bash
npm install
cp .env.example .env.local   # 값 채우기 (공공데이터포털·카카오·Supabase 키)
npm run dev                  # http://localhost:3000
```

## 점검과 자료 만들기

```bash
npm test             # 기능 점검 8종 (경로·내 장소·길 안내·공유·밤·제보·지역·음성)
npm run lint
npm run build
npm run check:live   # 실제 사이트를 휴대폰 크기 Edge로 자동 조작해 18단계 점검 → docs/live-check.md
npm run screens      # 화면 사진 → docs/screenshots/
npm run demo-video   # 자막 시연 영상(약 95초, 소리 없음) → docs/demo/
node scripts/make-diagram.mjs   # 서비스 구조도 → docs/diagrams/architecture.png
```

## 데이터 다시 받기

```bash
# 지역: 전주시 | 군산시 | 제주시
node scripts/fetch-mois.mjs cctv 군산시     # CCTV (공공데이터포털 인증키 필요)
node scripts/fetch-mois.mjs bell 군산시     # 안전비상벨
node scripts/fetch-lamps.mjs 군산시         # 보안등 (전국 표준데이터)
node scripts/fetch-osm.mjs 군산시           # 도로망 (OpenStreetMap)
node scripts/build-graph.mjs 군산시         # 경로용 도로 데이터 → public/data/gunsan/graph.json
node scripts/build-facilities.mjs 군산시    # 지도용 시설 데이터 → public/data/gunsan/facilities.json
node scripts/make-og.mjs                    # 공유 미리보기 그림 (Windows Edge 필요)
```

## 기술 구성

Next.js 16 · React 19 · TypeScript · Tailwind CSS · Leaflet · Supabase · Vercel · PWA(서비스 워커)
