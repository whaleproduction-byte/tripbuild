import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import './glass-select.css';

type Option = { value: string; label: string };

type Props = {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  compact?: boolean;
};

export default function GlassSelect({ label, value, options, onChange, compact = false }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef({ text: '', time: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const selected = Math.max(0, options.findIndex(option => option.value === value));

  function placePopup() {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    const gap = 6;
    const padding = 12;
    const width = Math.min(Math.max(rect.width, 180), window.innerWidth - padding * 2);
    const desiredHeight = Math.min(options.length * 44 + 12, 300);
    const above = rect.top - padding - gap;
    const below = window.innerHeight - rect.bottom - padding - gap;
    const flip = below < desiredHeight && above > below;
    const maxHeight = Math.max(44, Math.min(300, flip ? above : below));
    setPlacement({
      left: Math.max(padding, Math.min(rect.left, window.innerWidth - width - padding)), width, maxHeight,
      ...(flip ? { bottom: window.innerHeight - rect.top + gap } : { top: rect.bottom + gap }),
    });
  }

  function show(index = selected) {
    if (!options.length) return;
    setActive(index);
    placePopup();
    setOpen(true);
  }

  function choose(index: number) {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
    button.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !button.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false);
    }
    function reposition(event: Event) {
      if (!(event.target instanceof Node) || !popup.current?.contains(event.target)) placePopup();
    }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (open) popup.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); return; }
    if (event.key === 'Tab') { if (open) choose(active); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      if (!open) show();
      else setActive(index => Math.max(0, Math.min(options.length - 1, index + direction)));
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : options.length - 1;
      if (open) setActive(index); else show(index);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (open) choose(active); else show();
      return;
    }
    if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const now = Date.now();
      const text = (now - search.current.time < 700 ? search.current.text : '') + event.key.toLocaleLowerCase();
      search.current = { text, time: now };
      const match = options.findIndex(option => option.label.toLocaleLowerCase().startsWith(text));
      if (match >= 0) {
        event.preventDefault();
        if (open) setActive(match); else show(match);
      }
    }
  }

  return <span className={`glass-select${compact ? ' glass-select-compact' : ''}`}>
    <button ref={button} className="glass-select-trigger" type="button" role="combobox" aria-label={label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? `${id}-list` : undefined}
      aria-activedescendant={open ? `${id}-${active}` : undefined} onKeyDown={handleKey}
      onBlur={() => setOpen(false)} onClick={() => open ? setOpen(false) : show()}>
      <span className="glass-select-value">{options[selected]?.label ?? value}</span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    {open && createPortal(<div ref={popup} id={`${id}-list`} className="glass-select-popup" role="listbox" aria-label={label} style={placement}>
      {options.map((option, index) => <div key={option.value} id={`${id}-${index}`} role="option" aria-selected={value === option.value}
        className={`glass-select-option${active === index ? ' is-active' : ''}`}
        onPointerMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
        <span>{option.label}</span>{value === option.value && <span className="glass-select-check" aria-hidden="true">✓</span>}
      </div>)}
    </div>, document.body)}
  </span>;
}
