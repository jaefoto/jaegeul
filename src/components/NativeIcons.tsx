import {
  AlignCenter, AlignHorizontalSpaceBetween, AlignJustify, AlignLeft, AlignRight, Bold, ChartColumn, CircleHelp, ClipboardPaste, Columns2,
  Copy, createLucideIcon, File, FolderOpen, Highlighter, Image, Italic, Lock, Minus, MoveHorizontal, PaintRoller, PanelRight, Plus, Printer,
  Redo2, Save, Scan, Scissors, Search, Shapes, SquareDashedMousePointer, Strikethrough, Table, TextCursorInput, Underline, Undo2, type LucideIcon,
} from 'lucide-react';

// lucide의 Baseline에서 밑줄만 뺀 그림. 글자색 막대는 도구 모음이 현재 색으로 따로 그린다.
const TextColor = createLucideIcon('TextColor', [['path', { d: 'm6 14.5 6-12 6 12', key: 'a' }], ['path', { d: 'M8 10.5h8', key: 'b' }]]);
const plain = '#e6e6ea', blue = '#4da3ff', green = '#3dd16a', yellow = '#ffd13b', orange = '#ff9f2e', purple = '#c58bff', sky = '#6bd3f5', red = '#ff6f66';

// [그림, 선 색, 안쪽을 같은 색으로 옅게 채울지]
const icons = {
  lg_cut: [Scissors, red, false], lg_copy: [Copy, blue, true], lg_paste: [ClipboardPaste, yellow, true], lg_copyproperty: [PaintRoller, purple, true],
  lg_inserttabledlg: [Table, blue, true], lg_insertchartlist: [ChartColumn, green, false], lg_insertshapelist: [Shapes, orange, true], lg_insertpicturedlg: [Image, sky, true],
  lg_insertfieldctrl: [TextCursorInput, red, false], lg_containsselection: [SquareDashedMousePointer, blue, false], lg_lockshapeobject: [Lock, yellow, true], lg_columnlist: [Columns2, purple, true],
  sm_new: [File, plain, true], sm_opendlg: [FolderOpen, yellow, true], sm_save: [Save, blue, true], sm_printdlg: [Printer, plain, true], sm_undo: [Undo2, plain, false], sm_redo: [Redo2, plain, false],
  sm_bold: [Bold, plain, false], sm_italic: [Italic, plain, false], sm_underline: [Underline, plain, false], sm_strikeout: [Strikethrough, plain, false],
  sm_textfillcolor: [TextColor, plain, false], sm_textmarkercolor: [Highlighter, yellow, true],
  sm_paraboth: [AlignJustify, plain, false], sm_paraleft: [AlignLeft, plain, false], sm_paracenter: [AlignCenter, plain, false], sm_pararight: [AlignRight, plain, false], sm_paradistribution: [AlignHorizontalSpaceBetween, plain, false],
  sm_workspaces: [PanelRight, blue, true], sm_help: [CircleHelp, plain, true],
  sm_viewoptionpaper: [File, blue, true], sm_zoomwidth: [MoveHorizontal, plain, false], sm_zoomfit: [Scan, plain, false], sm_statusbarzoomdlg: [Search, plain, false],
  // 이름과 뜻이 반대다. viewexpand는 배율 막대 왼쪽의 축소, viewreduce는 오른쪽의 확대 단추에 쓴다.
  sm_viewexpand: [Minus, plain, false], sm_viewreduce: [Plus, plain, false],
} satisfies Record<string, [LucideIcon, string, boolean]>;

export function NativeIcon({ name, size = name.startsWith('lg_') ? 32 : 16 }: { name: keyof typeof icons; size?: number }) {
  const [Drawing, color, filled] = icons[name];
  const large = name.startsWith('lg_');
  return <Drawing className="native-tool-icon" aria-hidden="true" size={size} color={color} strokeWidth={large ? 1.6 : 1.9} {...(large && { viewBox: '-2.5 -2.5 29 29' })} {...(filled && { fill: color, fillOpacity: 0.24 })}/>;
}
