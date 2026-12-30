import { createElement } from 'react';
import { Editor } from '@tiptap/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EditorDialogs } from '../src/components/EditorDialogs';
import { createEditorExtensions } from '../src/editor/extensions';
import { createDocument,openHwpx,saveHwpx } from '../src/core/hwpx';

let editor:Editor|undefined;
afterEach(() => { cleanup(); editor?.destroy(); editor=undefined; });
function setup() {
  editor = new Editor({ extensions:createEditorExtensions(),content:'<p>한국어 줄 간격</p><p>이웃</p>' });
  editor.commands.setTextSelection(2);
  let closed=false;
  render(createElement(EditorDialogs,{ kind:'paragraph',editor,onClose(){ closed=true; } }));
  return { get closed(){ return closed; } };
}
describe('paragraph line-spacing dialog',() => {
  it('uses the displayed 160 when only the kind is changed on a paragraph without an explicit value', () => {
    const app=setup(), before=editor!.getJSON();
    fireEvent.change(screen.getByLabelText('줄 간격 종류'),{target:{value:'FIXED'}});
    const field=screen.getByLabelText('줄 간격') as HTMLInputElement;
    expect(field.value).toBe('160');
    fireEvent.submit(field.closest('form')!);
    expect(app.closed).toBe(true);
    expect(editor!.getJSON().content![0].attrs).toMatchObject({lineSpacingType:'FIXED',lineSpacing:160});
    expect(openHwpx(saveHwpx(createDocument(),editor!.getJSON())).content.content![0].attrs).toMatchObject({lineSpacingType:'FIXED',lineSpacing:160});
    editor!.commands.undo(); expect(editor!.getJSON()).toEqual(before);
  });
  it.each([['PERCENT','0'],['PERCENT','500'],['FIXED','20.11'],['AT_LEAST','18.5'],['BETWEEN_LINES','2.75']])('accepts %s %s, persists it and makes one undoable edit',(type,value) => {
    const app=setup(), before=editor!.getJSON();
    fireEvent.change(screen.getByLabelText('줄 간격 종류'),{target:{value:type}});
    const field=screen.getByLabelText('줄 간격') as HTMLInputElement;
    fireEvent.change(field,{target:{value}});
    expect(field.checkValidity()).toBe(true);
    fireEvent.submit(field.closest('form')!);
    expect(app.closed).toBe(true);
    const after=editor!.getJSON();
    expect(openHwpx(saveHwpx(createDocument(),after)).content.content![0].attrs).toMatchObject({lineSpacingType:type,lineSpacing:Number(value)});
    expect(after.content![1]).toEqual(before.content![1]);
    expect(editor!.commands.undo()).toBe(true); expect(editor!.getJSON()).toEqual(before);
    expect(editor!.commands.undo()).toBe(false);
    expect(editor!.commands.redo()).toBe(true); expect(editor!.getJSON()).toEqual(after);
  });
  it.each([['PERCENT','-1'],['PERCENT','501'],['PERCENT','1.5'],['FIXED','-1'],['FIXED','4096.01'],['FIXED','1.001'],['FIXED','']])('refuses invalid %s %s even with HTML form validation bypassed',(type,value) => {
    const app=setup(), before=editor!.getJSON();
    fireEvent.change(screen.getByLabelText('줄 간격 종류'),{target:{value:type}});
    const field=screen.getByLabelText('줄 간격');
    fireEvent.change(field,{target:{value}});
    fireEvent.submit(field.closest('form')!);
    expect(app.closed).toBe(false); expect(screen.getByRole('alert').textContent).toMatch(/줄 간격/);
    expect(editor!.getJSON()).toEqual(before); expect(editor!.commands.undo()).toBe(false);
  });
});
