/** Port whose writes hand control from guest code to JS */
export const TRAP_PORT = 0xE5;
/** `out TRAP_PORT, al ; jmp $` — the jump holds the CPU until the time slice ends */
export const TRAP_CODE = [0xE6, TRAP_PORT, 0xEB, 0xFE];
export const TRAP_OUT_SIZE = 2;
