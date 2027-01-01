import { expect, it } from 'vitest';
import { elements, parseXml, unboundPrefix } from '../src/core/xml';

it('반복된 태그의 위치와 속성을 각각 보존하며 새 값과 닫는 방식을 구분합니다', () => {
  const item = '<p:sz w="1" text="> &amp;"/>';
  const xml = `<root xmlns:p="p">${item}${item}<p:sz w="2"/><p:sz w="2">가</p:sz></root>`;
  const root = parseXml(xml);
  const [first, second, third, fourth] = elements(root);
  expect(unboundPrefix(root)).toBeUndefined();
  expect(second.start).toBe(first.end);
  expect(xml.slice(second.start, second.end)).toBe(item);
  expect(second.closeStart).toBe(second.openEnd);
  first.attrs.w = '3';
  expect(second.attrs).toEqual({ w: '1', text: '> &' });
  expect(third.attrs).toEqual({ w: '2' });
  expect(xml.slice(fourth.openEnd, fourth.closeStart)).toBe('가');
});

it('앞에서 읽은 태그와 비슷해도 잘못된 속성이나 접두사를 그대로 검출합니다', () => {
  expect(() => parseXml('<r><a x="1"/><a x="1" !/></r>')).toThrow();
  expect(() => parseXml('<r><a x="1"/><a x="&bad;"/></r>')).toThrow();
  expect(unboundPrefix(parseXml('<r><n xmlns:p="p"><a p:x="1"/></n><a p:x="1"/></r>'))).toBe('p');
});
