import { useEffect, useRef, useState } from 'preact/hooks';
import type { CommonDialogRequest, FontChoice } from '../../lib/emu/common-dialogs';
import { dialogStrings } from '../../lib/dialog-strings';
import { makeFont, toCSSFont } from '../../lib/gdi';
import { t } from '../../lib/regional-settings';
import { ComboBox } from '../win2k/ComboBox';
import { GroupBox } from '../win2k/GroupBox';
import { MB_ICONINFORMATION, MessageBox } from '../win2k/MessageBox';
import { At, DialogFrame, DIALOG_FONT, FIELD, PushButton, SUNKEN, type ParentRef } from './DialogFrame';

const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
/** 0xBBGGRR, in the order of their names */
const COLORS = [
  0x000000, 0x000080, 0x008000, 0x008080, 0x800000, 0x800080, 0x808000, 0x808080, 0xC0C0C0, 0x0000FF, 0x00FF00, 0x00FFFF, 0xFF0000, 0xFF00FF, 0xFFFF00, 0xFFFFFF,
];
const SAMPLE = 'AaBbYyZz', ROW = 16, POINTS_PER_INCH = 72, DPI = 96, FW_NORMAL = 400, FW_BOLD = 700;
/** What the sample shows in the other character sets */
const SAMPLES: Record<number, string> = { 0x80: 'Aaあぁアァ亜宇', 0x86: '微软中文软件', 0x88: '中文字型範例', 0x81: '가나다AaBbYyZz', 0xCC: 'AaBbБбФф', 0xA1: 'AaBbΑαΒβ', 0xEE: 'AaBbÁáÔô', 0xA2: 'AaBbĞğŞş' };
const css = (color: number): string => `rgb(${color & 0xFF},${(color >> 8) & 0xFF},${(color >> 16) & 0xFF})`;

