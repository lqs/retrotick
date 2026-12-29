/** Register access shared by every x86 CPU view. Numbering follows the instruction encoding. */
export abstract class RegisterFile {
  abstract get reg(): Int32Array;
  abstract getFlags(): number;
  abstract setFlags(val: number): void;

  getReg16(i: number): number { return this.reg[i] & 0xFFFF; }
  setReg16(i: number, val: number): void { this.reg[i] = (this.reg[i] & ~0xFFFF) | (val & 0xFFFF); }
  /** 0-3 = AL,CL,DL,BL; 4-7 = AH,CH,DH,BH */
  getReg8(i: number): number { return (i < 4 ? this.reg[i] : this.reg[i - 4] >> 8) & 0xFF; }
  setReg8(i: number, val: number): void {
    const shift = i < 4 ? 0 : 8;
    const r = i & 3;
    this.reg[r] = (this.reg[r] & ~(0xFF << shift)) | ((val & 0xFF) << shift);
  }

  getFlag(bit: number): boolean { return (this.getFlags() & bit) !== 0; }
  setFlag(bit: number, on: boolean): void {
    const flags = this.getFlags();
    this.setFlags(on ? flags | bit : flags & ~bit);
  }
}
