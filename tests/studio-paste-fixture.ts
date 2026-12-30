// 실제 출하 파일에서 붙여넣기 함수와 의존 함수만 가져옵니다.
// 압축 때 매번 바뀌는 이름이나 브라우저·Electron 시작 코드에는 의존하지 않습니다.
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const assets = 'public/rhwp-studio/assets';
const entries = readdirSync(assets).filter(name => /^index-.*\.js$/.test(name));
if (entries.length !== 1) throw new Error('스튜디오 진입 파일이 하나여야 합니다.');
const source = readFileSync(`${assets}/${entries[0]}`, 'utf8');
const file = ts.createSourceFile(entries[0], source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
const functions = file.statements.filter(ts.isFunctionDeclaration);
function findHandler(marker: string) {
  const matches = functions.filter(fn => fn.getText(file).includes(marker));
  if (matches.length !== 1 || !matches[0].name) throw new Error(`붙여넣기 함수를 확인하세요. ${marker}`);
  return matches[0];
}

const onPaste = findHandler('[paste] RTF 그림 삽입 실패');
const pasteImage = findHandler('[InputHandler] 클립보드 이미지 삽입 실패');
const calls = [...onPaste.getText(file).matchAll(/\bawait\s+([\w$]+)\(/g)];
if (calls.length !== 1) throw new Error('비동기 그림 변환 호출을 확인하세요.');
const converter = calls[0][1];
const start = functions.find(fn => fn.name?.text === converter);
if (!start || start.pos >= onPaste.pos || onPaste.pos >= pasteImage.pos) throw new Error('붙여넣기 함수 순서가 달라졌습니다.');

// 함수와 문자열·정규식 상수만 평가합니다. 변환 완료 시점은 시험에서 결정합니다.
function literal(node?: ts.Expression): boolean {
  return !!node && (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node)
    || (ts.isArrayLiteralExpression(node) && node.elements.every(literal)));
}
const declarations: string[] = [];
// Both paste handlers also call shared helpers emitted before
// the converter. Follow their direct calls without running module setup.
const shared = new Map(functions.filter(fn => fn.pos < start.pos && fn.name)
  .map(fn => [fn.name!.text, fn]));
function includeHelpers(node: ts.Node) {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const helper = shared.get(node.expression.text);
    if (helper) {
      shared.delete(node.expression.text);
      declarations.push(helper.getText(file));
      includeHelpers(helper);
    }
  }
  ts.forEachChild(node, includeHelpers);
}
includeHelpers(onPaste);
includeHelpers(pasteImage);
for (const stmt of file.statements) {
  if (stmt.pos < start.end || stmt.end > pasteImage.end) continue;
  if (ts.isFunctionDeclaration(stmt)) declarations.push(stmt.getText(file));
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && literal(decl.initializer)) declarations.push(`var ${decl.getText(file)};`);
    }
  }
}

export function shippedPaste(kind: 'image' | 'rtf', globals: Record<string, unknown>, inlineImages?: unknown) {
  const handler = kind === 'image' ? pasteImage : onPaste;
  return runInNewContext(`${declarations.join('\n')}\n${handler.name!.text}`, { ...globals, [converter]: inlineImages });
}

export function pasteTarget() {
  const position = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  return {
    active: true,
    isComposing: false,
    isFormMode: () => false,
    history: { peekUndoTop: () => null },
    isSameTextContainer: (a: typeof position, b: typeof position) =>
      a.sectionIndex === b.sectionIndex && a.paragraphIndex === b.paragraphIndex,
    cursor: {
      hasSelection: () => true,
      getPosition: () => ({ ...position }),
      getSelection: () => ({ anchor: { ...position, charOffset: 2 } }),
      captureCellSelection: () => null,
      isInFootnote: () => false,
      isInPictureObjectSelection: () => false,
      isInTableObjectSelection: () => false,
      isInHeaderFooter: () => false,
    },
  };
}
