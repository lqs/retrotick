// Shared import-normalization tables: ordinal→name maps for DLLs that export by
// ordinal, DLL-name aliases, and the set of cdecl DLLs. Used by the thunk
// builder (emu-thunks-pe.ts) and the kernel's import resolver (kernel-bootstrap.ts).

export const ORDINAL_MAP: Record<string, Record<number, string>> = {
    'COMCTL32.DLL': {
        2: 'MenuHelp', 4: 'GetEffectiveClientRect', 8: 'CreateMappedBitmap', 17: 'InitCommonControls',
        21: 'CreateStatusWindowW', 22: 'CreateToolbarEx', 29: 'FlatSB_GetScrollInfo',
        30: 'FlatSB_GetScrollPos', 33: 'FlatSB_SetScrollInfo', 34: 'FlatSB_SetScrollPos',
        35: 'FlatSB_SetScrollProp', 39: 'ImageList_Add', 41: 'ImageList_AddMasked',
        42: 'ImageList_BeginDrag', 43: 'ImageList_Copy', 44: 'ImageList_Create', 45: 'ImageList_Destroy',
        46: 'ImageList_DragEnter', 47: 'ImageList_DragLeave', 48: 'ImageList_DragMove',
        49: 'ImageList_DragShowNolock', 50: 'ImageList_Draw', 51: 'ImageList_DrawEx',
        54: 'ImageList_EndDrag', 55: 'ImageList_GetBkColor', 56: 'ImageList_GetDragImage',
        58: 'ImageList_GetIcon', 59: 'ImageList_GetIconSize', 60: 'ImageList_GetImageCount',
        61: 'ImageList_GetImageInfo', 65: 'ImageList_LoadImageW', 67: 'ImageList_Read',
        68: 'ImageList_Remove', 69: 'ImageList_Replace', 70: 'ImageList_ReplaceIcon',
        75: 'ImageList_SetBkColor', 76: 'ImageList_SetDragCursorImage', 79: 'ImageList_SetIconSize',
        80: 'ImageList_SetImageCount', 81: 'ImageList_SetOverlayImage', 82: 'ImageList_Write',
        83: 'InitCommonControlsEx', 85: 'InitializeFlatSB', 87: 'PropertySheetA', 88: 'PropertySheetW',
        90: '_TrackMouseEvent', 236: 'Str_SetPtrW', 320: 'DSA_Create', 321: 'DSA_Destroy', 328: 'DPA_Create',
        329: 'DPA_Destroy', 332: 'DPA_GetPtr', 334: 'DPA_InsertPtr', 336: 'DPA_DeletePtr',
        337: 'DPA_DeleteAllPtrs', 340: 'DPA_CreateEx', 358: 'StrChrW', 359: 'StrRChrW', 363: 'StrStrIW',
        365: 'StrToIntW', 410: 'SetWindowSubclass', 413: 'DefSubclassProc',
    },
    'SHLWAPI.DLL': {
        219: 'SHLoadIndirectString',
        437: 'IsOS',
    },
    'SHELL32.DLL': {
        30: 'PathBuildRootA', 34: 'PathRemoveBlanksA', 36: 'PathAppendA',
        39: 'PathIsRelativeA', 45: 'PathFileExistsA',
        61: 'ord_61', 100: 'ord_100',
        183: 'ShellMessageBoxA', 195: 'SHFree',
    },
    'WINMM.DLL': { 2: 'PlaySoundA' },
    'WS2_32.DLL': {
        1: 'accept', 2: 'bind', 3: 'closesocket', 4: 'connect', 5: 'getpeername', 6: 'getsockname',
        7: 'getsockopt', 8: 'htonl', 9: 'htons', 10: 'ioctlsocket', 11: 'inet_addr', 12: 'inet_ntoa',
        13: 'listen', 14: 'ntohl', 15: 'ntohs', 16: 'recv', 17: 'recvfrom', 18: 'select', 19: 'send',
        20: 'sendto', 21: 'setsockopt', 22: 'shutdown', 23: 'socket', 27: 'WSAAddressToStringA',
        36: 'WSAEnumNetworkEvents', 39: 'WSAEventSelect', 50: 'WSAIoctl', 51: 'gethostbyaddr',
        52: 'gethostbyname', 53: 'getprotobyname', 54: 'getprotobynumber', 55: 'getservbyname',
        56: 'getservbyport', 57: 'gethostname', 101: 'WSAAsyncSelect', 102: 'WSAAsyncGetHostByAddr',
        103: 'WSAAsyncGetHostByName', 104: 'WSAAsyncGetProtoByNumber', 105: 'WSAAsyncGetProtoByName',
        106: 'WSAAsyncGetServByPort', 107: 'WSAAsyncGetServByName', 108: 'WSACancelAsyncRequest',
        109: 'WSASetBlockingHook', 110: 'WSAUnhookBlockingHook', 111: 'WSAGetLastError',
        112: 'WSASetLastError', 113: 'WSACancelBlockingCall', 114: 'WSAIsBlocking', 115: 'WSAStartup',
        116: 'WSACleanup', 151: '__WSAFDIsSet',
    },
    // Differs from WS2_32 at 10-12, so it must be resolved against this table BEFORE
    // the WSOCK32→WS2_32 alias is applied.
    'WSOCK32.DLL': {
        1: 'accept', 2: 'bind', 3: 'closesocket', 4: 'connect', 5: 'getpeername', 6: 'getsockname',
        7: 'getsockopt', 8: 'htonl', 9: 'htons', 10: 'inet_addr', 11: 'inet_ntoa', 12: 'ioctlsocket',
        13: 'listen', 14: 'ntohl', 15: 'ntohs', 16: 'recv', 17: 'recvfrom', 18: 'select', 19: 'send',
        20: 'sendto', 21: 'setsockopt', 22: 'shutdown', 23: 'socket', 51: 'gethostbyaddr',
        52: 'gethostbyname', 53: 'getprotobyname', 54: 'getprotobynumber', 55: 'getservbyname',
        56: 'getservbyport', 57: 'gethostname', 101: 'WSAAsyncSelect', 102: 'WSAAsyncGetHostByAddr',
        103: 'WSAAsyncGetHostByName', 104: 'WSAAsyncGetProtoByNumber', 105: 'WSAAsyncGetProtoByName',
        106: 'WSAAsyncGetServByPort', 107: 'WSAAsyncGetServByName', 108: 'WSACancelAsyncRequest',
        109: 'WSASetBlockingHook', 110: 'WSAUnhookBlockingHook', 111: 'WSAGetLastError',
        112: 'WSASetLastError', 113: 'WSACancelBlockingCall', 114: 'WSAIsBlocking', 115: 'WSAStartup',
        116: 'WSACleanup', 151: '__WSAFDIsSet',
    },
    'OLEAUT32.DLL': {
        2: 'SysAllocString', 3: 'SysReAllocString', 4: 'SysAllocStringLen', 5: 'SysReAllocStringLen',
        6: 'SysFreeString', 7: 'SysStringLen', 8: 'VariantInit', 9: 'VariantClear', 10: 'VariantCopy',
        11: 'VariantCopyInd', 12: 'VariantChangeType', 13: 'VariantTimeToDosDateTime',
        14: 'DosDateTimeToVariantTime', 15: 'SafeArrayCreate', 16: 'SafeArrayDestroy', 17: 'SafeArrayGetDim',
        18: 'SafeArrayGetElemsize', 19: 'SafeArrayGetUBound', 20: 'SafeArrayGetLBound', 21: 'SafeArrayLock',
        22: 'SafeArrayUnlock', 23: 'SafeArrayAccessData', 24: 'SafeArrayUnaccessData',
        25: 'SafeArrayGetElement', 26: 'SafeArrayPutElement', 27: 'SafeArrayCopy', 28: 'DispGetParam',
        29: 'DispGetIDsOfNames', 30: 'DispInvoke', 31: 'CreateDispTypeInfo', 32: 'CreateStdDispatch',
        33: 'RegisterActiveObject', 34: 'RevokeActiveObject', 35: 'GetActiveObject',
        36: 'SafeArrayAllocDescriptor', 37: 'SafeArrayAllocData', 38: 'SafeArrayDestroyDescriptor',
        39: 'SafeArrayDestroyData', 40: 'SafeArrayRedim', 41: 'SafeArrayAllocDescriptorEx',
        42: 'SafeArrayCreateEx', 43: 'SafeArrayCreateVectorEx', 44: 'SafeArraySetRecordInfo',
        45: 'SafeArrayGetRecordInfo', 64: 'VarI4FromStr', 74: 'VarR4FromStr', 84: 'VarR8FromStr',
        94: 'VarDateFromStr', 104: 'VarCyFromStr', 108: 'VarBstrFromUI1',
        109: 'VarBstrFromI2', 110: 'VarBstrFromI4', 111: 'VarBstrFromR4', 112: 'VarBstrFromR8', 113: 'VarBstrFromCy', 114: 'VarBstrFromDate',
        116: 'VarBstrFromBool', 125: 'VarBoolFromStr', 141: 'VarAdd', 142: 'VarAnd', 143: 'VarDiv',
        147: 'VariantChangeTypeEx', 148: 'SafeArrayPtrOfIndex', 149: 'SysStringByteLen', 150: 'SysAllocStringByteLen', 153: 'VarIdiv', 155: 'VarMod', 156: 'VarMul',
        157: 'VarOr', 159: 'VarSub', 167: 'VarXor', 173: 'VarNeg', 174: 'VarNot', 176: 'VarCmp',
        200: 'GetErrorInfo', 201: 'SetErrorInfo', 202: 'CreateErrorInfo',
    },
};

