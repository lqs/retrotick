import type { Emulator } from '../emulator';
import { ACCESS_ALLOWED_ACE_TYPE, ACE_SID, ACL_REVISION, SIZEOF_ACL } from './acl';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_HANDLE, ERROR_SUCCESS } from './types';

const SECURITY_DESCRIPTOR_REVISION = 1, SIZEOF_SECURITY_DESCRIPTOR = 20, SD_CONTROL = 2;
const SE_OWNER_DEFAULTED = 1, SE_GROUP_DEFAULTED = 2, SE_DACL_PRESENT = 4, SE_DACL_DEFAULTED = 8, SE_SACL_PRESENT = 0x10, SE_SACL_DEFAULTED = 0x20, SE_SELF_RELATIVE = 0x8000;
/** The bits that SetSecurityDescriptorControl may change: how entries are inherited */
const INHERITANCE_BITS = 0x3F00;
const OWNER_SECURITY_INFORMATION = 1, GROUP_SECURITY_INFORMATION = 2, DACL_SECURITY_INFORMATION = 4;
const GENERIC_ALL = 0x10000000;
const ERROR_INVALID_SECURITY_DESCR = 1338, ERROR_BAD_DESCRIPTOR_FORMAT = 1361, ERROR_UNKNOWN_REVISION = 1305;
const INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;

/** Places of the parts: pointers, or offsets in a self-relative descriptor */
const OWNER = 4, GROUP = 8, SACL = 12, DACL = 16;
type Part = typeof OWNER | typeof GROUP | typeof SACL | typeof DACL;
const PARTS: Part[] = [SACL, DACL, OWNER, GROUP];

const aligned = (size: number) => (size + 3) & ~3;

