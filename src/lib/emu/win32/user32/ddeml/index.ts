import type { Emulator } from '../../../emulator';
import { decodeMBCS, encodeMBCS } from '../../../memory';
import {
  APPCMD_CLIENTONLY, APPCMD_FILTERINITS, CBF_FAIL_ADVISES, CBF_FAIL_CONNECTIONS, CBF_FAIL_EXECUTES, CBF_FAIL_POKES, CBF_FAIL_REQUESTS,
  CBF_FAIL_SELFCONNECTIONS, CBF_SKIP_CONNECT_CONFIRMS, CBF_SKIP_REGISTRATIONS, CBF_SKIP_UNREGISTRATIONS, CBR_BLOCK, CP_WINANSI, CP_WINUNICODE, DDE_FACK,
  DDE_FBUSY, DMLERR_ADVACKTIMEOUT, DMLERR_BUSY, DMLERR_DATAACKTIMEOUT, DMLERR_DLL_NOT_INITIALIZED, DMLERR_DLL_USAGE, DMLERR_EXECACKTIMEOUT,
  DMLERR_INVALIDPARAMETER, DMLERR_NO_CONV_ESTABLISHED, DMLERR_NO_ERROR, DMLERR_NOTPROCESSED, DMLERR_POKEACKTIMEOUT, DMLERR_UNADVACKTIMEOUT,
  DMLERR_UNFOUND_QUEUE_ID, DNS_FILTEROFF, DNS_FILTERON, DNS_REGISTER, DNS_UNREGISTER, EC_DISABLE, EC_ENABLEALL, EC_ENABLEONE, EC_QUERYWAITING,
  HDATA_APPOWNED, QID_SYNC, SIZEOF_CONVCONTEXT, SIZEOF_CONVINFO, ST_ADVISE, ST_BLOCKED, ST_CLIENT, ST_CONNECTED, ST_INLIST, ST_ISLOCAL, ST_ISSELF,
  ST_TERMINATED, TIMEOUT_ASYNC, XST_CONNECTED, XST_INCOMPLETE, XST_NULL, XTYP_ADVDATA, XTYP_ADVREQ, XTYP_ADVSTART, XTYP_ADVSTOP, XTYP_CONNECT,
  XTYP_CONNECT_CONFIRM, XTYP_EXECUTE, XTYP_KIND, XTYP_POKE, XTYP_REGISTER, XTYP_REQUEST, XTYP_UNREGISTER, XTYP_WILDCONNECT, XTYP_XACT_COMPLETE,
  XTYPF_ACKREQ, XTYPF_NODATA,
} from './constants';
import type { Conversation, DataObject, Instance, Side } from './exchange';

const SIZEOF_HSZPAIR = 8, GIVEN_HANDLE = 0xFFFFFFFF;
/** What each transaction needs from the server: the flag that refuses it, and the error when no answer comes in time */
const TRANSACTIONS: Record<number, [number, number]> = {
  [XTYP_REQUEST]: [CBF_FAIL_REQUESTS, DMLERR_DATAACKTIMEOUT], [XTYP_EXECUTE]: [CBF_FAIL_EXECUTES, DMLERR_EXECACKTIMEOUT],
  [XTYP_POKE]: [CBF_FAIL_POKES, DMLERR_POKEACKTIMEOUT], [XTYP_ADVSTART]: [CBF_FAIL_ADVISES, DMLERR_ADVACKTIMEOUT], [XTYP_ADVSTOP]: [0, DMLERR_UNADVACKTIMEOUT],
};

