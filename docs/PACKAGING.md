# 앱 포장하기

Mac, Node.js 22.15 이상, Xcode 명령줄 도구, Python 3이 필요합니다.

```sh
npm ci
npm run fonts -- ~/Downloads/HancomFont.zip   # 한컴 공식 페이지에서 받은 함초롬체 압축 파일
npm run build
HANCRAFT_PACKAGE_ARCH=arm64 npm run package
```

결과는 `release/versions/<버전>/재글-darwin-<arch>/재글.app`입니다. 같은 버전의 결과가 있으면 덮어쓰지 않고 멈춥니다.

업데이트 프로그램(`updater/`)은 처음 포장할 때 함께 빌드해 앱 안에 넣습니다. 업데이트를 받을 주소와 서명 확인용 공개 키는 `updater/update-config.json`에 있습니다. 고친 앱을 따로 배포하려면 이 두 값을 자기 것으로 바꾸세요.

DMG는 앱을 포장한 다음 만듭니다.

```sh
python3 -m venv tools/dmg-layout-venv
tools/dmg-layout-venv/bin/pip install -r tools/dmg-layout-requirements.txt
HANCRAFT_PACKAGE_ARCH=arm64 npm run installer
```

앱은 이름이 들어가지 않는 로컬 서명을 씁니다. 자기 인증서로 서명하려면 `HANCRAFT_MAC_SIGNING_IDENTITY`에 지정하세요.

## 포장한 앱 시험

```sh
export HANCRAFT_TEST_EXECUTABLE="$PWD/release/versions/<버전>/재글-darwin-arm64/재글.app/Contents/MacOS/재글"
node scripts/verify-electron.mjs   # 창, 메뉴, 정보, 글꼴
node scripts/verify-rhwp.mjs       # 편집, 저장, PDF, 되돌리기
node scripts/verify-dialogs.mjs    # 편집 용지, 글자·문단 모양, 찾아 바꾸기
```

## 문서 편집 영역

`public/rhwp-studio`와 `public/rhwp-sdk`는 [rhwp](https://github.com/edwardkim/rhwp)를 고쳐 빌드한 결과입니다. 고친 소스는 아직 공개하지 않아 이 저장소만으로는 엔진을 다시 빌드할 수 없습니다. 앱 화면과 포장은 그대로 빌드할 수 있습니다.
