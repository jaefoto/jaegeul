import { test, expect } from '@playwright/test';
import type { Editor } from '@tiptap/core';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

test.beforeEach(async ({page}) => { await page.goto('/'); });
test('LS-01 all paragraph spacing kinds survive UI, HTML, file reopen and one undo/redo', async ({page}) => {
  const editor = page.getByRole('textbox',{name:'문서 편집 영역'});
  await editor.fill('한국어 줄 간격\n이웃 문단');
  for (const [type,value,unit] of [['PERCENT','0','%'],['PERCENT','500','%'],['FIXED','20.11','pt'],['AT_LEAST','18.5','pt'],['BETWEEN_LINES','2.75','pt']]) {
    const before = await page.evaluate(() => {
      const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor};
      root.editor.commands.setTextSelection(2);
      return root.editor.getJSON();
    });
    await editor.press('Meta+t');
    const dialog = page.getByRole('dialog',{name:'문단 모양',exact:true});
    await dialog.getByLabel('줄 간격 종류',{exact:true}).selectOption(type);
    await dialog.getByLabel('줄 간격',{exact:true}).fill(value);
    await expect(dialog.locator('.number-unit').last()).toContainText(unit);
    if (type === 'FIXED') await page.screenshot({path:'artifacts/line-spacing05/paragraph-fixed-dialog.png'});
    await dialog.getByRole('button',{name:'설정',exact:true}).click();
    const result = await page.evaluate(async () => {
      const root = document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor};
      const coreUrl='/src/core/hwpx.ts', extUrl='/src/editor/extensions.ts';
      const {createDocument,saveHwpx,openHwpx}=await import(coreUrl);
      // Reparse serialized HTML with the same editor schema, without rebuilding the live editor.
      const {createEditorExtensions}=await import(extUrl);
      const CopyEditor=root.editor.constructor as typeof Editor;
      const copy=new CopyEditor({extensions:createEditorExtensions(),content:root.editor.getHTML()});
      const copied=copy.getJSON(); copy.destroy();
      const after=root.editor.getJSON(), reopened=openHwpx(saveHwpx(createDocument(),after)).content;
      const p=root.querySelector('p')!;
      return {after,reopened,copied,css:getComputedStyle(p).lineHeight, fontSize:getComputedStyle(p).fontSize, style:p.style.lineHeight};
    });
    const expected={lineSpacingType:type,lineSpacing:Number(value)};
    expect(result.after.content![0].attrs).toMatchObject(expected);
    expect(result.reopened.content![0].attrs).toMatchObject(expected);
    expect(result.copied.content![0].attrs).toMatchObject(expected);
    expect(result.after.content!.slice(1)).toEqual(before.content!.slice(1));
    if(type==='PERCENT') expect(Number.parseFloat(result.css)).toBeCloseTo(Number.parseFloat(result.fontSize)*Number(value)/100,2);
    if(type==='FIXED') expect(Number.parseFloat(result.css)).toBeCloseTo(26.81333,2);
    if(type==='AT_LEAST') expect(Number.parseFloat(result.css)).toBeCloseTo(Math.max(Number.parseFloat(result.fontSize),24.66667),2);
    if(type==='BETWEEN_LINES') expect(Number.parseFloat(result.css)).toBeCloseTo(Number.parseFloat(result.fontSize)+3.66667,2);
    await page.getByRole('button',{name:'되돌리기',exact:true}).click();
    expect(await page.evaluate(() => (document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor}).editor.getJSON())).toEqual(before);
    await page.getByRole('button',{name:'다시 실행',exact:true}).click();
    expect(await page.evaluate(() => (document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor}).editor.getJSON())).toEqual(result.after);
  }
});

