import { useState } from 'preact/hooks';
import type { FindRequest } from '../../lib/emu/common-dialogs';
import { dialogStrings } from '../../lib/dialog-strings';
import { t } from '../../lib/regional-settings';
import { GroupBox } from '../win2k/GroupBox';
import { disabledTextStyle } from '../win2k/styles';
import { At, DialogFrame, DIALOG_FONT, FIELD, PushButton, type ParentRef } from './DialogFrame';

/** Find and Replace for 16-bit programs */
export function FindDialog({ request, focused, parentRef }: { request: FindRequest; focused?: boolean; parentRef?: ParentRef }) {
  const s = t(), words = dialogStrings(), { replace, disabled, hidden } = request;
  const [options, setOptions] = useState(request.initial);
  const change = (part: Partial<typeof options>) => setOptions(before => ({ ...before, ...part }));
  const buttons = 290, row = replace ? 28 : 0, usable = !!options.find;
  const box = (type: 'checkbox' | 'radio', x: number, y: number, label: string, checked: boolean, isDisabled: boolean, onChange: (on: boolean) => void) => (
    <At x={x} y={y}>
      <label style={{ display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap', ...(isDisabled ? disabledTextStyle : {}) }}>
        <input type={type} checked={checked} disabled={isDisabled} style={{ margin: 0 }} onChange={e => onChange((e.target as HTMLInputElement).checked)} />{label}
      </label>
    </At>
  );
  const next = () => { if (usable) request.onAction('next', options); };
  return (
    <DialogFrame title={replace ? s.replaceTitle : s.findTitle} width={384} height={replace ? 150 : 100} focused={focused} parentRef={parentRef} onClose={request.onClose} onEnter={next}>
      <At x={8} y={15}>{s.findWhat}</At>
      <At x={96} y={10} w={184}><input data-first style={{ ...FIELD, width: '100%' }} value={options.find} onInput={e => change({ find: (e.target as HTMLInputElement).value })} /></At>
      {replace && <At x={8} y={43}>{s.replaceWith}</At>}
      {replace && <At x={96} y={38} w={184}><input style={{ ...FIELD, width: '100%' }} value={options.replaceWith} onInput={e => change({ replaceWith: (e.target as HTMLInputElement).value })} /></At>}
      {!hidden.wholeWord && box('checkbox', 8, 48 + row, words.wholeWord, options.wholeWord, disabled.wholeWord, wholeWord => change({ wholeWord }))}
      {!hidden.matchCase && box('checkbox', 8, 72 + row, words.matchCase, options.matchCase, disabled.matchCase, matchCase => change({ matchCase }))}
      {!replace && !hidden.direction && (
        <At x={170} y={42} w={110} h={48}>
          <GroupBox label={words.direction} fontCSS={DIALOG_FONT}>
            {box('radio', 8, 22, words.up, !options.down, disabled.direction, () => change({ down: false }))}
            {box('radio', 56, 22, words.down, options.down, disabled.direction, () => change({ down: true }))}
          </GroupBox>
        </At>
      )}
      <PushButton x={buttons} y={9} w={86} label={s.findNext} isDefault disabled={!usable} onClick={next} />
      {replace && <PushButton x={buttons} y={36} w={86} label={s.replaceBtn} disabled={!usable} onClick={() => request.onAction('replace', options)} />}
      {replace && <PushButton x={buttons} y={63} w={86} label={s.replaceAll} disabled={!usable} onClick={() => request.onAction('all', options)} />}
      <PushButton x={buttons} y={replace ? 90 : 36} w={86} label={s.cancel} onClick={request.onClose} />
      {request.onHelp && <PushButton x={buttons} y={replace ? 117 : 63} w={86} label={words.help} onClick={request.onHelp} />}
    </DialogFrame>
  );
}
