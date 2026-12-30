import type { PageSettings } from '../editor/format';

const pxPerMm = 96 / 25.4;
const marks = (length: number, origin: number) => Array.from({ length: Math.ceil(length) + 1 }, (_, i) => i + Math.ceil(-origin))
  .filter(mm => mm + origin >= 0 && mm + origin <= length);

export function HorizontalRuler({ page, zoom, paragraph }: {
  page: PageSettings; zoom: number; paragraph: { marginLeft?: number; marginRight?: number; textIndent?: number };
}) {
  const unit = pxPerMm * zoom / 100;
  const origin = page.marginLeft + page.gutter;
  const width = page.width * unit;
  const left = origin * unit + (paragraph.marginLeft ?? 0) * 96 / 72 * zoom / 100;
  const first = left + Math.max(0, paragraph.textIndent ?? 0) * 96 / 72 * zoom / 100;
  const following = left + Math.max(0, -(paragraph.textIndent ?? 0)) * 96 / 72 * zoom / 100;
  const right = width - page.marginRight * unit - (paragraph.marginRight ?? 0) * 96 / 72 * zoom / 100;
  const ticks = marks(page.width, origin);
  return <div className="ruler document-ruler" aria-hidden="true" style={{ width }}>
    <div className="ruler-track"/>
    <span className="ruler-margin" style={{ width: origin * unit }}/>
    <span className="ruler-margin right-margin" style={{ width: page.marginRight * unit }}/>
    <svg className="ruler-ticks" width={width} height="15">
      {ticks.map(mm => <line key={mm} data-ruler-mm={mm} x1={(origin + mm) * unit} x2={(origin + mm) * unit}
        y1={mm % 10 === 0 ? 10 : mm % 5 === 0 ? 11 : 12} y2="14"/>)}
    </svg>
    {ticks.filter(mm => mm && mm % 10 === 0).map(mm => <span key={mm} className="ruler-label" data-ruler-cm={mm / 10}
      style={{ left: (origin + mm) * unit }}>{Math.abs(mm / 10)}</span>)}
    <svg className="ruler-marker first-indent" width="10" height="12" style={{ left: first - 5 }}><path d="M1 1H9V6L5 10L1 6Z"/></svg>
    <svg className="ruler-marker following-indent" width="10" height="16" style={{ left: following - 5 }}><path d="M1 6L5 2L9 6V9H1Z M1 10H9V15H1Z"/></svg>
    <svg className="ruler-marker right-indent" width="10" height="12" style={{ left: right - 5 }}><path d="M1 7L5 3L9 7V11H1Z"/></svg>
  </div>;
}

export function VerticalRuler({ pages, zoom, scrollTop, gap }: { pages: PageSettings[]; zoom: number; scrollTop: number; gap: number }) {
  const unit = pxPerMm * zoom / 100;
  let offset = 0;
  const rulers = pages.map((page, index) => {
    const height = page.height * unit;
    const top = offset;
    offset += height + gap * zoom / 100;
    const origin = page.marginTop + page.header;
    const ticks = marks(page.height, origin);
    return <svg key={index} className="vertical-ruler-page" width="15" height={height} style={{ top }}>
      <rect width="15" height={height} fill="#505050"/>
      <rect y={origin * unit} width="15" height={Math.max(0, page.height - origin - page.marginBottom - page.footer) * unit} fill="#000"/>
      {ticks.map(mm => <line key={mm} data-ruler-mm={mm} x1={mm % 10 === 0 ? 10 : mm % 5 === 0 ? 11 : 12} x2="14"
        y1={(origin + mm) * unit} y2={(origin + mm) * unit}/>)}
      {ticks.filter(mm => mm && mm % 10 === 0).map(mm => {
        const y = (origin + mm) * unit;
        return <text key={mm} x="5" y={y} transform={`rotate(-90 5 ${y})`} textAnchor="middle" dominantBaseline="central">{Math.abs(mm / 10)}</text>;
      })}
    </svg>;
  });
  return <div className="vertical-ruler document-vertical-ruler" aria-hidden="true"><div className="vertical-ruler-scale"
    style={{ height: offset, transform: `translateY(${-scrollTop}px)` }}>{rulers}</div></div>;
}
