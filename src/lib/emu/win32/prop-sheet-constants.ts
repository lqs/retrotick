// Property sheets and wizards (prsht.h)

export const PSH_PROPTITLE = 0x1, PSH_PROPSHEETPAGE = 0x8, PSH_WIZARDHASFINISH = 0x10, PSH_WIZARD = 0x20;
export const PSH_USEPSTARTPAGE = 0x40, PSH_NOAPPLYNOW = 0x80, PSH_USECALLBACK = 0x100, PSH_HASHELP = 0x200;
export const PSH_MODELESS = 0x400, PSH_WIZARD97_OLD = 0x2000, PSH_WIZARD_LITE = 0x400000, PSH_WIZARD97 = 0x1000000;

export const PSP_DLGINDIRECT = 0x1, PSP_USETITLE = 0x8, PSP_HASHELP = 0x20, PSP_USECALLBACK = 0x80;
export const PSPCB_RELEASE = 1, PSPCB_CREATE = 2;
export const PSCB_INITIALIZED = 1, PSCB_PRECREATE = 2;

/** Offsets in PROPSHEETHEADER */
export const PSH = { flags: 4, parent: 8, instance: 12, caption: 20, pageCount: 24, startPage: 28, pages: 32, callback: 36 } as const;
/** Offsets in PROPSHEETPAGE */
export const PSP = { flags: 4, instance: 8, template: 12, title: 20, dlgProc: 24, callback: 32 } as const;

export const PSN_SETACTIVE = -200, PSN_KILLACTIVE = -201, PSN_APPLY = -202, PSN_RESET = -203, PSN_HELP = -205;
export const PSN_WIZBACK = -206, PSN_WIZNEXT = -207, PSN_WIZFINISH = -208, PSN_QUERYCANCEL = -209;
export const PSNRET_NOERROR = 0;
export const SIZEOF_PSHNOTIFY = 16;

const WM_USER = 0x400;
export const PSM_SETCURSEL = WM_USER + 101, PSM_ADDPAGE = WM_USER + 103, PSM_CHANGED = WM_USER + 104;
export const PSM_RESTARTWINDOWS = WM_USER + 105, PSM_REBOOTSYSTEM = WM_USER + 106, PSM_CANCELTOCLOSE = WM_USER + 107;
export const PSM_UNCHANGED = WM_USER + 109, PSM_APPLY = WM_USER + 110, PSM_SETTITLEA = WM_USER + 111;
export const PSM_SETWIZBUTTONS = WM_USER + 112, PSM_PRESSBUTTON = WM_USER + 113, PSM_SETCURSELID = WM_USER + 114;
export const PSM_SETFINISHTEXTA = WM_USER + 115, PSM_GETTABCONTROL = WM_USER + 116, PSM_GETCURRENTPAGEHWND = WM_USER + 118;
export const PSM_SETTITLEW = WM_USER + 120, PSM_SETFINISHTEXTW = WM_USER + 121;

export const PSWIZB_BACK = 1, PSWIZB_NEXT = 2, PSWIZB_FINISH = 4, PSWIZB_DISABLEDFINISH = 8;
export const ID_PSRESTARTWINDOWS = 2, ID_PSREBOOTSYSTEM = 3;

/** Controls of the sheet */
export const IDC_APPLY = 0x3021, IDC_TABS = 0x3020, IDC_BACK = 0x3023, IDC_NEXT = 0x3024, IDC_FINISH = 0x3025, IDC_LINE = 0x3026;
export const IDHELP = 9;
/** Buttons that PSM_PRESSBUTTON names by number */
export const PSBTN_IDS = [IDC_BACK, IDC_NEXT, IDC_FINISH, 1, IDC_APPLY, 2, IDHELP];

export const TCN_SELCHANGE = -551;

/** Only since version 5.80 of the controls */
export const PSPCB_ADDREF = 0;
/** Size of PROPSHEETPAGE without the fields that came later */
export const SIZEOF_PROPSHEETPAGE_V1 = 40;
