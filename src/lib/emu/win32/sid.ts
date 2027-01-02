import type { Emulator } from '../emulator';
import { registerAcl } from './acl';
import { registerSecurityDescriptor } from './security-descriptor';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER } from './types';

const SID_REVISION = 1, SID_HEADER_SIZE = 8, SID_MAX_SUB_AUTHORITIES = 15, SID_AUTHORITY = 2;
const NT_AUTHORITY = 5, WORLD_AUTHORITY = 1;
const SECURITY_BUILTIN_DOMAIN_RID = 32, DOMAIN_ALIAS_RID_ADMINS = 544, DOMAIN_ALIAS_RID_USERS = 545;
const SECURITY_NT_NON_UNIQUE = 21, FIRST_USER_RID = 1000;

const TokenUser = 1, TokenGroups = 2;
const SE_GROUP_MANDATORY = 1, SE_GROUP_ENABLED_BY_DEFAULT = 2, SE_GROUP_ENABLED = 4;
const SIZEOF_SID_AND_ATTRIBUTES = 8;

const sid = (authority: number, ...subAuthorities: number[]): Uint8Array => {
  const bytes = new Uint8Array(SID_HEADER_SIZE + subAuthorities.length * 4), view = new DataView(bytes.buffer);
  bytes[0] = SID_REVISION;
  bytes[1] = subAuthorities.length;
  bytes[7] = authority;
  subAuthorities.forEach((value, i) => view.setUint32(SID_HEADER_SIZE + i * 4, value, true));
  return bytes;
};

const USER = sid(NT_AUTHORITY, SECURITY_NT_NON_UNIQUE, 0, 0, 0, FIRST_USER_RID);
const EVERYONE = sid(WORLD_AUTHORITY, 0);
/** The user of the emulated PC administers it */
const GROUPS = [
  EVERYONE,
  sid(NT_AUTHORITY, SECURITY_BUILTIN_DOMAIN_RID, DOMAIN_ALIAS_RID_ADMINS),
  sid(NT_AUTHORITY, SECURITY_BUILTIN_DOMAIN_RID, DOMAIN_ALIAS_RID_USERS),
];

/** Security identifiers, and what an access token says about its user */
export function registerSid(emu: Emulator): void {
  const advapi32 = emu.registerDll('ADVAPI32.DLL'), { memory } = emu;
  const lengthOf = (at: number) => SID_HEADER_SIZE + memory.readU8(at + 1) * 4;
  const fail = (error: number) => { emu.lastError = error; return 0; };

  // AllocateAndInitializeSid(authority, count, 8 sub-authorities, result)
  advapi32.register('AllocateAndInitializeSid', 11, () => {
    const authority = emu.readArg(0), count = emu.readArg(1) & 0xFF, result = emu.readArg(10);
    if (!result || count > 8) return fail(ERROR_INVALID_PARAMETER);
    const at = emu.allocHeap(SID_HEADER_SIZE + count * 4);
    memory.writeU8(at, SID_REVISION);
    memory.writeU8(at + 1, count);
    for (let i = 0; i < 6; i++) memory.writeU8(at + 2 + i, memory.readU8(authority + i));
    for (let i = 0; i < count; i++) memory.writeU32(at + SID_HEADER_SIZE + i * 4, emu.readArg(2 + i));
    memory.writeU32(result, at);
    return 1;
  });
  advapi32.register('FreeSid', 1, () => 0);
  advapi32.register('GetLengthSid', 1, () => lengthOf(emu.readArg(0)));
  const isSid = (at: number) => !!at && memory.readU8(at) === SID_REVISION && memory.readU8(at + 1) <= SID_MAX_SUB_AUTHORITIES;
  advapi32.register('IsValidSid', 1, () => (isSid(emu.readArg(0)) ? 1 : 0));
  advapi32.register('GetSidLengthRequired', 1, () => SID_HEADER_SIZE + (emu.readArg(0) & 0xFF) * 4);
  advapi32.register('InitializeSid', 3, () => { // (sid, authority, count)
    const at = emu.readArg(0), count = emu.readArg(2) & 0xFF;
    if (count > SID_MAX_SUB_AUTHORITIES) return fail(ERROR_INVALID_PARAMETER);
    memory.writeU8(at, SID_REVISION);
    memory.writeU8(at + 1, count);
    memory.copyFrom(at + SID_AUTHORITY, memory.slice(emu.readArg(1), SID_HEADER_SIZE - SID_AUTHORITY).slice());
    return 1;
  });
  // These return where the part of the SID is
  advapi32.register('GetSidIdentifierAuthority', 1, () => emu.readArg(0) + SID_AUTHORITY);
  advapi32.register('GetSidSubAuthorityCount', 1, () => emu.readArg(0) + 1);
  advapi32.register('GetSidSubAuthority', 2, () => emu.readArg(0) + SID_HEADER_SIZE + emu.readArg(1) * 4);
  /** Equal as far as the number of sub-authorities, without the last when only the prefix counts */
  const equal = (a: number, b: number, without: number) => {
    const length = lengthOf(a) - without;
    for (let i = 0; i < length; i++) if (memory.readU8(a + i) !== memory.readU8(b + i)) return 0;
    return 1;
  };
  advapi32.register('EqualSid', 2, () => equal(emu.readArg(0), emu.readArg(1), 0));
  advapi32.register('EqualPrefixSid', 2, () => equal(emu.readArg(0), emu.readArg(1), memory.readU8(emu.readArg(0) + 1) ? 4 : 0));
  advapi32.register('CopySid', 3, () => { // (size, destination, source)
    const source = emu.readArg(2), length = lengthOf(source);
    if (emu.readArg(0) < length) return fail(ERROR_INSUFFICIENT_BUFFER);
    memory.copyFrom(emu.readArg(1), memory.slice(source, length).slice());
    return 1;
  });

  registerAcl(emu, lengthOf, isSid);
  registerSecurityDescriptor(emu, lengthOf, EVERYONE);

  // GetTokenInformation(token, class, buffer, size, needed)
  advapi32.register('GetTokenInformation', 5, () => {
    const kind = emu.readArg(1), buffer = emu.readArg(2), needed = emu.readArg(4);
    if (kind !== TokenUser && kind !== TokenGroups) return fail(ERROR_INVALID_PARAMETER);
    const sids = kind === TokenUser ? [USER] : GROUPS, start = kind === TokenUser ? 0 : 4; // TOKEN_GROUPS begins with a count
    const size = sids.reduce((sum, item) => sum + item.length, start + sids.length * SIZEOF_SID_AND_ATTRIBUTES);
    if (needed) memory.writeU32(needed, size);
    if (!buffer || emu.readArg(3) < size) return fail(ERROR_INSUFFICIENT_BUFFER);
    if (start) memory.writeU32(buffer, sids.length);
    let at = buffer + start + sids.length * SIZEOF_SID_AND_ATTRIBUTES;
    sids.forEach((item, i) => {
      const entry = buffer + start + i * SIZEOF_SID_AND_ATTRIBUTES;
      memory.writeU32(entry, at);
      memory.writeU32(entry + 4, kind === TokenUser ? 0 : SE_GROUP_MANDATORY | SE_GROUP_ENABLED_BY_DEFAULT | SE_GROUP_ENABLED);
      memory.copyFrom(at, item);
      at += item.length;
    });
    return 1;
  });
}
