import type { Emulator } from '../emulator';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER } from './types';

// ACL: revision, padding, WORD size, WORD number of entries, padding
export const ACL_REVISION = 2;
const MAX_ACL_REVISION = 4;
export const SIZEOF_ACL = 8;
const ACL_SIZE = 2, ACL_COUNT = 4;
// ACE: type, flags, WORD size; those with a SID go on with the access mask and the SID
const SIZEOF_ACE_HEADER = 4;
export const ACE_SID = 8;
export const ACCESS_ALLOWED_ACE_TYPE = 0;
const ACCESS_DENIED_ACE_TYPE = 1, SYSTEM_AUDIT_ACE_TYPE = 2;
const SUCCESSFUL_ACCESS_ACE_FLAG = 0x40, FAILED_ACCESS_ACE_FLAG = 0x80;
const AclRevisionInformation = 1, AclSizeInformation = 2;
const SIZEOF_ACL_REVISION_INFORMATION = 4, SIZEOF_ACL_SIZE_INFORMATION = 12;
const MAXDWORD = 0xFFFFFFFF;
const ERROR_ALLOTTED_SPACE_EXCEEDED = 1344, ERROR_INVALID_ACL = 1336, ERROR_INVALID_SID = 1337;

/** Access control lists */
export function registerAcl(emu: Emulator, lengthOfSid: (at: number) => number, isSid: (at: number) => boolean): void {
  const advapi32 = emu.registerDll('ADVAPI32.DLL'), { memory } = emu;
  const fail = (error: number) => { emu.lastError = error; return 0; };
  const sizeOf = (acl: number) => memory.readU16(acl + ACL_SIZE), countOf = (acl: number) => memory.readU16(acl + ACL_COUNT);

  /** Where an entry is, or with `index` equal to their number the end of the last; 0 when the list is damaged */
  const entryAt = (acl: number, index: number): number => {
    const end = acl + sizeOf(acl);
    let at = acl + SIZEOF_ACL;
    for (let i = 0; i < index; i++) {
      const size = at + SIZEOF_ACE_HEADER <= end ? memory.readU16(at + 2) : 0;
      if (size < SIZEOF_ACE_HEADER || at + size > end) return 0;
      at += size;
    }
    return at;
  };
  const isAcl = (acl: number) => !!acl && memory.readU8(acl) >= ACL_REVISION && memory.readU8(acl) <= MAX_ACL_REVISION && sizeOf(acl) >= SIZEOF_ACL && !!entryAt(acl, countOf(acl));

  /** Put entries in front of the one with this number */
  const insert = (acl: number, revision: number, index: number, entries: Uint8Array, count: number): number => {
    if (!isAcl(acl)) return fail(ERROR_INVALID_ACL);
    const total = countOf(acl), at = entryAt(acl, Math.min(index, total)), end = entryAt(acl, total);
    if (end + entries.length > acl + sizeOf(acl)) return fail(ERROR_ALLOTTED_SPACE_EXCEEDED);
    memory.copyFrom(at + entries.length, memory.slice(at, end - at).slice());
    memory.copyFrom(at, entries);
    memory.writeU8(acl, Math.max(memory.readU8(acl), revision));
    memory.writeU16(acl + ACL_COUNT, total + count);
    return 1;
  };
  const addForSid = (acl: number, revision: number, type: number, flags: number, mask: number, sid: number): number => {
    if (!isSid(sid)) return fail(ERROR_INVALID_SID);
    const length = lengthOfSid(sid), entry = new Uint8Array(ACE_SID + length), view = new DataView(entry.buffer);
    entry[0] = type;
    entry[1] = flags;
    view.setUint16(2, entry.length, true);
    view.setUint32(SIZEOF_ACE_HEADER, mask, true);
    entry.set(memory.slice(sid, length), ACE_SID);
    return insert(acl, revision, MAXDWORD, entry, 1);
  };

  advapi32.register('InitializeAcl', 3, () => { // (acl, size, revision)
    const acl = emu.readArg(0), size = emu.readArg(1), revision = emu.readArg(2);
    if (size < SIZEOF_ACL) return fail(ERROR_INSUFFICIENT_BUFFER);
    if (!acl || revision < ACL_REVISION || revision > MAX_ACL_REVISION || size > 0xFFFF) return fail(ERROR_INVALID_PARAMETER);
    memory.copyFrom(acl, new Uint8Array(SIZEOF_ACL));
    memory.writeU8(acl, revision);
    memory.writeU16(acl + ACL_SIZE, size & ~3);
    return 1;
  });
  advapi32.register('IsValidAcl', 1, () => (isAcl(emu.readArg(0)) ? 1 : 0));

  // (acl, information, size, class)
  advapi32.register('GetAclInformation', 4, () => {
    const acl = emu.readArg(0), info = emu.readArg(1), size = emu.readArg(2), kind = emu.readArg(3);
    if (!isAcl(acl)) return fail(ERROR_INVALID_ACL);
    if (kind !== AclRevisionInformation && kind !== AclSizeInformation) return fail(ERROR_INVALID_PARAMETER);
    if (size < (kind === AclSizeInformation ? SIZEOF_ACL_SIZE_INFORMATION : SIZEOF_ACL_REVISION_INFORMATION)) return fail(ERROR_INSUFFICIENT_BUFFER);
    if (kind === AclRevisionInformation) { memory.writeU32(info, memory.readU8(acl)); return 1; }
    const used = entryAt(acl, countOf(acl)) - acl;
    [countOf(acl), used, sizeOf(acl) - used].forEach((value, i) => memory.writeU32(info + i * 4, value));
    return 1;
  });
  advapi32.register('SetAclInformation', 4, () => {
    const acl = emu.readArg(0), info = emu.readArg(1);
    if (!isAcl(acl)) return fail(ERROR_INVALID_ACL);
    if (emu.readArg(3) !== AclRevisionInformation) return fail(ERROR_INVALID_PARAMETER);
    if (emu.readArg(2) < SIZEOF_ACL_REVISION_INFORMATION) return fail(ERROR_INSUFFICIENT_BUFFER);
    const revision = memory.readU32(info);
    if (revision < ACL_REVISION || revision > MAX_ACL_REVISION) return fail(ERROR_INVALID_PARAMETER);
    memory.writeU8(acl, revision);
    return 1;
  });

  advapi32.register('GetAce', 3, () => { // (acl, index, result)
    const acl = emu.readArg(0), index = emu.readArg(1);
    if (!isAcl(acl) || index >= countOf(acl)) return fail(ERROR_INVALID_PARAMETER);
    memory.writeU32(emu.readArg(2), entryAt(acl, index));
    return 1;
  });
  advapi32.register('FindFirstFreeAce', 2, () => {
    const acl = emu.readArg(0), result = emu.readArg(1);
    if (!isAcl(acl)) return fail(ERROR_INVALID_ACL);
    const end = entryAt(acl, countOf(acl));
    memory.writeU32(result, end < acl + sizeOf(acl) ? end : 0);
    return 1;
  });
  advapi32.register('AddAce', 5, () => { // (acl, revision, index, entries, size)
    const from = emu.readArg(3), size = emu.readArg(4);
    let count = 0;
    for (let at = 0; at < size; count++) {
      const length = at + SIZEOF_ACE_HEADER <= size ? memory.readU16(from + at + 2) : 0;
      if (length < SIZEOF_ACE_HEADER || at + length > size) return fail(ERROR_INVALID_PARAMETER);
      at += length;
    }
    return insert(emu.readArg(0), emu.readArg(1), emu.readArg(2), memory.slice(from, size).slice(), count);
  });
  advapi32.register('DeleteAce', 2, () => {
    const acl = emu.readArg(0), index = emu.readArg(1);
    if (!isAcl(acl) || index >= countOf(acl)) return fail(ERROR_INVALID_PARAMETER);
    const at = entryAt(acl, index), next = entryAt(acl, index + 1), end = entryAt(acl, countOf(acl));
    memory.copyFrom(at, memory.slice(next, end - next).slice());
    memory.writeU16(acl + ACL_COUNT, countOf(acl) - 1);
    return 1;
  });

  for (const [name, type] of [['AddAccessAllowedAce', ACCESS_ALLOWED_ACE_TYPE], ['AddAccessDeniedAce', ACCESS_DENIED_ACE_TYPE]] as const) {
    // (acl, revision, mask, sid), and with flags (acl, revision, flags, mask, sid)
    advapi32.register(name, 4, () => addForSid(emu.readArg(0), emu.readArg(1), type, 0, emu.readArg(2), emu.readArg(3)));
    advapi32.register(`${name}Ex`, 5, () => addForSid(emu.readArg(0), emu.readArg(1), type, emu.readArg(2), emu.readArg(3), emu.readArg(4)));
  }
  const audit = (successes: number, failures: number) => (successes ? SUCCESSFUL_ACCESS_ACE_FLAG : 0) | (failures ? FAILED_ACCESS_ACE_FLAG : 0);
  // (acl, revision, mask, sid, successes, failures), and with flags (acl, revision, flags, mask, sid, successes, failures)
  advapi32.register('AddAuditAccessAce', 6, () => addForSid(emu.readArg(0), emu.readArg(1), SYSTEM_AUDIT_ACE_TYPE, audit(emu.readArg(4), emu.readArg(5)), emu.readArg(2), emu.readArg(3)));
  advapi32.register('AddAuditAccessAceEx', 7, () => addForSid(emu.readArg(0), emu.readArg(1), SYSTEM_AUDIT_ACE_TYPE, emu.readArg(2) | audit(emu.readArg(5), emu.readArg(6)), emu.readArg(3), emu.readArg(4)));
}
