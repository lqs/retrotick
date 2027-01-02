// What programs ask the page for when they open a common dialog

export interface FontChoice {
  face: string;
  bold: boolean;
  italic: boolean;
  /** In points */
  size: number;
  strikeout: boolean;
  underline: boolean;
  /** 0xBBGGRR */
  color: number;
  charset: number;
}

export interface FontFamily { face: string; fixed: boolean; charset: number }

export interface FileChoice {
  path: string;
  data?: ArrayBuffer;
  /** More files that were chosen with it */
  others?: { path: string; data?: ArrayBuffer }[];
  /** Number of the filter, from 0 */
  filterIndex?: number;
  readOnly?: boolean;
}

export interface FileDialogOptions {
  title?: string;
  filter?: string;
  filterIndex?: number;
  initialDir?: string;
  defaultName?: string;
  /** Added to names without one */
  extension?: string;
  multiple?: boolean;
  mustExist?: boolean;
  /** Ask whether to make a file that does not exist */
  createPrompt?: boolean;
  /** Ask before a file is replaced */
  overwritePrompt?: boolean;
  /** State of the box to open as read-only; left out when there is none */
  readOnly?: boolean;
}

export interface FindOptions { find: string; replaceWith: string; down: boolean; matchCase: boolean; wholeWord: boolean }
export type FindAction = 'next' | 'replace' | 'all';

export type CommonDialogRequest =
  | { type: 'about'; caption: string; extraInfo: string; otherText: string; onDismiss: () => void }
  | ({ type: 'file-open'; onResult: (result: FileChoice | null) => void } & FileDialogOptions)
  | ({ type: 'file-save'; onResult: (result: FileChoice | null) => void } & FileDialogOptions)
  | {
    type: 'color'; initial: number;
    /** The 16 colors of the program */
    custom: number[];
    /** Whether the part for other colors is open, and whether it can be opened */
    full: boolean; canOpen: boolean;
    onHelp?: () => void;
    onCustom: (custom: number[]) => void;
    onResult: (color: number | null) => void;
  }
  | {
    type: 'font'; families: FontFamily[]; initial: FontChoice;
    effects: boolean; limits: [least: number, most: number] | null;
    /** Parts that are empty at first */
    noFace: boolean; noStyle: boolean; noSize: boolean;
    scripts: { charset: number; name: string }[]; canChooseScript: boolean;
    onHelp?: () => void;
    onResult: (font: FontChoice | null) => void;
  };

/** A dialog to search, which stays open while the program goes on */
export interface FindRequest {
  hwnd: number;
  replace: boolean;
  initial: FindOptions;
  disabled: { direction: boolean; matchCase: boolean; wholeWord: boolean };
  hidden: { direction: boolean; matchCase: boolean; wholeWord: boolean };
  onHelp?: () => void;
  onAction: (action: FindAction, options: FindOptions) => void;
  onClose: () => void;
}
