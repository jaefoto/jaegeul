import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export function NumberCombo({ label, value, unit, min, max, step, choices, onChange, validate, precision = unit === 'pt' ? 1 : 0 }: {
  label: string; value: number; unit: string; min: number; max: number; step: number; choices: number[]; onChange: (value: number) => void; validate?: (value: number) => boolean; precision?: number;
}) {
  const display = (number: number) => number.toFixed(precision);
  const [draft, setDraft] = useState(display(value));
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setDraft(display(value)); }, [value, unit, precision]);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => {
      if (input.current?.parentElement?.querySelector('[role=listbox]')?.contains(window.document.activeElement)) input.current?.focus();
      setOpen(false);
    };
    const toolbar = input.current?.closest('.format-toolbar');
    toolbar?.addEventListener('scroll', dismiss);
    window.addEventListener('resize', dismiss);
    return () => { toolbar?.removeEventListener('scroll', dismiss); window.removeEventListener('resize', dismiss); };
  }, [open]);
  const draftNumber = draft.trim() ? Number(draft) : NaN;
  const commit = (candidate: number, chosen = false) => {
    setOpen(false);
    if (Number.isFinite(candidate) && candidate >= min && candidate <= max && (!validate || validate(candidate))) {
      setDraft(display(candidate));
      // The shown value may describe only the first of several selected formats.
      if (chosen || candidate !== value || candidate !== draftNumber) onChange(candidate);
    } else setDraft(display(value));
  };
  return <div className="number-combo" data-control={label}>
    <input ref={input} aria-label={label} type="number" min={min} max={max} step={step} value={draft}
      onChange={event => setDraft(event.target.value)} onBlur={() => draft === display(value) ? setOpen(false) : commit(draftNumber)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); input.current?.blur(); }
        if (event.key === 'Escape') { setDraft(display(value)); setOpen(false); }
      }}/><span className="number-unit-label">{unit}</span>
    <button className="number-choices" aria-label={`${label} 목록`} aria-expanded={open} onMouseDown={event => event.preventDefault()} onClick={() => setOpen(!open)}><ChevronDown size={16}/></button>
    <span className="number-steps">{[1, -1].map(direction => <button key={direction} aria-label={`${label} ${direction === 1 ? '늘리기' : '줄이기'}`} onMouseDown={event => event.preventDefault()} onClick={() => {
      // The document's format poll can lag behind a preceding click.
      const number = draftNumber;
      const base = Number.isFinite(number) && number >= min && number <= max && (!validate || validate(number)) ? number : value;
      const next = Math.min(max, Math.max(min, +(base + step * direction).toFixed(8)));
      if (next !== base) commit(next);
    }}><svg aria-hidden="true" viewBox="0 0 12 7" width="12" height="7"><path d={direction === 1 ? 'M1 6L6 1L11 6' : 'M1 1L6 6L11 1'} fill="none" stroke="currentColor" strokeWidth="1.1"/></svg></button>)}</span>
    {open && <div className="number-options" style={{ top: input.current?.getBoundingClientRect().bottom, left: input.current?.getBoundingClientRect().left }} role="listbox" aria-label={`${label} 값`}>{choices.map(choice => <button key={choice} role="option" aria-selected={value === choice} onMouseDown={event => event.preventDefault()} onClick={() => commit(choice, true)}>{display(choice)} {unit}</button>)}</div>}
  </div>;
}
