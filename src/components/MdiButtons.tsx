import { SC_CLOSE, SC_MINIMIZE, SC_RESTORE } from '../lib/emu/win32/types';
import { capBtnSvg, svgClose, svgMin, svgRestore } from './win2k/Window';

/** Buttons in the menu bar for the maximized window of an MDI program */
export function MdiButtons({ onCommand }: { onCommand: (command: number) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', marginLeft: 'auto', paddingRight: '2px' }}>
      {capBtnSvg(svgMin, 'top 8px left 3px', () => onCommand(SC_MINIMIZE))}
      {capBtnSvg(svgRestore, 'top 2px left 3px', () => onCommand(SC_RESTORE))}
      <span style={{ width: '2px' }} />
      {capBtnSvg(svgClose, 'top 3px left 4px', () => onCommand(SC_CLOSE))}
    </div>
  );
}
