import { useState, useEffect, useRef } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import type { ComponentChildren } from 'preact';

/**
 * Interactive ComboBox (CBS_DROPDOWNLIST style).
 * Renders a sunken text area + raised dropdown button + custom dropdown list.
 *
 * Two usage modes:
 * - Interactive: pass items/selectedIndex/onSelect for full dropdown behavior
 * - Display-only: pass just text/fontCSS for static rendering (DialogDisplay, etc.)
 *
 * For custom rendering (e.g. items with icons), pass renderItem/renderSelected.
 */

interface ComboBoxProps {
  // Interactive mode
  items?: string[];
  selectedIndex?: number;
  onSelect?: (index: number) => void;
  onOpen?: () => void;
  /** Makes the text part editable (CBS_DROPDOWN); text then holds its content */
  onTextChange?: (text: string) => void;
  onInputRef?: (input: HTMLInputElement | null) => void;
  /** Shows what is below the text part */
  clear?: boolean;
  font?: string;
  disabled?: boolean;
  /** Custom renderer for dropdown list items. Receives (index, text). */
  renderItem?: (index: number, text: string) => ComponentChildren;
  /** Custom renderer for the selected value display. Receives (index, text). */
  renderSelected?: (index: number, text: string) => ComponentChildren;
  // Display-only mode (backward compat with DialogDisplay/DelphiFormDisplay)
  text?: string;
  fontCSS?: string;
  fontColor?: string | null;
  bgColor?: string | null;
}

