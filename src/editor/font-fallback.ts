/** Display aliases only: source font names and saved character shapes stay intact. */
export function displayFont(source: unknown): { family: string; bold: boolean } {
  const name = String(source ?? '함초롬바탕').replace(/["\\;{}\r\n]/g, '').trim();
  const bold = /견고딕|헤드라인|headline|HY강B/i.test(name);
  if (/명조|바탕|batang|myungjo/i.test(name)) return { family: '"HCRBatang","함초롬바탕","AppleMyungjo",serif', bold };
  if (bold || /고딕|돋움|gothic|dotum/i.test(name)) return { family: '"HCRDotum","함초롬돋움","Apple SD Gothic Neo",sans-serif', bold };
  return { family: name, bold };
}
