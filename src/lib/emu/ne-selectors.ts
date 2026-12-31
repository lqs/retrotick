// Win16 selector layout.
//
// Programs run on LDT selectors at ring 3, so every selector ends in binary 111 and
// neighbours are 8 apart. A selector's base is `selector << 16` unless an API moves
// it, which makes a far pointer packed as a DWORD equal to the linear address.

export const TILE_SIZE = 0x10000;

/** Distance between consecutive selectors, as exported by __AHSHIFT / __AHINCR */
export const SELECTOR_SHIFT = 3;
export const SELECTOR_STEP = 1 << SELECTOR_SHIFT;
/** Table indicator (LDT) and requested privilege level bits */
export const SELECTOR_LOW_BITS = 7;

/** Segment holding the API entry points */
export const THUNK_SELECTOR = 0x0F;
export const THUNK_LINEAR_BASE = THUNK_SELECTOR * TILE_SIZE;
export const HALT_THUNK_16 = THUNK_LINEAR_BASE + 0xFF00;
export const WNDPROC_RETURN_THUNK_16 = THUNK_LINEAR_BASE + 0xFF04;
/** Window procedures reported for the system classes, whose behaviour is implemented in JS */
export const SYSTEM_CLASS_PROC_16 = THUNK_LINEAR_BASE + 0xFF08;

export const FIRST_PROGRAM_SELECTOR = 0x17;
/**
 * Selectors C007h-DFFFh are never handed out: their linear range provides contiguous
 * memory for blocks with more tiles than fit between two neighbouring selectors.
 */
export const LARGE_BLOCK_FIRST_TILE = 0xC000;
export const LARGE_BLOCK_END_TILE = 0xE000;
/** First selector of the range used for aliases (AllocSelector and friends) */
export const ALIAS_SELECTOR_BASE = 0xE007;
/** First selector for fixed hardware/BIOS segments (__A000H etc.) */
export const HW_SELECTOR_BASE = 0xF007;

export const hwSelector = (window: number): number => HW_SELECTOR_BASE + window * SELECTOR_STEP;
/** Round up to the next valid selector value */
export const alignSelector = (n: number): number => n + ((SELECTOR_LOW_BITS - n) & SELECTOR_LOW_BITS);
