# 자산 출처와 조건

본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

재글은 한글과컴퓨터와 관련이 없는 개인 프로젝트입니다. 한글, 한컴, HWP는 각 권리자의 상표입니다.

| 자산 | 출처와 조건 | 파일 |
| --- | --- | --- |
| 재글 코드 | MIT License | `LICENSE` |
| ㅈ 앱 아이콘 | 이 프로젝트에서 새로 그린 벡터. MIT License | `public/assets/jaecom-icon.svg`, `electron/jaecom.icns` |
| 도구 그림 | [lucide](https://lucide.dev) (ISC License, 일부는 Feather의 MIT). 글자색 그림만 lucide의 Baseline에서 밑줄을 뺀 것 | `src/components/NativeIcons.tsx` |
| 문서 편집 영역과 엔진 | [rhwp](https://github.com/edwardkim/rhwp) (MIT, Copyright (c) Edward Kim)를 고쳐 빌드한 것. 고친 소스는 아직 공개하지 않음 | `public/rhwp-studio/`, `public/rhwp-sdk/` |
| 함초롬바탕·함초롬돋움 | 한글과컴퓨터의 [공식 무료 배포본](https://www.hancom.com/support/downloadCenter/download)을 수정하지 않고 앱에 포함. 자유롭게 배포할 수 있지만 상업적인 목적으로는 배포하거나 수정할 수 없음. MIT 대상이 아님 | `public/fonts/hamchorom/`(저장소에는 글꼴 파일을 넣지 않음) |
| 그 밖의 글꼴 | 글꼴마다 SIL OFL 1.1, GUST Font License, 카페24 무료 배포 조건 등을 따름 | `public/rhwp-studio/THIRD_PARTY_LICENSES.md`, `public/rhwp-studio/fonts/FONTS.md` |

npm 패키지의 라이선스 원문은 포장할 때 앱 안의 `THIRD_PARTY_NOTICES.md`에 모읍니다. Electron과 Chromium의 고지는 앱의 `Contents/Resources`에 있는 `LICENSE.electron.txt`와 `LICENSES.chromium.html`입니다.