export function ComboBox({ items, selectedIndex = -1, onSelect, onOpen, onTextChange, onInputRef, clear, font, disabled, text, fontCSS, fontColor, bgColor, renderItem, renderSelected }: ComboBoxProps) {
  // Display-only mode: no items, just show text
  if (!items || (items.length === 0 && !onTextChange)) {
    const displayFont = font || fontCSS || '11px/1 "Tahoma", "MS Sans Serif", sans-serif';
    return (
      <div style={{ display: 'flex', width: '100%', height: '100%' }}>
        <div style={{
          flex: 1, background: bgColor ?? '#FFF', boxSizing: 'border-box',
          border: '1px solid', borderColor: '#808080 #FFF #FFF #808080',
          boxShadow: 'inset 1px 1px 0 #404040',
          padding: '1px 2px', font: displayFont,
          ...(fontColor ? { color: fontColor } : {}),
          overflow: 'hidden', whiteSpace: 'nowrap',
          display: 'flex', alignItems: 'center',
        }}>
          {text || ''}
        </div>
        <div style={{
          width: 16, background: '#D4D0C8', flexShrink: 0, boxSizing: 'border-box',
          border: '1px solid', borderColor: '#FFF #404040 #404040 #FFF',
          boxShadow: 'inset 1px 1px 0 #D4D0C8, inset -1px -1px 0 #808080',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: '8px', color: '#000',
        }}>
          {'\u25BC'}
        </div>
      </div>
    );
  }

  // Interactive mode
  const [open, setOpen] = useState(false);
  const [hoverIdx, setHoverIdx] = useState(-1);
  const [dropdownRect, setDropdownRect] = useState<{ left: number; top: number; width: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Close dropdown on click outside (both container and list)
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (containerRef.current?.contains(t)) return;
      if (listRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', handler, true);
    return () => document.removeEventListener('pointerdown', handler, true);
  }, [open]);

  // Track the container's viewport position while open so the portal stays anchored.
  // Real Windows dropdowns float over everything — use position:fixed to escape
  // any clipping/stacking context of the hosting window.
  useEffect(() => {
    if (!open) { setDropdownRect(null); return; }
    const update = () => {
      const el = containerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setDropdownRect({ left: r.left, top: r.bottom, width: r.width });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  // Scroll selected item into view when dropdown opens
  useEffect(() => {
    if (open && listRef.current && selectedIndex >= 0) {
      const child = listRef.current.children[selectedIndex] as HTMLElement | undefined;
      if (child) child.scrollIntoView({ block: 'nearest' });
    }
  }, [open, selectedIndex, dropdownRect]);

  const fontStyle = font || fontCSS || '11px/1 "Tahoma", "MS Sans Serif", sans-serif';
  const selectedText = selectedIndex >= 0 && selectedIndex < items.length
    ? items[selectedIndex] : '';

  const toggleOpen = () => {
    if (disabled) return;
    const wasOpen = open;
    setOpen(v => !v);
    setHoverIdx(-1);
    if (!wasOpen && onOpen) onOpen();
  };

  const selectItem = (idx: number) => {
    setOpen(false);
    if (idx !== selectedIndex && onSelect) {
      onSelect(idx);
    }
  };

  const arrowColor = disabled ? '#808080' : '#000';

  return (
    <div ref={containerRef} style={{
      position: 'relative', width: '100%', height: '100%',
    }}>
      {/* Outer sunken container — the whole combobox shares one border */}
      <div
        style={{
          display: 'flex', width: '100%', height: '100%',
          boxSizing: 'border-box',
          border: '1px solid',
          borderColor: '#808080 #FFF #FFF #808080',
          boxShadow: 'inset 1px 1px 0 #404040',
          background: clear ? undefined : bgColor ?? (disabled ? '#C0C0C0' : '#FFF'),
          cursor: 'default', userSelect: 'none',
        }}
        onClick={toggleOpen}
      >
        {/* Text area — no border, sits inside the sunken container */}
        <div style={{
          flex: 1, minWidth: 0,
          padding: '0 2px',
          font: fontStyle,
          ...(fontColor ? { color: fontColor } : {}),
          overflow: 'hidden', whiteSpace: 'nowrap',
          display: 'flex', alignItems: 'center',
        }}>
          {onTextChange ? (
            <input
              ref={onInputRef}
              value={text ?? ''}
              disabled={disabled}
              onClick={(e) => e.stopPropagation()}
              onInput={(e) => onTextChange((e.target as HTMLInputElement).value)}
              style={{
                width: '100%', minWidth: 0, padding: 0, border: 'none', outline: 'none',
                background: 'transparent', font: 'inherit', color: 'inherit',
              }}
            />
          ) : renderSelected && selectedIndex >= 0 ? renderSelected(selectedIndex, selectedText) : selectedText}
        </div>
        {/* Dropdown button — raised 3D, inside the sunken container */}
        <div style={{
          width: 18, flexShrink: 0, boxSizing: 'border-box',
          background: '#D4D0C8',
          border: '1px solid',
          borderColor: open
            ? '#808080 #FFF #FFF #808080'
            : '#FFF #808080 #808080 #FFF',
          boxShadow: open
            ? 'inset 1px 1px 0 #404040'
            : 'inset -1px -1px 0 #404040',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          margin: '1px',
        }}>
          {/* CSS triangle */}
          <div style={{
            width: 0, height: 0,
            borderLeft: '3px solid transparent',
            borderRight: '3px solid transparent',
            borderTop: `4px solid ${arrowColor}`,
            marginTop: open ? 1 : 0,
          }} />
        </div>
      </div>

      {open && items.length > 0 && dropdownRect && createPortal(
        <div
          ref={listRef}
          style={{
            position: 'fixed',
            left: dropdownRect.left, top: dropdownRect.top,
            width: dropdownRect.width,
            maxHeight: Math.max(40, window.innerHeight - dropdownRect.top - 4),
            overflowY: 'auto',
            border: '1px solid #000',
            background: bgColor ?? '#FFF',
            zIndex: 10000,
            boxSizing: 'border-box',
          }}
        >
          {items.map((itemText, i) => {
            const isSelected = i === selectedIndex;
            const isHover = i === hoverIdx;
            const highlight = isSelected || isHover;
            return (
              <div
                key={i}
                onPointerDown={(e: PointerEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  selectItem(i);
                }}
                onPointerEnter={() => setHoverIdx(i)}
                onPointerLeave={() => setHoverIdx(-1)}
                style={{
                  padding: '1px 3px', font: fontStyle,
                  background: highlight ? '#000080' : undefined,
                  color: highlight ? '#FFF' : fontColor ?? '#000',
                  cursor: 'default', userSelect: 'none',
                }}
              >
                {renderItem ? renderItem(i, itemText) : itemText}
              </div>
            );
          })}
        </div>,
        document.fullscreenElement ?? document.body
      )}
    </div>
  );
}
