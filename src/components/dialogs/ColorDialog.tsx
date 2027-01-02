import { useEffect, useRef, useState } from 'preact/hooks';
import type { CommonDialogRequest } from '../../lib/emu/common-dialogs';
import { dialogStrings } from '../../lib/dialog-strings';
import { fromHls, HLS_MAX, toHls, type Hls } from '../../lib/hls';
import { t } from '../../lib/regional-settings';
import { At, DialogFrame, FIELD, PushButton, SUNKEN, type ParentRef } from './DialogFrame';

/** 0xBBGGRR */
const BASIC_COLORS = [
  0x8080FF, 0x80FFFF, 0x80FF80, 0x80FF00, 0xFFFF80, 0xFF8000, 0xC080FF, 0xFF80FF,
  0x0000FF, 0x00FFFF, 0x00FF80, 0x40FF00, 0xFFFF00, 0xC08000, 0xC08080, 0xFF00FF,
  0x404080, 0x4080FF, 0x00FF00, 0x808000, 0x804000, 0xFF8080, 0x400080, 0x8000FF,
  0x000080, 0x0080FF, 0x008000, 0x408000, 0xFF0000, 0xA00000, 0x800080, 0xFF0080,
  0x000040, 0x004080, 0x004000, 0x404000, 0x800000, 0x400000, 0x400040, 0x800040,
  0x000000, 0x008080, 0x408080, 0x808080, 0x808040, 0xC0C0C0, 0x400040, 0xFFFFFF,
];
const COLUMNS = 8, CELL_WIDTH = 26, CELL_HEIGHT = 23;
const FIELD_WIDTH = 177, FIELD_HEIGHT = 187, BAR_WIDTH = 12;
const LEFT_WIDTH = 226, FULL_WIDTH = 450, HEIGHT = 300, RIGHT = 232;

const css = (color: number): string => `rgb(${color & 0xFF},${(color >> 8) & 0xFF},${(color >> 16) & 0xFF})`;
const clamp = (value: number, most: number): number => Math.max(0, Math.min(most, value));

type Place = { kind: 'basic' | 'custom'; index: number };

function Swatches({ colors, chosen, onChoose }: { colors: number[]; chosen: number | null; onChoose: (index: number) => void }) {
  const onKeyDown = (e: KeyboardEvent) => {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (chosen ?? 0) + step;
    if (next >= 0 && next < colors.length) onChoose(next);
  };
  return (
    <div tabIndex={0} onKeyDown={onKeyDown} style={{ display: 'grid', gridTemplateColumns: `repeat(${COLUMNS}, ${CELL_WIDTH}px)`, gridAutoRows: `${CELL_HEIGHT}px`, outline: 'none' }}>
      {colors.map((color, i) => (
        <div key={i} data-swatch={i} onPointerDown={() => onChoose(i)} style={{ padding: '1px', border: `1px ${i === chosen ? 'dotted #000' : 'solid transparent'}` }}>
          <div style={{ ...SUNKEN, height: '100%', background: css(color), outline: i === chosen ? '1px solid #000' : undefined }} />
        </div>
      ))}
    </div>
  );
}

/** Follows the pointer from where it is pressed until it is let go */
function dragging(onMove: (x: number, y: number) => void) {
  const report = (e: PointerEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onMove(clamp((e.clientX - box.left) / (box.width - 1), 1), clamp((e.clientY - box.top) / (box.height - 1), 1));
  };
  return {
    onPointerDown: (e: PointerEvent) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); report(e); },
    onPointerMove: (e: PointerEvent) => { if (e.buttons & 1) report(e); },
  };
}

