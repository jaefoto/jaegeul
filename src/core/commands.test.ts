import { describe, expect, it } from 'vitest';
import { commandForKey, commandDefinitions } from './commands';

const key = (value: string, modifiers: Record<string, boolean> = {}) => ({ key: value, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, ...modifiers });

describe('one command for menu, toolbar and official shortcuts', () => {
  it('opens using the documented Alt+O and macOS Cmd+O alias', () => {
    expect(commandForKey(key('o', { altKey: true }))).toBe('file.open');
    expect(commandForKey(key('o', { metaKey: true }))).toBe('file.open');
    expect(commandForKey(key('o', { ctrlKey: true }))).toBeNull();
  });
  it.each([
    ['n', { altKey: true }, 'file.new'], ['s', { altKey: true }, 'file.save'],
    ['s', { ctrlKey: true }, 'file.save'], ['v', { altKey: true }, 'file.saveAs'],
    ['z', { ctrlKey: true }, 'edit.undo'], ['z', { ctrlKey: true, shiftKey: true }, 'edit.redo'],
    ['b', { ctrlKey: true }, 'format.bold'], ['i', { ctrlKey: true }, 'format.italic'],
    ['u', { ctrlKey: true }, 'format.underline'], ['l', { ctrlKey: true, shiftKey: true }, 'format.alignLeft'],
    ['c', { ctrlKey: true, shiftKey: true }, 'format.alignCenter'],
    ['r', { ctrlKey: true, shiftKey: true }, 'format.alignRight'],
    ['m', { ctrlKey: true, shiftKey: true }, 'format.alignJustify'],
    ['f', { ctrlKey: true }, 'edit.find'], ['p', { metaKey: true }, 'file.print'],
    ['=', { ctrlKey: true }, 'view.zoomIn'], ['-', { ctrlKey: true }, 'view.zoomOut'],
  ])('maps %s %j to %s', (value, modifiers, id) => expect(commandForKey(key(value as string, modifiers as Record<string, boolean>))).toBe(id));
  it('does not consume Korean composition or ordinary typing', () => {
    expect(commandForKey(key('s', { ctrlKey: true, isComposing: true }))).toBeNull();
    expect(commandForKey(key('한'))).toBeNull();
  });
  it('preserves original Ctrl+Y meaning and supports documented alternate keys', () => {
    expect(commandForKey(key('y', { ctrlKey: true }))).toBeNull();
    expect(commandForKey(key('F2'))).toBe('edit.find');
    expect(commandForKey(key('F1'))).toBe('help.shortcuts');
    expect(commandForKey(key('p', { altKey: true }))).toBe('file.print');
    expect(commandForKey(key('b', { altKey: true, shiftKey: true }))).toBe('format.bold');
    expect(commandForKey(key(']', { ctrlKey: true }))).toBe('format.fontSizeIncrease');
    expect(commandForKey({ ...key('ø', { altKey: true }), code: 'KeyO' })).toBe('file.open');
    expect(commandForKey(key('g', { metaKey: true }))).toBe('edit.findNext');
    expect(commandForKey({ ...key('+', { shiftKey: true }), code: 'NumpadAdd' })).toBe('view.zoomIn');
    expect(commandForKey(key('t', { altKey: true }))).toBe('format.paragraphFocus');
  });
  it('uses the installed Mac app character, paragraph and search keys without Ctrl alias conflicts', () => {
    expect(commandForKey(key('l', { metaKey: true }))).toBe('format.font');
    expect(commandForKey(key('t', { metaKey: true }))).toBe('format.paragraph');
    expect(commandForKey(key('l', { ctrlKey: true }))).toBe('edit.findNext');
    expect(commandForKey(key('g', { metaKey: true, shiftKey: true }))).toBe('edit.findPrevious');
  });
  it('has a labeled command for every documented editor action', () => {
    for (const id of ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.print', 'file.exportPdf', 'edit.undo', 'edit.redo', 'edit.find', 'format.bold', 'format.italic', 'format.underline', 'format.fontSize', 'format.fontFamily', 'format.alignLeft', 'format.alignCenter', 'format.alignRight', 'format.alignJustify', 'insert.table', 'view.zoomIn', 'view.zoomOut', 'view.zoomReset', 'help.about']) {
      expect(commandDefinitions.find(command => command.id === id)?.label).toBeTruthy();
    }
  });
  it('opens actual formatting, replace and page dialogs with their observed Mac keys', () => {
    expect(commandForKey(key('h', { metaKey: true, shiftKey: true }))).toBe('edit.replace');
    expect(commandForKey(key('F7'))).toBe('page.setup');
    for (const id of ['edit.replace', 'format.font', 'format.paragraph', 'page.setup', 'format.strike', 'format.color', 'format.backgroundColor', 'format.lineSpacing']) expect(commandDefinitions.some(command => command.id === id)).toBe(true);
  });

  it('uses official Mac size shortcuts without turning Cmd Shift R into paragraph alignment', () => {
    expect(commandForKey(key('e', { metaKey: true, shiftKey: true }))).toBe('format.fontSizeIncrease');
    expect(commandForKey(key('R', { metaKey: true, shiftKey: true }))).toBe('format.fontSizeDecrease');
    expect(commandForKey(key('r', { ctrlKey: true, shiftKey: true }))).toBe('format.alignRight');
    expect(commandForKey(key('e', { metaKey: true, shiftKey: true, isComposing: true }))).toBeNull();
    expect(commandForKey(key('r', { metaKey: true, shiftKey: true, isComposing: true }))).toBeNull();
  });
});
