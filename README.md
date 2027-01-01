# 재글

Mac에서 한글 문서(HWPX·HWP)를 열고 고치는 문서 편집기입니다.

## 내려받기

[릴리스 페이지](https://github.com/jaefoto/jaegeul/releases/latest)에서 `jaegeul-<버전>-arm64.dmg`를 받습니다. Apple Silicon(M1 이후) Mac에서 쓸 수 있습니다.

Intel Mac은 1.0.1부터 지원하지 않습니다. 마지막 Intel용은 [1.0.0](https://github.com/jaefoto/jaegeul/releases/tag/v1.0.0)입니다.

DMG를 열고 재글을 응용 프로그램 폴더로 옮깁니다. Apple의 공증을 받지 않은 앱이라 처음 열 때 한 번 막힙니다.

1. 재글을 열면 나오는 경고 창에서 **완료**를 누릅니다. **휴지통으로 이동**을 누르면 앱이 지워집니다.
2. **시스템 설정 → 개인정보 보호 및 보안**에서 재글 옆의 **그래도 열기**를 누르고 Mac 암호나 Touch ID로 확인합니다.

다음부터는 바로 열립니다.

## 업데이트

새 버전이 나오면 재글이 알려 줍니다. **업데이트**를 누르면 재글이 닫히고, 함께 들어 있는 업데이트 프로그램이 새 버전을 받아 설치합니다. **재글 → 업데이트 확인**에서 직접 확인할 수도 있습니다.

1.0.0과 1.0.1에는 업데이트 프로그램이 없습니다. 이 버전을 쓰고 있다면 최신 버전을 위의 방법으로 한 번만 직접 설치해 주세요.

## 할 수 있는 일

- **열기:** HWPX, HWP, DOCX, PDF
- **저장:** HWPX, PDF. HWP와 DOCX를 고치면 HWPX로 저장합니다.
- **편집:** 글자·문단 모양, 표, 그림, 수식, 머리말·꼬리말, 각주, 편집 용지, 찾아 바꾸기
- **자동 복구:** 앱이 갑자기 꺼져도 저장하지 않은 내용을 복구본에서 다시 엽니다.
- **원본 보존:** 고치지 않은 문서는 원본 그대로 두고, 고친 문서에서도 재글이 모르는 데이터는 지우지 않습니다.

macOS 13 이상, Apple Silicon(M1 이후) Mac에서 실행됩니다.

## 인터넷 접속

문서를 외부로 보내지 않습니다. 재글이 인터넷에 접속하는 경우는 다음과 같습니다.

- 문서에 쓰인 일부 글꼴을 `cdn.jsdelivr.net`에서 받습니다.
- 새 버전이 있는지 `jaegeul.kro.kr`에서 확인하고, **업데이트**를 누르면 그곳에서 파일을 받습니다.
- **재글 → 피드백 보내기**에서 보내기를 누르면 적은 내용과 앱·macOS 버전을 개발자에게 보냅니다. 문서는 첨부하지 않습니다.

## 단축키

| 기능 | 단축키 |
| --- | --- |
| 열기 / 저장 / 인쇄 | ⌘O / ⌘S / ⌘P |
| 되돌리기 / 다시 실행 | ⌘Z / ⇧⌘Z |
| 찾기 / 찾아 바꾸기 | ⌘F / ⇧⌘H |
| 글자 모양 / 문단 모양 | ⌘L / ⌘T |
| 편집 용지 | F7 |
| 쪽 나누기 | ⌃Return |

## 아직 안 되는 것

- HWP 형식으로는 저장하지 않습니다.
- 복잡한 문서는 한글과 줄바꿈이나 쪽 나눔이 다를 수 있습니다.
- 메뉴에 흐리게 보이는 기능은 아직 만들지 않은 기능입니다.

자세한 목록은 [남은 차이](docs/GAPS.md)에 있습니다.

## 직접 빌드하기

Mac, Node.js 22.15 이상, Xcode 명령줄 도구가 필요합니다. 먼저 [한컴 내려받기 페이지](https://www.hancom.com/support/downloadCenter/download)에서 함초롬체 압축 파일을 받아 주세요. `npm run fonts`가 그 안의 글꼴을 확인해 제자리에 넣습니다.

```sh
npm ci
npm run fonts -- ~/Downloads/HancomFont.zip
npm run build
npm run electron
```

시험은 다음과 같이 실행합니다.

```sh
npm test
npm run test:e2e
```

앱을 포장하는 방법은 [포장 안내](docs/PACKAGING.md)를 참고하세요.

## 폴더 구조

| 폴더 | 내용 |
| --- | --- |
| `src/` | 편집 화면, 명령, HWPX 읽기와 쓰기 |
| `electron/` | 창, 메뉴, 파일 저장, 인쇄 |
| `updater/` | 업데이트 프로그램 |
| `public/rhwp-studio/` | 문서 편집 영역([rhwp](https://github.com/edwardkim/rhwp)) |
| `scripts/` | 포장과 시험 |
| `tests/`, `samples/` | 시험과 예제 문서 |

## 문의

불편한 점은 앱의 **재글 → 피드백 보내기**로 보내 주세요. GitHub 계정은 필요 없습니다. [이슈](https://github.com/jaefoto/jaegeul/issues)에 남겨도 됩니다. 개인정보가 든 문서는 첨부하지 마세요.

## 라이선스

코드는 [MIT](LICENSE)입니다. 문서 편집 영역은 MIT 라이선스인 [rhwp](https://github.com/edwardkim/rhwp)를 고쳐 쓰고, 도구 그림은 [lucide](https://lucide.dev)를 씁니다. 함께 넣은 글꼴은 MIT가 아니라 글꼴마다 정해진 조건을 따릅니다. 자세한 내용은 [자산 출처와 조건](docs/ASSET_NOTICES.md)에 있습니다.

본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

재글은 한글과컴퓨터와 관련이 없는 개인 프로젝트입니다.
