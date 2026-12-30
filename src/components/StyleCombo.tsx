import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export function StyleCombo({ value, styles, supported, onChange }: {
  value: string; styles: { id: string; name: string }[]; supported: Set<string>; onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const dismiss = () => {
      if (root.current?.querySelector('[role=listbox]')?.contains(window.document.activeElement)) button.current?.focus();
      setOpen(false);
    };
    const toolbar = root.current?.closest('.format-toolbar');
    toolbar?.addEventListener('scroll', dismiss);
    window.addEventListener('resize', dismiss);
    window.document.addEventListener('pointerdown', outside);
    const selected = root.current?.querySelector<HTMLButtonElement>('[role=option][aria-selected=true]:not(:disabled)')
      ?? root.current?.querySelector<HTMLButtonElement>('[role=option]:not(:disabled)');
    selected?.focus();
    return () => {
      window.document.removeEventListener('pointerdown', outside);
      toolbar?.removeEventListener('scroll', dismiss);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);
  return <div ref={root} className="style-combo" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus(); }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!open) { setOpen(true); return; }
    const options = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled)'));
    if (!options.length) return;
    const index = options.indexOf(window.document.activeElement as HTMLButtonElement);
    options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus();
  }}>
    <button ref={button} type="button" role="combobox" aria-label="스타일" aria-expanded={open} aria-controls="source-style-options" aria-haspopup="listbox"
      className="style-select" onMouseDown={event => event.preventDefault()} onClick={() => setOpen(!open)}>
      <span>{styles.find(style => style.id === value)?.name ?? '스타일'}</span><span className="combo-chevron" aria-hidden="true"><ChevronDown size={16}/></span>
    </button>
    {open && <div className="number-options style-options" style={{ top: button.current?.getBoundingClientRect().bottom, left: button.current?.getBoundingClientRect().left }} id="source-style-options" role="listbox" aria-label="문단 스타일">
      {styles.map(style => <button key={style.id} type="button" role="option" aria-selected={style.id === value} disabled={!supported.has(style.id)}
        onMouseDown={event => event.preventDefault()} onClick={() => { setOpen(false); onChange(style.id); }}>{style.name}</button>)}
    </div>}
  </div>;
}