/** Security descriptors, and those of files and other objects: as on a FAT drive, everybody may do everything */
export function registerSecurityDescriptor(emu: Emulator, lengthOfSid: (at: number) => number, everyone: Uint8Array): void {
  const advapi32 = emu.registerDll('ADVAPI32.DLL'), user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const fail = (error: number) => { emu.lastError = error; return 0; };
  const controlOf = (sd: number) => memory.readU16(sd + SD_CONTROL);
  const setControl = (sd: number, mask: number, bits: number) => memory.writeU16(sd + SD_CONTROL, (controlOf(sd) & ~mask) | (bits & mask));
  const isDescriptor = (sd: number) => !!sd && memory.readU8(sd) === SECURITY_DESCRIPTOR_REVISION;
  const partOf = (sd: number, part: Part): number => {
    const control = controlOf(sd), at = memory.readU32(sd + part);
    if ((part === DACL && !(control & SE_DACL_PRESENT)) || (part === SACL && !(control & SE_SACL_PRESENT)) || !at) return 0;
    return control & SE_SELF_RELATIVE ? sd + at : at;
  };
  const lengthOfPart = (sd: number, part: Part): number => {
    const at = partOf(sd, part);
    return !at ? 0 : part === OWNER || part === GROUP ? lengthOfSid(at) : memory.readU16(at + 2);
  };
  const lengthOf = (sd: number) => PARTS.reduce((sum, part) => sum + aligned(lengthOfPart(sd, part)), SIZEOF_SECURITY_DESCRIPTOR);

  advapi32.register('InitializeSecurityDescriptor', 2, () => {
    const sd = emu.readArg(0);
    if (emu.readArg(1) !== SECURITY_DESCRIPTOR_REVISION) return fail(ERROR_UNKNOWN_REVISION);
    memory.copyFrom(sd, new Uint8Array(SIZEOF_SECURITY_DESCRIPTOR));
    memory.writeU8(sd, SECURITY_DESCRIPTOR_REVISION);
    return 1;
  });
  advapi32.register('IsValidSecurityDescriptor', 1, () => (isDescriptor(emu.readArg(0)) ? 1 : 0));
  advapi32.register('GetSecurityDescriptorLength', 1, () => lengthOf(emu.readArg(0)));
  advapi32.register('GetSecurityDescriptorControl', 3, () => { // (descriptor, control, revision)
    const sd = emu.readArg(0);
    if (!isDescriptor(sd)) return fail(ERROR_INVALID_SECURITY_DESCR);
    memory.writeU16(emu.readArg(1), controlOf(sd));
    memory.writeU32(emu.readArg(2), SECURITY_DESCRIPTOR_REVISION);
    return 1;
  });
  advapi32.register('SetSecurityDescriptorControl', 3, () => { // (descriptor, mask, bits)
    setControl(emu.readArg(0), emu.readArg(1) & INHERITANCE_BITS, emu.readArg(2));
    return 1;
  });

  for (const [name, part, defaulted] of [['Owner', OWNER, SE_OWNER_DEFAULTED], ['Group', GROUP, SE_GROUP_DEFAULTED]] as const) {
    advapi32.register(`GetSecurityDescriptor${name}`, 3, () => { // (descriptor, sid, defaulted)
      const sd = emu.readArg(0);
      if (!isDescriptor(sd)) return fail(ERROR_INVALID_SECURITY_DESCR);
      memory.writeU32(emu.readArg(1), partOf(sd, part));
      memory.writeU32(emu.readArg(2), controlOf(sd) & defaulted ? 1 : 0);
      return 1;
    });
    advapi32.register(`SetSecurityDescriptor${name}`, 3, () => {
      const sd = emu.readArg(0);
      if (controlOf(sd) & SE_SELF_RELATIVE) return fail(ERROR_INVALID_SECURITY_DESCR);
      memory.writeU32(sd + part, emu.readArg(1));
      setControl(sd, defaulted, emu.readArg(2) ? defaulted : 0);
      return 1;
    });
  }
  for (const [name, part, present, defaulted] of [['Dacl', DACL, SE_DACL_PRESENT, SE_DACL_DEFAULTED], ['Sacl', SACL, SE_SACL_PRESENT, SE_SACL_DEFAULTED]] as const) {
    advapi32.register(`GetSecurityDescriptor${name}`, 4, () => { // (descriptor, present, acl, defaulted)
      const sd = emu.readArg(0);
      if (!isDescriptor(sd)) return fail(ERROR_INVALID_SECURITY_DESCR);
      const has = controlOf(sd) & present;
      memory.writeU32(emu.readArg(1), has ? 1 : 0);
      if (!has) return 1;
      memory.writeU32(emu.readArg(2), partOf(sd, part));
      memory.writeU32(emu.readArg(3), controlOf(sd) & defaulted ? 1 : 0);
      return 1;
    });
    advapi32.register(`SetSecurityDescriptor${name}`, 4, () => { // the same, as values
      const sd = emu.readArg(0), has = emu.readArg(1);
      if (controlOf(sd) & SE_SELF_RELATIVE) return fail(ERROR_INVALID_SECURITY_DESCR);
      memory.writeU32(sd + part, has ? emu.readArg(2) : 0);
      setControl(sd, present | defaulted, has ? present | (emu.readArg(3) ? defaulted : 0) : 0);
      return 1;
    });
  }

  advapi32.register('MakeSelfRelativeSD', 3, () => { // (absolute, self-relative, size)
    const from = emu.readArg(0), to = emu.readArg(1), sizeAt = emu.readArg(2);
    if (controlOf(from) & SE_SELF_RELATIVE) return fail(ERROR_BAD_DESCRIPTOR_FORMAT);
    const needed = lengthOf(from), has = memory.readU32(sizeAt);
    memory.writeU32(sizeAt, needed);
    if (!to || has < needed) return fail(ERROR_INSUFFICIENT_BUFFER);
    memory.copyFrom(to, memory.slice(from, SIZEOF_SECURITY_DESCRIPTOR).slice());
    let offset = SIZEOF_SECURITY_DESCRIPTOR;
    for (const part of PARTS) {
      const length = lengthOfPart(from, part);
      memory.writeU32(to + part, length ? offset : 0);
      if (length) memory.copyFrom(to + offset, memory.slice(partOf(from, part), length).slice());
      offset += aligned(length);
    }
    setControl(to, SE_SELF_RELATIVE, SE_SELF_RELATIVE);
    return 1;
  });
  // (self-relative, absolute, size), then a buffer and its size for the DACL, SACL, owner and group
  advapi32.register('MakeAbsoluteSD', 11, () => {
    const from = emu.readArg(0), to = emu.readArg(1), sizeAt = emu.readArg(2);
    if (!(controlOf(from) & SE_SELF_RELATIVE)) return fail(ERROR_BAD_DESCRIPTOR_FORMAT);
    const targets = ([DACL, SACL, OWNER, GROUP] as Part[]).map((part, i) => ({ part, to: emu.readArg(3 + i * 2), sizeAt: emu.readArg(4 + i * 2), length: lengthOfPart(from, part) }));
    let fits = memory.readU32(sizeAt) >= SIZEOF_SECURITY_DESCRIPTOR;
    memory.writeU32(sizeAt, SIZEOF_SECURITY_DESCRIPTOR);
    for (const target of targets) {
      if (!target.sizeAt) { fits &&= !target.length; continue; }
      fits &&= memory.readU32(target.sizeAt) >= target.length;
      memory.writeU32(target.sizeAt, target.length);
    }
    if (!fits) return fail(ERROR_INSUFFICIENT_BUFFER);
    memory.copyFrom(to, memory.slice(from, SIZEOF_SECURITY_DESCRIPTOR).slice());
    for (const target of targets) {
      memory.writeU32(to + target.part, target.length ? target.to : 0);
      if (target.length) memory.copyFrom(target.to, memory.slice(partOf(from, target.part), target.length).slice());
    }
    setControl(to, SE_SELF_RELATIVE, 0);
    return 1;
  });

  /** The descriptor of an object that has none of its own */
  const openToAll = (information: number): Uint8Array => {
    const bytes: number[] = [], offsets = new Map<Part, number>();
    const add = (part: Part, data: Uint8Array) => { offsets.set(part, SIZEOF_SECURITY_DESCRIPTOR + bytes.length); bytes.push(...data); };
    if (information & DACL_SECURITY_INFORMATION) {
      const acl = new Uint8Array(SIZEOF_ACL + ACE_SID + everyone.length), view = new DataView(acl.buffer);
      acl[0] = ACL_REVISION;
      view.setUint16(2, acl.length, true);
      view.setUint16(4, 1, true);
      acl[SIZEOF_ACL] = ACCESS_ALLOWED_ACE_TYPE;
      view.setUint16(SIZEOF_ACL + 2, acl.length - SIZEOF_ACL, true);
      view.setUint32(SIZEOF_ACL + 4, GENERIC_ALL, true);
      acl.set(everyone, SIZEOF_ACL + ACE_SID);
      add(DACL, acl);
    }
    if (information & OWNER_SECURITY_INFORMATION) add(OWNER, everyone);
    if (information & GROUP_SECURITY_INFORMATION) add(GROUP, everyone);
    const sd = new Uint8Array(SIZEOF_SECURITY_DESCRIPTOR + bytes.length), view = new DataView(sd.buffer);
    sd[0] = SECURITY_DESCRIPTOR_REVISION;
    view.setUint16(SD_CONTROL, SE_SELF_RELATIVE | (offsets.has(DACL) ? SE_DACL_PRESENT : 0), true);
    for (const [part, offset] of offsets) view.setUint32(part, offset, true);
    sd.set(bytes, SIZEOF_SECURITY_DESCRIPTOR);
    return sd;
  };
  const give = (information: number, buffer: number, size: number, needed: number): number => {
    const sd = openToAll(information);
    if (needed) memory.writeU32(needed, sd.length);
    if (!buffer || size < sd.length) return ERROR_INSUFFICIENT_BUFFER;
    memory.copyFrom(buffer, sd);
    return ERROR_SUCCESS;
  };
  const succeed = (error: number) => (error ? fail(error) : 1);

  for (const suffix of ['A', 'W']) {
    const exists = () => emu.callApi(`KERNEL32.DLL:GetFileAttributes${suffix}`, emu.readArg(0)) !== INVALID_FILE_ATTRIBUTES;
    // (name, information, buffer, size, needed) and (name, information, descriptor); what is set is not kept
    advapi32.register(`GetFileSecurity${suffix}`, 5, () => (exists() ? succeed(give(emu.readArg(1), emu.readArg(2), emu.readArg(3), emu.readArg(4))) : 0));
    advapi32.register(`SetFileSecurity${suffix}`, 3, () => (!exists() ? 0 : isDescriptor(emu.readArg(2)) ? 1 : fail(ERROR_INVALID_SECURITY_DESCR)));
  }
  advapi32.register('GetKernelObjectSecurity', 5, () => (emu.readArg(0) ? succeed(give(emu.readArg(1), emu.readArg(2), emu.readArg(3), emu.readArg(4))) : fail(ERROR_INVALID_HANDLE)));
  advapi32.register('SetKernelObjectSecurity', 3, () => (isDescriptor(emu.readArg(2)) ? 1 : fail(ERROR_INVALID_SECURITY_DESCR)));
  // These take the information by reference
  user32.register('GetUserObjectSecurity', 5, () => succeed(give(memory.readU32(emu.readArg(1)), emu.readArg(2), emu.readArg(3), emu.readArg(4))));
  user32.register('SetUserObjectSecurity', 3, () => (isDescriptor(emu.readArg(2)) ? 1 : fail(ERROR_INVALID_SECURITY_DESCR)));
  // Functions of the registry return the error: (key, information, descriptor, size)
  advapi32.register('RegGetKeySecurity', 4, () => {
    const sizeAt = emu.readArg(3);
    return give(emu.readArg(1), emu.readArg(2), memory.readU32(sizeAt), sizeAt);
  });
  advapi32.register('RegSetKeySecurity', 3, () => (isDescriptor(emu.readArg(2)) ? ERROR_SUCCESS : ERROR_INVALID_SECURITY_DESCR));
}