test('LS-03 source table retains its original one-em rows and explicit fixed spacing can grow a cell', async ({page}) => {
  await page.locator('input[type=file]').setInputFiles('samples/03-table.hwpx');
  const editor=page.getByRole('textbox',{name:'문서 편집 영역'});
  await expect(editor.locator('table')).toBeVisible();
  const before=await page.evaluate(() => {
    const root=document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor};
    const p=root.querySelector('td p')!;
    root.editor.commands.setTextSelection(root.editor.view.posAtDOM(p,0));
    return {json:root.editor.getJSON(),lineHeight:Number.parseFloat(getComputedStyle(p).lineHeight),fontSize:Number.parseFloat(getComputedStyle(p).fontSize),rows:Array.from(root.querySelectorAll('tr')).map(row=>row.getBoundingClientRect().height)};
  });
  expect(before.lineHeight).toBeCloseTo(before.fontSize,2);
  await editor.press('Meta+t');
  const dialog=page.getByRole('dialog',{name:'문단 모양',exact:true});
  await dialog.getByLabel('줄 간격 종류',{exact:true}).selectOption('FIXED');
  await dialog.getByLabel('줄 간격',{exact:true}).fill('20.11');
  await dialog.getByRole('button',{name:'설정',exact:true}).click();
  await expect(editor.locator('td p').first()).toHaveAttribute('data-line-spacing-type','FIXED');
  await expect(editor.locator('td p').first()).toHaveCSS('line-height','26.8133px');
  await page.screenshot({path:'artifacts/line-spacing05/table-fixed.png'});
  await page.getByRole('button',{name:'되돌리기',exact:true}).click();
  await expect.poll(async () => page.evaluate(() => {
    const root=document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor};
    return root.editor.getJSON();
  })).toEqual(before.json);
  const after=await editor.locator('tr').evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().height));
  after.forEach((height,i)=>expect(height).toBeCloseTo(before.rows[i],2));
});

test('LS-02 Korean composition and dialog form guards retain text and JSON', async ({page}) => {
  const editor=page.getByRole('textbox',{name:'문서 편집 영역'});
  await editor.fill('한국어 입력 ');
  await editor.press('End');
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition',{text:'ㅎ',selectionStart:1,selectionEnd:1});
  await cdp.send('Input.imeSetComposition',{text:'한',selectionStart:1,selectionEnd:1});
  await cdp.send('Input.imeSetComposition',{text:'한글',selectionStart:2,selectionEnd:2});
  await cdp.send('Input.insertText',{text:'한글'});
  await expect(editor).toHaveText('한국어 입력 한글');
  const before=await page.evaluate(() => (document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor}).editor.getJSON());
  await editor.press('Meta+t');
  const dialog=page.getByRole('dialog',{name:'문단 모양',exact:true});
  await dialog.getByLabel('줄 간격',{exact:true}).fill('501');
  await dialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await expect(dialog.getByRole('alert')).toContainText('줄 간격');
  expect(await page.evaluate(() => (document.querySelector('[aria-label="문서 편집 영역"]') as HTMLElement & {editor:Editor}).editor.getJSON())).toEqual(before);
  await dialog.getByRole('button',{name:'취소',exact:true}).click();
  await expect(editor).toHaveText('한국어 입력 한글');
});

test('LS-04 changing only the kind saves the displayed default when source spacing is absent', async ({page}) => {
  const files=unzipSync(new Uint8Array(await readFile('samples/01-korean.hwpx')));
  files['Contents/header.xml']=strToU8(strFromU8(files['Contents/header.xml']).replace(/<hh:lineSpacing\b[^>]*\/>/g,''));
  await page.locator('input[type=file]').setInputFiles({name:'missing-spacing.hwpx',mimeType:'application/hwp+zip',buffer:Buffer.from(zipSync(files))});
  const editor=page.getByRole('textbox',{name:'문서 편집 영역'});
  await expect(editor).toContainText('안녕하세요');
  await editor.press('Meta+t');
  const dialog=page.getByRole('dialog',{name:'문단 모양',exact:true});
  await expect(dialog.getByLabel('줄 간격',{exact:true})).toHaveValue('160');
  await dialog.getByLabel('줄 간격 종류',{exact:true}).selectOption('FIXED');
  await dialog.getByRole('button',{name:'설정',exact:true}).click();
  await expect(editor.locator('p').first()).toHaveAttribute('data-line-spacing','160');
  await expect(editor.locator('p').first()).toHaveAttribute('data-line-spacing-type','FIXED');
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'저장',exact:true}).click();
  const downloaded=await pending;
  const saved='artifacts/line-spacing05/missing-kind-only.hwpx';
  await downloaded.saveAs(saved);
  await page.locator('input[type=file]').setInputFiles(saved);
  await expect(editor.locator('p').first()).toHaveAttribute('data-line-spacing','160');
  await expect(editor.locator('p').first()).toHaveAttribute('data-line-spacing-type','FIXED');
});