/** A field above the list of what can be entered into it */
function FieldWithList({ items, chosen, text, first, onText, onChoose, style }: {
  items: string[]; chosen: number; text: string; first?: boolean; onText: (text: string) => void; onChoose: (index: number) => void; style?: (index: number) => Record<string, string>;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { (list.current?.children[chosen] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' }); }, [chosen]);
  const onKeyDown = (e: KeyboardEvent) => {
    const step = ({ ArrowUp: -1, ArrowDown: 1 } as Record<string, number>)[e.key];
    if (!step || !items.length) return;
    e.preventDefault();
    onChoose(Math.max(0, Math.min(items.length - 1, chosen + step)));
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }} onKeyDown={onKeyDown}>
      <input data-first={first || undefined} style={{ ...FIELD, width: '100%', flexShrink: 0 }} value={text}
        onFocus={e => (e.target as HTMLInputElement).select()} onInput={e => onText((e.target as HTMLInputElement).value)} />
      <div ref={list} style={{ ...SUNKEN, flex: 1, background: '#FFF', overflowY: 'scroll', overflowX: 'hidden' }}>
        {items.map((item, i) => (
          <div key={item} onPointerDown={() => onChoose(i)} style={{
            height: `${ROW}px`, lineHeight: `${ROW}px`, padding: '0 3px', whiteSpace: 'nowrap',
            background: i === chosen ? '#0A246A' : undefined, color: i === chosen ? '#FFF' : undefined, ...style?.(i),
          }}>{item}</div>
        ))}
      </div>
    </div>
  );
}

export function FontDialog({ request, focused, flashTrigger, parentRef }: {
  request: Extract<CommonDialogRequest, { type: 'font' }>; focused?: boolean; flashTrigger?: number; parentRef?: ParentRef;
}) {
  const s = t(), words = dialogStrings(), { families, initial, limits } = request;
  const styles = [words.regular, words.italic, words.bold, words.boldItalic];
  const [font, setFont] = useState<FontChoice>(initial);
  const [face, setFace] = useState(request.noFace ? '' : initial.face);
  const [style, setStyle] = useState(request.noStyle ? '' : styles[(initial.bold ? 2 : 0) + (initial.italic ? 1 : 0)]);
  const [size, setSize] = useState(request.noSize ? '' : String(initial.size));
  const [problem, setProblem] = useState('');
  const change = (part: Partial<FontChoice>) => setFont(before => ({ ...before, ...part }));

  const sizes = SIZES.filter(value => !limits || (value >= limits[0] && value <= limits[1]));
  const family = families.findIndex(known => known.face.toLowerCase() === face.trim().toLowerCase()), styleAt = styles.findIndex(name => name.toLowerCase() === style.trim().toLowerCase());
  const chosenFamily = families[family] as (typeof families)[number] | undefined;
  const scripts = request.scripts.filter(({ charset }) => !chosenFamily || (chosenFamily.charset === 2) === (charset === 2));
  const script = Math.max(0, scripts.findIndex(({ charset }) => charset === font.charset));
  const colors = COLORS.includes(font.color) ? COLORS : [...COLORS, font.color];

  const pickStyle = (text: string, index: number) => { setStyle(text); if (index >= 0) change({ italic: !!(index & 1), bold: !!(index & 2) }); };
  const ok = () => {
    const points = Number(size);
    if (!chosenFamily && !request.noFace) { setProblem(words.noSuchFont); return; }
    const [least, most] = limits ?? [1, 999];
    if (!(size === '' && request.noSize) && !(points >= least && points <= most)) { setProblem(words.sizeLimits.replace('{0}', String(least)).replace('{1}', String(most))); return; }
    request.onResult({ ...font, face: chosenFamily?.face ?? initial.face, size: points || initial.size, charset: scripts[script]?.charset ?? 0 });
  };

  const sample = makeFont({ height: -Math.round((Number(size) || initial.size) * DPI / POINTS_PER_INCH), faceName: chosenFamily?.face ?? initial.face, weight: font.bold ? FW_BOLD : FW_NORMAL, italic: font.italic });
  const effect = (y: number, label: string, on: boolean, set: (on: boolean) => void) => (
    <At x={10} y={y}><label style={{ display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
      <input type="checkbox" checked={on} style={{ margin: 0 }} onChange={e => set((e.target as HTMLInputElement).checked)} />{label}
    </label></At>
  );

  return (
    <DialogFrame title={words.font} width={430} height={310} focused={focused && !problem} flashTrigger={flashTrigger} parentRef={parentRef} onClose={() => request.onResult(null)} onEnter={ok}>
      <At x={10} y={11}>{words.fontName}</At>
      <At x={10} y={25} w={148} h={126}>
        <FieldWithList first items={families.map(known => known.face)} chosen={family} text={face} onText={setFace} onChoose={i => setFace(families[i].face)}
          style={i => ({ fontFamily: `"${families[i].face}", Tahoma, sans-serif`, fontSize: '12px' })} />
      </At>
      <At x={166} y={11}>{words.fontStyle}</At>
      <At x={166} y={25} w={112} h={126}>
        <FieldWithList items={styles} chosen={styleAt} text={style} onText={text => pickStyle(text, styles.findIndex(name => name.toLowerCase() === text.trim().toLowerCase()))}
          onChoose={i => pickStyle(styles[i], i)} style={i => ({ fontWeight: i & 2 ? 'bold' : 'normal', fontStyle: i & 1 ? 'italic' : 'normal' })} />
      </At>
      <At x={286} y={11}>{words.size}</At>
      <At x={286} y={25} w={54} h={126}><FieldWithList items={sizes.map(String)} chosen={sizes.indexOf(Number(size))} text={size} onText={setSize} onChoose={i => setSize(String(sizes[i]))} /></At>
      <PushButton x={348} y={25} label={s.ok} isDefault onClick={ok} />
      <PushButton x={348} y={53} label={s.cancel} onClick={() => request.onResult(null)} />
      {request.onHelp && <PushButton x={348} y={81} label={words.help} onClick={request.onHelp} />}
      {request.effects && (
        <At x={10} y={160} w={148} h={140}>
          <GroupBox label={words.effects} fontCSS={DIALOG_FONT}>
            {effect(22, words.strikeout, font.strikeout, strikeout => change({ strikeout }))}
            {effect(44, words.underline, font.underline, underline => change({ underline }))}
            <At x={10} y={72}>{words.colorLabel}</At>
            <At x={10} y={88} w={128} h={22}>
              <ComboBox items={colors.map((_, i) => words.colorNames[i] ?? '')} selectedIndex={colors.indexOf(font.color)} onSelect={i => change({ color: colors[i] })} font={DIALOG_FONT}
                renderItem={(i, text) => <ColorItem color={colors[i]} text={text} />} renderSelected={(i, text) => <ColorItem color={colors[i]} text={text} />} />
            </At>
          </GroupBox>
        </At>
      )}
      <At x={166} y={160} w={174} h={78}>
        <GroupBox label={words.sample} fontCSS={DIALOG_FONT}>
          <At x={10} y={18} w={154} h={50}>
            <div style={{ ...SUNKEN, height: '100%', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', whiteSpace: 'nowrap' }}>
              <span style={{
                font: toCSSFont(sample), color: request.effects ? css(font.color) : undefined,
                textDecoration: request.effects ? [font.underline && 'underline', font.strikeout && 'line-through'].filter(Boolean).join(' ') : undefined,
              }}>{SAMPLES[scripts[script]?.charset ?? 0] ?? SAMPLE}</span>
            </div>
          </At>
        </GroupBox>
      </At>
      <At x={166} y={250}>{words.script}</At>
      <At x={166} y={266} w={174} h={22}>
        <ComboBox items={scripts.map(({ name }) => name)} selectedIndex={script} disabled={!request.canChooseScript} onSelect={i => change({ charset: scripts[i].charset })} font={DIALOG_FONT} />
      </At>
      {problem && <MessageBox caption={words.font} text={problem} type={MB_ICONINFORMATION} focused parentRef={parentRef} onDismiss={() => setProblem('')} />}
    </DialogFrame>
  );
}

const ColorItem = ({ color, text }: { color: number; text: string }) => (
  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><span style={{ width: '18px', height: '11px', border: '1px solid #000', background: css(color) }} />{text}</span>
);
