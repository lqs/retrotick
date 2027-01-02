/** What all devices of the Media Control Interface do. Errors are MCIERR_*, 0 for none; times are in the time format that is set */
export interface MciDevice {
  /** MCI_DEVTYPE_* */
  readonly type: number;
  readonly product: string;
  /** What MCI_GETDEVCAPS tells */
  readonly caps: Record<number, number>;
  /** `onEnd` is called when the end is reached */
  play(from: number | null, to: number | null, onEnd: () => void, flags: number): number;
  pause(): void;
  stop(): void;
  seek(flags: number, to: number): number;
  close(): void;
  setTimeFormat(format: number): number;
  /** Undefined for an item that the device does not have */
  status(item: number, start: boolean): number | undefined;
  /** MCI_SET for sound and picture */
  enable?(sound: boolean, on: boolean): void;
  /** The commands that only some devices have; undefined for the unknown ones */
  command?(command: number, flags: number, params: number, wide: boolean): number | undefined;
}