/** The library for dynamic data exchange, between programs that use it */
export function registerDdeml(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu, exchange = () => emu.session.dde, arg = (i: number) => emu.readArg(i);
  const instance = (id: number): Instance | null => { const found = exchange().instances.get(id); return found?.emu === emu ? found : null; };
  const side = (handle: number): Side | null => { const found = exchange().sides.get(handle); return found?.instance.emu === emu ? found : null; };
  const fail = (owner: Instance | null, error: number): 0 => { if (owner) owner.lastError = error; return 0; };
  /** Data and conversations are not told which instance uses them: any of this program takes the error */
  const failAny = (error: number): 0 => { for (const own of exchange().instances.values()) if (own.emu === emu) own.lastError = error; return 0; };
  const isSelf = (a: Instance, b: Instance) => (a === b ? 1 : 0);

  const initialize = (wide: boolean) => () => { // (instance, callback, flags, 0)
    const at = arg(0), callback = arg(1), flags = arg(2), known = at && instance(memory.readU32(at));
    if (!at || !callback) return DMLERR_INVALIDPARAMETER;
    if (known) { known.flags = flags; return DMLERR_NO_ERROR; }
    if (memory.readU32(at)) return DMLERR_INVALIDPARAMETER;
    const id = exchange().handle();
    exchange().instances.set(id, {
      id, emu, thread: emu.currentThread, callback, flags, wide, lastError: 0, services: new Set(), blocked: false, passes: 0, waiting: [],
    });
    memory.writeU32(at, id);
    return DMLERR_NO_ERROR;
  };
  user32.register('DdeInitializeA', 4, initialize(false));
  user32.register('DdeInitializeW', 4, initialize(true));
  user32.register('DdeUninitialize', 1, () => {
    const own = instance(arg(0));
    if (!own) return 0;
    exchange().end(emu, own);
    return 1;
  });
  user32.register('DdeGetLastError', 1, () => {
    const own = instance(arg(0));
    if (!own) return DMLERR_DLL_NOT_INITIALIZED;
    const { lastError } = own;
    own.lastError = DMLERR_NO_ERROR;
    return lastError;
  });

  // --- Strings ---

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    user32.register(`DdeCreateStringHandle${suffix}`, 3, () => { // (instance, text, code page)
      const own = instance(arg(0));
      if (!own || !arg(1)) return fail(own, DMLERR_INVALIDPARAMETER);
      return exchange().intern(wide || arg(2) === CP_WINUNICODE ? memory.readUTF16String(arg(1)) : memory.readCString(arg(1)));
    });
    user32.register(`DdeQueryString${suffix}`, 5, () => { // (instance, string, buffer, room, code page)
      const text = exchange().text(arg(1)), buffer = arg(2), room = arg(3);
      if (text === null) return fail(instance(arg(0)), DMLERR_INVALIDPARAMETER);
      const unicode = wide || arg(4) === CP_WINUNICODE, units = unicode ? Array.from(text, char => char.charCodeAt(0)) : [...encodeMBCS(text)];
      if (!buffer) return units.length;
      if (!room) return 0;
      const shown = units.slice(0, room - 1);
      [...shown, 0].forEach((unit, i) => (unicode ? memory.writeU16(buffer + i * 2, unit) : memory.writeU8(buffer + i, unit)));
      return shown.length;
    });
  }
  user32.register('DdeKeepStringHandle', 2, () => (exchange().keep(arg(1)) ? 1 : 0));
  user32.register('DdeFreeStringHandle', 2, () => (exchange().release(arg(1)) ? 1 : 0));
  user32.register('DdeCmpStringHandles', 2, () => { // without regard to case, as the handles are
    const [a, b] = [0, 1].map(i => exchange().text(arg(i))?.toLowerCase() ?? '');
    return a === b ? 0 : a < b ? -1 : 1;
  });

  // --- Data ---

  const object = (handle: number): DataObject | null => exchange().data.get(handle) ?? null;
  user32.register('DdeCreateDataHandle', 7, () => { // (instance, data, size, offset, item, format, flags)
    const own = instance(arg(0)), from = arg(1), size = arg(2), offset = arg(3);
    if (!own) return 0;
    const bytes = new Uint8Array(size + offset);
    if (from && size) bytes.set(memory.slice(from, size), offset);
    return exchange().create(own, bytes, arg(4), arg(5), !!(arg(6) & HDATA_APPOWNED));
  });
  user32.register('DdeAddData', 4, () => { // (data, more, size, offset)
    const target = object(arg(0)), size = arg(2), offset = arg(3);
    if (!target) return failAny(DMLERR_INVALIDPARAMETER);
    const before = exchange().bytes(target), bytes = new Uint8Array(Math.max(before.length, size + offset));
    bytes.set(before);
    if (arg(1)) bytes.set(memory.slice(arg(1), size), offset);
    target.bytes = bytes;
    const at = target.places.get(emu);
    if (at !== undefined && bytes.length === before.length) memory.copyFrom(at, bytes);
    else target.places.delete(emu);
    return arg(0);
  });
  user32.register('DdeGetData', 4, () => { // (data, buffer, room, offset)
    const source = object(arg(0)), offset = arg(3);
    if (!source) return failAny(DMLERR_INVALIDPARAMETER);
    const bytes = exchange().bytes(source);
    if (!arg(1)) return bytes.length;
    const part = bytes.subarray(offset, offset + arg(2));
    memory.copyFrom(arg(1), part);
    return part.length;
  });
  user32.register('DdeAccessData', 2, () => { // (data, size)
    const source = object(arg(0));
    if (!source) return failAny(DMLERR_INVALIDPARAMETER);
    if (arg(1)) memory.writeU32(arg(1), source.bytes.length);
    let at = source.places.get(emu);
    if (at === undefined) {
      const bytes = exchange().bytes(source);
      at = emu.allocHeap(Math.max(1, bytes.length));
      memory.copyFrom(at, bytes);
      source.places.set(emu, at);
    }
    return at;
  });
  user32.register('DdeUnaccessData', 1, () => {
    const source = object(arg(0));
    if (!source) return failAny(DMLERR_INVALIDPARAMETER);
    exchange().bytes(source);
    return 1;
  });
  user32.register('DdeFreeDataHandle', 1, () => (exchange().free(arg(0)) ? 1 : failAny(DMLERR_INVALIDPARAMETER)));

  // --- Names of servers ---

  user32.register('DdeNameService', 4, () => { // (instance, name, 0, command)
    const own = instance(arg(0)), name = arg(1), command = arg(3);
    if (!own) return 0;
    if (command & DNS_FILTERON) own.flags |= APPCMD_FILTERINITS;
    if (command & DNS_FILTEROFF) own.flags &= ~APPCMD_FILTERINITS;
    if (!(command & (DNS_REGISTER | DNS_UNREGISTER))) return 1;
    const starts = !!(command & DNS_REGISTER), names = name ? [name] : starts ? [] : [...own.services];
    if (!names.length && starts) return fail(own, DMLERR_INVALIDPARAMETER);
    for (const service of names) {
      if (starts) { if (!own.services.has(service)) { exchange().keep(service); own.services.add(service); } }
      else if (!own.services.delete(service)) continue;
      const specific = exchange().intern(`${exchange().text(service)}(0x${own.id.toString(16)})`);
      for (const other of exchange().instances.values()) {
        if (other.flags & (starts ? CBF_SKIP_REGISTRATIONS : CBF_SKIP_UNREGISTRATIONS)) continue;
        exchange().tell(emu, null, other, [starts ? XTYP_REGISTER : XTYP_UNREGISTER, 0, 0, service, specific, 0, 0, isSelf(other, own)]);
      }
      if (!starts) exchange().release(service);
    }
    return 1;
  });

  // --- Conversations ---

  const open = (client: Instance, server: Instance, service: number, topic: number, list: number): Side => {
    const talk = { service, topic, open: true, advises: [] } as unknown as Conversation;
    [service, topic].forEach(name => exchange().keep(name));
    const end = (owner: Instance): Side => ({ handle: exchange().handle(), instance: owner, talk, user: 0, blocked: owner.blocked, list: 0, lastError: 0 });
    talk.client = { ...end(client), list };
    talk.server = end(server);
    for (const each of [talk.client, talk.server]) exchange().sides.set(each.handle, each);
    if (!(server.flags & CBF_SKIP_CONNECT_CONFIRMS)) exchange().tell(emu, talk.server, server, [XTYP_CONNECT_CONFIRM, 0, talk.server.handle, topic, service, 0, 0, isSelf(client, server)]);
    return talk.client;
  };
  /** Asks the servers in turn; `done` gets those that agreed, with all or only with the first */
  const connect = (own: Instance, service: number, topic: number, context: number, all: boolean, list: number, done: (made: Side[]) => number): number | undefined => {
    const made: Side[] = [], servers = [...exchange().instances.values()].filter(server => !(server.flags & (APPCMD_CLIENTONLY | CBF_FAIL_CONNECTIONS))
      && !(server === own && server.flags & CBF_FAIL_SELFCONNECTIONS) && !(server.flags & APPCMD_FILTERINITS && service && !server.services.has(service)));
    const next = (i: number): number | undefined => {
      const server = servers[i];
      if (!server || (made.length && !all)) return done(made);
      if (!exchange().instances.has(server.id)) return next(i + 1);
      const wild = !service || !topic, passed = server.emu === emu ? context : 0;
      return exchange().ask(emu, null, server, [wild ? XTYP_WILDCONNECT : XTYP_CONNECT, 0, 0, topic, service, 0, passed, isSelf(own, server)], answer => {
        if (!wild && answer) made.push(open(own, server, service, topic, list));
        const pairs = wild && answer ? object(answer) : null;
        if (answer && pairs) { // service and topic of each conversation, up to a pair of zeros
          const bytes = exchange().bytes(pairs), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
          for (let at = 0; at + SIZEOF_HSZPAIR <= bytes.length && (all || !made.length); at += SIZEOF_HSZPAIR) {
            const [name, about] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
            if (!name || !about) break;
            made.push(open(own, server, name, about, list));
          }
          exchange().passed(answer);
        }
        return next(i + 1);
      });
    };
    return next(0);
  };
  const connectOne = () => { // (instance, service, topic, context)
    const own = instance(arg(0));
    return own ? connect(own, arg(1), arg(2), arg(3), false, 0, ([made]) => made?.handle ?? fail(own, DMLERR_NO_CONV_ESTABLISHED)) : 0;
  };
  user32.register('DdeConnect', 4, connectOne);
  user32.register('DdeReconnect', 1, () => {
    const before = side(arg(0));
    if (!before || before.talk.client !== before || before.talk.open) return failAny(DMLERR_INVALIDPARAMETER);
    const { instance: own, talk } = before;
    return connect(own, talk.service, talk.topic, 0, false, before.list, ([made]) => made?.handle ?? fail(own, DMLERR_NO_CONV_ESTABLISHED));
  });
  const inList = (list: number) => [...exchange().sides.values()].filter(each => each.list === list && each.instance.emu === emu);
  user32.register('DdeConnectList', 5, () => { // (instance, service, topic, list to add to, context)
    const own = instance(arg(0)), before = arg(3), list = before || exchange().handle();
    return own ? connect(own, arg(1), arg(2), arg(4), true, list, made => (made.length || before ? list : fail(own, DMLERR_NO_CONV_ESTABLISHED))) : 0;
  });
  user32.register('DdeQueryNextServer', 2, () => { // (list, conversation before)
    const members = inList(arg(0));
    return members[arg(1) ? members.findIndex(({ handle }) => handle === arg(1)) + 1 : 0]?.handle ?? 0;
  });
  user32.register('DdeDisconnectList', 1, () => {
    const members = arg(0) ? inList(arg(0)) : [];
    for (const member of members) exchange().hangUp(emu, member);
    return members.length ? 1 : failAny(DMLERR_INVALIDPARAMETER);
  });
  user32.register('DdeDisconnect', 1, () => {
    const own = side(arg(0));
    if (!own) return failAny(DMLERR_NO_CONV_ESTABLISHED);
    exchange().hangUp(emu, own);
    return 1;
  });
  user32.register('DdeSetUserHandle', 3, () => { // (conversation, transaction, value)
    const own = side(arg(0)), transaction = arg(1) === QID_SYNC ? null : exchange().transactions.get(arg(1));
    if (!own) return failAny(DMLERR_INVALIDPARAMETER);
    if (transaction === undefined) return fail(own.instance, DMLERR_UNFOUND_QUEUE_ID);
    (transaction ?? own).user = arg(2);
    return 1;
  });
  user32.register('DdeQueryConvInfo', 3, () => { // (conversation, transaction, CONVINFO)
    const own = side(arg(0)), at = arg(2), transaction = arg(1) === QID_SYNC ? null : exchange().transactions.get(arg(1));
    if (!own || !at) return failAny(DMLERR_INVALIDPARAMETER);
    if (transaction === undefined) return fail(own.instance, DMLERR_UNFOUND_QUEUE_ID);
    const { talk } = own, partner = exchange().other(own), flag = (when: unknown, value: number) => (when ? value : 0), local = partner.instance.emu === emu;
    const status = flag(talk.open, ST_CONNECTED) | flag(!talk.open, ST_TERMINATED) | flag(talk.advises.length, ST_ADVISE) | ST_ISLOCAL
      | flag(own.blocked || own.instance.blocked, ST_BLOCKED) | flag(talk.client === own, ST_CLIENT) | flag(own.list, ST_INLIST) | flag(partner.instance === own.instance, ST_ISSELF);
    const state = !talk.open ? XST_NULL : transaction && !transaction.done ? XST_INCOMPLETE : XST_CONNECTED;
    const numbers = [
      SIZEOF_CONVINFO, transaction?.user ?? own.user, local ? partner.handle : 0, talk.service, talk.service, talk.topic, transaction?.item ?? 0,
      transaction?.format ?? 0, transaction?.type ?? 0, status, state, own.lastError, own.list, SIZEOF_CONVCONTEXT, 0, 0, own.instance.wide ? CP_WINUNICODE : CP_WINANSI,
    ], size = Math.min(memory.readU32(at) || SIZEOF_CONVINFO, SIZEOF_CONVINFO), all = new Uint8Array(SIZEOF_CONVINFO);
    all.set(new Uint8Array(Uint32Array.from(numbers).buffer));
    memory.copyFrom(at, all.subarray(0, size));
    return size;
  });

  // --- Transactions ---

  /** Commands are text: each program sees its own kind */
  const commandFor = (data: Uint8Array, from: Instance, to: Instance): Uint8Array => {
    if (from.wide === to.wide) return data;
    if (to.wide) return new Uint8Array(Uint16Array.from(decodeMBCS(data), char => char.charCodeAt(0)).buffer);
    return encodeMBCS(new TextDecoder('utf-16le').decode(data));
  };
  interface Outcome { data: number; status: number; error: number }
  /** What the client gets for the answer of a server */
  const outcomeOf = (own: Side, type: number, item: number, format: number, answer: number | null): Outcome => {
    const kind = type & XTYP_KIND | type & 3, { talk } = own;
    if (answer === null) return { data: 0, status: 0, error: talk.open ? TRANSACTIONS[kind][1] : DMLERR_NO_CONV_ESTABLISHED };
    if (kind === XTYP_REQUEST) return answer ? { data: answer, status: DDE_FACK, error: 0 } : { data: 0, status: 0, error: DMLERR_NOTPROCESSED };
    if (kind === XTYP_ADVSTOP) return { data: 1, status: DDE_FACK, error: 0 };
    if (kind === XTYP_ADVSTART) {
      if (!answer) return { data: 0, status: 0, error: DMLERR_NOTPROCESSED };
      talk.advises = talk.advises.filter(advise => advise.item !== item || advise.format !== format);
      talk.advises.push({ item, format, noData: !!(type & XTYPF_NODATA), wantsAnswer: !!(type & XTYPF_ACKREQ) });
      exchange().keep(item);
      return { data: 1, status: DDE_FACK, error: 0 };
    }
    const well = !!(answer & DDE_FACK);
    return { data: well ? 1 : 0, status: answer & 0xFFFF, error: well ? 0 : answer & DDE_FBUSY ? DMLERR_BUSY : DMLERR_NOTPROCESSED };
  };
  user32.register('DdeClientTransaction', 8, () => { // (data, size, conversation, item, format, type, timeout, result)
    const given = arg(0), size = arg(1), own = side(arg(2)), item = arg(3), format = arg(4), type = arg(5), timeout = arg(6), result = arg(7);
    const kind = type & XTYP_KIND | type & 3, rules = TRANSACTIONS[kind];
    if (!own || !rules) return failAny(DMLERR_INVALIDPARAMETER);
    const { talk, instance: client } = own, { server } = talk;
    const refuse = (error: number): 0 => { own.lastError = error; return fail(client, error); };
    if (own !== talk.client) return refuse(DMLERR_DLL_USAGE);
    if (!talk.open) return refuse(DMLERR_NO_CONV_ESTABLISHED);
    if (kind === XTYP_ADVSTOP) {
      const matches = talk.advises.filter(advise => (!item || advise.item === item) && (!format || advise.format === format));
      if (!matches.length) return refuse(DMLERR_NOTPROCESSED);
      talk.advises = talk.advises.filter(advise => !matches.includes(advise));
    }
    let data = 0;
    if (kind === XTYP_EXECUTE || kind === XTYP_POKE) {
      if (size === GIVEN_HANDLE) data = given;
      else if (given) data = exchange().create(client, memory.slice(given, size), item, format, false);
      const source = object(data);
      if (!source) return refuse(DMLERR_INVALIDPARAMETER);
      if (kind === XTYP_EXECUTE && client.wide !== server.instance.wide) {
        const converted = exchange().create(client, commandFor(exchange().bytes(source), client, server.instance), 0, 0, false);
        exchange().passed(data);
        data = converted;
      }
    }
    const refused = !!(server.instance.flags & rules[0]), call = [kind, kind === XTYP_EXECUTE ? 0 : format, server.handle, talk.topic, kind === XTYP_EXECUTE ? 0 : item, data, 0, 0];
    const finish = (answer: number | null): Outcome => {
      if (data) exchange().passed(data);
      return outcomeOf(own, type, item, format, refused ? 0 : answer);
    };
    const isBlock = (answer: number | null) => answer !== null && answer >>> 0 === CBR_BLOCK;

    if (timeout >>> 0 === TIMEOUT_ASYNC) {
      const id = exchange().handle(), transaction = { side: own, type, item, format, user: 0, done: false, data: 0, status: 0, error: 0 };
      exchange().transactions.set(id, transaction);
      if (result) memory.writeU32(result, id);
      const complete = (answer: number | null): void => {
        if (isBlock(answer)) { server.blocked = true; exchange().tell(emu, server, server.instance, call, complete); return; }
        const { data: received, status, error } = finish(answer);
        if (!exchange().transactions.has(id)) { if (kind === XTYP_REQUEST && received) exchange().passed(received); return; } // abandoned
        Object.assign(transaction, { done: true, data: received, status, error });
        own.lastError = error;
        exchange().tell(client.emu, own, client, [XTYP_XACT_COMPLETE, format, own.handle, talk.topic, item, received, id, status], () => {
          exchange().transactions.delete(id);
          if (kind === XTYP_REQUEST && received) exchange().passed(received);
        });
      };
      if (refused) setTimeout(() => complete(0), 0); else exchange().tell(emu, server, server.instance, call, complete);
      return 1;
    }
    const answered = (answer: number | null): number | undefined => {
      if (isBlock(answer)) { server.blocked = true; return exchange().ask(emu, server, server.instance, call, answered, timeout); }
      const { data: received, status, error } = finish(answer);
      if (result) memory.writeU32(result, status);
      own.lastError = error;
      if (error) fail(client, error);
      return received;
    };
    return refused ? answered(0) : exchange().ask(emu, server, server.instance, call, answered, timeout);
  });
  user32.register('DdeAbandonTransaction', 3, () => { // (instance, conversation or all, transaction or all)
    const own = instance(arg(0)), conversation = arg(1), id = arg(2);
    if (!own) return 0;
    const chosen = [...exchange().transactions].filter(([number, { side: owner }]) =>
      owner.instance === own && (!conversation || owner.handle === conversation) && (!id || number === id));
    if (id && !chosen.length) return fail(own, DMLERR_UNFOUND_QUEUE_ID);
    for (const [number] of chosen) exchange().transactions.delete(number);
    return 1;
  });
  user32.register('DdePostAdvise', 3, () => { // (instance, topic or all, item or all)
    const own = instance(arg(0)), topic = arg(1), item = arg(2);
    if (!own) return 0;
    const links = [...exchange().sides.values()].filter(({ instance: server, talk }) => server === own && talk.open && (!topic || talk.topic === topic))
      .filter(server => server.talk.server === server).flatMap(server => server.talk.advises.filter(advise => !item || advise.item === item).map(advise => ({ server, advise })));
    const next = (i: number): number | undefined => {
      if (i >= links.length) return 1;
      const { server, advise } = links[i], { talk } = server, { client } = talk;
      const pass = (data: number) => exchange().tell(emu, client, client.instance, [XTYP_ADVDATA, advise.format, client.handle, talk.topic, advise.item, data, 0, 0], () => { if (data) exchange().passed(data); });
      if (!talk.open) return next(i + 1);
      if (advise.noData) { pass(0); return next(i + 1); }
      return exchange().ask(emu, server, own, [XTYP_ADVREQ, advise.format, server.handle, talk.topic, advise.item, 0, links.length - i - 1, 0], data => {
        if (data) pass(data);
        return next(i + 1);
      });
    };
    return next(0);
  });
  user32.register('DdeEnableCallback', 3, () => { // (instance, conversation or all, command)
    const own = instance(arg(0)), conversation = arg(1) ? side(arg(1)) : null, command = arg(2), target = conversation ?? own;
    if (!own || !target || (arg(1) && !conversation)) return fail(own, DMLERR_INVALIDPARAMETER);
    const waits = () => own.waiting.some(entry => !conversation || entry.side === conversation);
    if (command === EC_QUERYWAITING) return waits() ? 1 : 0;
    const chosen = conversation ? [conversation] : [...exchange().sides.values()].filter(each => each.instance === own);
    if (command === EC_DISABLE) {
      if (!conversation) own.blocked = true;
      for (const each of chosen) each.blocked = true;
    } else if (command === EC_ENABLEALL) {
      if (!conversation) own.blocked = false;
      for (const each of chosen) each.blocked = false;
      exchange().resume(own, conversation);
    } else if (command === EC_ENABLEONE) {
      if (waits()) exchange().resume(own, conversation, 1); else own.passes = 1;
    } else return fail(own, DMLERR_INVALIDPARAMETER);
    return 1;
  });

  // There is one user with all rights
  user32.register('DdeImpersonateClient', 1, () => (side(arg(0)) ? 1 : 0));
  user32.register('DdeSetQualityOfService', 3, () => 1);
  user32.register('ImpersonateDdeClientWindow', 2, () => 1);

  // --- Parameters of the messages ---

  const WM_DDE_ADVISE = 0x3E2, WM_DDE_ACK = 0x3E4, WM_DDE_DATA = 0x3E5, WM_DDE_POKE = 0x3E7, WM_DDE_EXECUTE = 0x3E8;
  const inBlock = (message: number) => message === WM_DDE_ADVISE || message === WM_DDE_ACK || message === WM_DDE_DATA || message === WM_DDE_POKE;
  const pack = (message: number, low: number, high: number): number => {
    if (message === WM_DDE_EXECUTE) return high;
    if (!inBlock(message)) return (low & 0xFFFF | high << 16) >>> 0;
    const block = emu.allocHeap(8);
    memory.writeU32(block, low);
    memory.writeU32(block + 4, high);
    return block;
  };
  const release = (message: number, value: number) => { if (inBlock(message)) emu.heapAllocSizes.delete(value); };
  user32.register('PackDDElParam', 3, () => pack(arg(0), arg(1), arg(2)));
  user32.register('UnpackDDElParam', 4, () => { // (message, packed, low, high)
    const message = arg(0), value = arg(1);
    if (inBlock(message) && !value) return 0;
    const parts = message === WM_DDE_EXECUTE ? [0, value] : inBlock(message) ? [memory.readU32(value), memory.readU32(value + 4)] : [value & 0xFFFF, value >>> 16];
    parts.forEach((part, i) => { if (arg(2 + i)) memory.writeU32(arg(2 + i), part); });
    return 1;
  });
  user32.register('FreeDDElParam', 2, () => { release(arg(0), arg(1)); return 1; });
  user32.register('ReuseDDElParam', 5, () => { // (packed, message it came with, new message, low, high)
    release(arg(1), arg(0));
    return pack(arg(2), arg(3), arg(4));
  });
}
