const DLGC_WANTARROWS = 0x0001;
const DLGC_WANTALLKEYS = 0x0004;
const DLGC_HASSETSEL = 0x0008;
const DLGC_DEFPUSHBUTTON = 0x0010;
const DLGC_UNDEFPUSHBUTTON = 0x0020;
const DLGC_RADIOBUTTON = 0x0040;
const DLGC_WANTCHARS = 0x0080;
const DLGC_STATIC = 0x0100;
const DLGC_BUTTON = 0x2000;

const ES_MULTILINE = 0x0004;
const BS_TYPEMASK = 0x000F;
const BS_PUSHBUTTON = 0, BS_DEFPUSHBUTTON = 1, BS_RADIOBUTTON = 4, BS_GROUPBOX = 7, BS_AUTORADIOBUTTON = 9;

/** WM_GETDLGCODE of a built-in control: the keys it handles itself */
export function builtinDialogCode(className: string, style: number): number {
  switch (className) {
    case 'EDIT':
      return DLGC_WANTCHARS | DLGC_HASSETSEL | DLGC_WANTARROWS
        | (style & ES_MULTILINE ? DLGC_WANTALLKEYS : 0);
    case 'COMBOBOX':
    case 'LISTBOX':
    case 'SYSLISTVIEW32':
    case 'SYSTREEVIEW32':
      return DLGC_WANTCHARS | DLGC_WANTARROWS;
    case 'STATIC':
      return DLGC_STATIC;
    case 'BUTTON':
      switch (style & BS_TYPEMASK) {
        case BS_PUSHBUTTON: return DLGC_BUTTON | DLGC_UNDEFPUSHBUTTON;
        case BS_DEFPUSHBUTTON: return DLGC_BUTTON | DLGC_DEFPUSHBUTTON;
        case BS_RADIOBUTTON:
        case BS_AUTORADIOBUTTON: return DLGC_BUTTON | DLGC_RADIOBUTTON;
        case BS_GROUPBOX: return DLGC_STATIC;
        default: return DLGC_BUTTON;
      }
    default:
      return 0;
  }
}