export const DLL_ALIASES: Record<string, string> = {
    'API-MS-WIN-CRT-RUNTIME-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-STDIO-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-STRING-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-MATH-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-HEAP-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-LOCALE-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-CONVERT-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-ENVIRONMENT-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-TIME-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-FILESYSTEM-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-UTILITY-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-MULTIBYTE-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-CONIO-L1-1-0.DLL': 'MSVCRT.DLL',
    'API-MS-WIN-CRT-PROCESS-L1-1-0.DLL': 'MSVCRT.DLL',
    'UCRTBASE.DLL': 'MSVCRT.DLL',
    'VCRUNTIME140.DLL': 'MSVCRT.DLL',
    'WSOCK32.DLL': 'WS2_32.DLL',
};

export const CDECL_DLLS = new Set([
    'MSVCRT.DLL', 'MSVCRT20.DLL', 'MSVCRT40.DLL',
    'MSVCR70.DLL', 'MSVCR71.DLL', 'MSVCR80.DLL', 'MSVCR90.DLL',
    'MSVCR100.DLL', 'MSVCR110.DLL', 'MSVCR120.DLL',
    'UCRTBASE.DLL', 'VCRUNTIME140.DLL',
]);

/** Normalize an import (DLL alias + ordinal→name) to its canonical (dll, name). */
export function normalizeImport(dll: string, name: string): { dll: string; name: string } {
    const aliased = DLL_ALIASES[dll] ?? dll;
    const m = /^ord_(\d+)$/.exec(name);
    if (m) {
        const resolved = ORDINAL_MAP[dll]?.[parseInt(m[1], 10)] ?? ORDINAL_MAP[aliased]?.[parseInt(m[1], 10)];
        if (resolved) return { dll: aliased, name: resolved };
    }
    return { dll: aliased, name };
}