export function ColorDialog({ request, focused, flashTrigger, parentRef }: {
  request: Extract<CommonDialogRequest, { type: 'color' }>; focused?: boolean; flashTrigger?: number; parentRef?: ParentRef;
}) {
  const s = t(), words = dialogStrings();
  const [full, setFull] = useState(request.full);
  const [color, setColor] = useState(request.initial);
  const [hls, setHls] = useState(() => toHls(request.initial));
  const [custom, setCustom] = useState(request.custom);
  const [place, setPlace] = useState<Place | null>(() => {
    const basic = BASIC_COLORS.indexOf(request.initial), own = request.custom.indexOf(request.initial);
    return basic >= 0 ? { kind: 'basic', index: basic } : own >= 0 ? { kind: 'custom', index: own } : null;
  });
  const [nextCustom, setNextCustom] = useState(0);
  const field = useRef<HTMLCanvasElement>(null);

  const chooseColor = (value: number) => { setColor(value); setHls(toHls(value)); };
  const chooseHls = (part: Partial<Hls>) => { const next = { ...hls, ...part }; setHls(next); setColor(fromHls(next)); };
  const pick = (kind: Place['kind'], index: number) => {
    setPlace({ kind, index });
    if (kind === 'custom') setNextCustom(index);
    chooseColor(kind === 'basic' ? BASIC_COLORS[index] : custom[index]);
  };
  const add = () => {
    const next = custom.map((value, i) => (i === nextCustom ? color : value));
    setCustom(next);
    request.onCustom(next);
    setNextCustom((nextCustom + 1) % next.length);
  };

  useEffect(() => {
    const ctx = full ? field.current?.getContext('2d') : null;
    if (!ctx) return;
    const image = ctx.createImageData(FIELD_WIDTH, FIELD_HEIGHT), pixels = new Uint32Array(image.data.buffer);
    for (let y = 0; y < FIELD_HEIGHT; y++) {
      const sat = HLS_MAX - y * HLS_MAX / (FIELD_HEIGHT - 1);
      for (let x = 0; x < FIELD_WIDTH; x++) pixels[y * FIELD_WIDTH + x] = fromHls({ hue: x * (HLS_MAX - 1) / (FIELD_WIDTH - 1), lum: HLS_MAX / 2, sat }) | 0xFF000000;
    }
    ctx.putImageData(image, 0, 0);
  }, [full]);

  const number = (x: number, y: number, label: string, value: number, most: number, change: (value: number) => void) => (
    <>
      <At x={x} y={y + 5} w={42}><div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{label}</div></At>
      <At x={x + 46} y={y}>
        <input style={{ ...FIELD, width: '30px' }} value={value} onFocus={e => (e.target as HTMLInputElement).select()}
          onInput={e => change(clamp(Math.round(Number((e.target as HTMLInputElement).value.replace(/\D/g, ''))), most))} />
      </At>
    </>
  );
  const channel = (shift: number) => ({ value: (color >> shift) & 0xFF, change: (value: number) => chooseColor(color & ~(0xFF << shift) | (value << shift)) });
  const [red, green, blue] = [0, 8, 16].map(channel), lumAt = (1 - hls.lum / HLS_MAX) * (FIELD_HEIGHT - 1);
  const ok = () => request.onResult(color);

  return (
    <DialogFrame title={words.color} width={full ? FULL_WIDTH : LEFT_WIDTH} height={HEIGHT} focused={focused} flashTrigger={flashTrigger} parentRef={parentRef}
      onClose={() => request.onResult(null)} onEnter={ok}>
      <At x={7} y={7}>{words.basicColors}</At>
      <At x={7} y={21}><Swatches colors={BASIC_COLORS} chosen={place?.kind === 'basic' ? place.index : null} onChoose={i => pick('basic', i)} /></At>
      <At x={7} y={168}>{words.customColors}</At>
      <At x={7} y={182}><Swatches colors={custom} chosen={place?.kind === 'custom' ? place.index : null} onChoose={i => pick('custom', i)} /></At>
      <PushButton x={7} y={240} w={212} label={words.defineColors} disabled={full || !request.canOpen} onClick={() => setFull(true)} />
      <PushButton x={7} y={269} w={request.onHelp ? 68 : 75} label={s.ok} isDefault onClick={ok} />
      <PushButton x={request.onHelp ? 79 : 88} y={269} w={request.onHelp ? 68 : 75} label={s.cancel} onClick={() => request.onResult(null)} />
      {request.onHelp && <PushButton x={151} y={269} w={68} label={words.help} onClick={request.onHelp} />}
      {full && (
        <>
          <At x={RIGHT} y={7} w={FIELD_WIDTH + 2} h={FIELD_HEIGHT + 2}>
            <div style={{ ...SUNKEN, position: 'relative', width: '100%', height: '100%', cursor: 'crosshair', overflow: 'hidden', touchAction: 'none' }}
              {...dragging((x, y) => chooseHls({ hue: Math.round(x * (HLS_MAX - 1)), sat: Math.round((1 - y) * HLS_MAX) }))}>
              <canvas ref={field} width={FIELD_WIDTH} height={FIELD_HEIGHT} style={{ display: 'block' }} />
              <svg width="21" height="21" shape-rendering="crispEdges" style={{
                position: 'absolute', pointerEvents: 'none',
                left: `${hls.hue / (HLS_MAX - 1) * (FIELD_WIDTH - 1) - 10}px`, top: `${(1 - hls.sat / HLS_MAX) * (FIELD_HEIGHT - 1) - 10}px`,
              }}><path d="M9 0h3v6h-3zM9 15h3v6h-3zM0 9h6v3h-6zM15 9h6v3h-6z" /></svg>
            </div>
          </At>
          <At x={RIGHT + FIELD_WIDTH + 12} y={7} w={BAR_WIDTH + 14} h={FIELD_HEIGHT + 2}>
            <div style={{ position: 'relative', width: '100%', height: '100%', touchAction: 'none' }} {...dragging((_, y) => chooseHls({ lum: Math.round((1 - y) * HLS_MAX) }))}>
              <div style={{
                ...SUNKEN, width: `${BAR_WIDTH}px`, height: '100%',
                background: `linear-gradient(#FFF, ${css(fromHls({ ...hls, lum: HLS_MAX / 2 }))}, #000)`,
              }} />
              <svg width="7" height="13" shape-rendering="crispEdges" style={{ position: 'absolute', left: `${BAR_WIDTH + 2}px`, top: `${lumAt - 5}px`, pointerEvents: 'none' }}><path d="M0 6.5L7 0V13z" /></svg>
            </div>
          </At>
          <At x={RIGHT} y={201} w={50} h={42}><div style={{ ...SUNKEN, height: '100%', background: css(color) }} /></At>
          <At x={RIGHT} y={249} w={50}><div style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>{words.solid}</div></At>
          {number(RIGHT + 56, 199, words.hue, hls.hue, HLS_MAX - 1, hue => chooseHls({ hue }))}
          {number(RIGHT + 56, 221, words.saturation, hls.sat, HLS_MAX, sat => chooseHls({ sat }))}
          {number(RIGHT + 56, 243, words.luminosity, hls.lum, HLS_MAX, lum => chooseHls({ lum }))}
          {number(RIGHT + 135, 199, words.red, red.value, 255, red.change)}
          {number(RIGHT + 135, 221, words.green, green.value, 255, green.change)}
          {number(RIGHT + 135, 243, words.blue, blue.value, 255, blue.change)}
          <PushButton x={RIGHT} y={269} w={211} label={words.addColor} onClick={add} />
        </>
      )}
    </DialogFrame>
  );
}
