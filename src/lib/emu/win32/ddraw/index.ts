import type { Emulator } from '../../emulator';
import { ComClass, Identity } from '../com-class';
import { createDirect3D } from '../d3d';
import { TEXTURE_ARGS, textureMethods } from '../d3d/texture';
import { DDERR_INVALIDPARAMS, DDRAW_VERSIONS, DD_OK, E_NOINTERFACE } from './constants';
import { addressOf, type Clipper, type Context, type DirectDraw, type Palette, type Surface, type View } from './context';
import { SurfaceFactory, directDrawArgs, directDrawMethods, queryDirectDraw } from './directdraw';
import { Display } from './display';
import { CLIPPER_ARGS, PALETTE_ARGS, clipperMethods, paletteMethods } from './palette-clipper';
import { SURFACE_ARGS, presentSurface, surfaceMethods } from './surface';

const DRIVER_NAME = 'display', DRIVER_DESCRIPTION = 'Primary Display Driver';

/** IDirectDraw differs from its successors in a method's arguments, so it needs a class of its own */
class DirectDrawClasses extends ComClass<View<DirectDraw>> {
  constructor(emu: Emulator, private readonly first: ComClass<View<DirectDraw>>, methods: ReturnType<typeof directDrawMethods>) {
    super(emu, 'IDirectDraw7', directDrawArgs(7), methods);
  }
  override create(view: View<DirectDraw>): number { return view.version === 1 ? this.first.create(view) : super.create(view); }
  override get(address: number): View<DirectDraw> | undefined { return this.first.get(address) ?? super.get(address); }
}

export interface DirectDrawParts { ctx: Context; factory: SurfaceFactory }

const parts = new WeakMap<Emulator, DirectDrawParts>();

/** The one DirectDraw of a process, for the other parts of DirectX that draw on its surfaces */
export function directDrawOf(emu: Emulator): DirectDrawParts {
  let found = parts.get(emu);
  if (!found) parts.set(emu, found = createParts(emu));
  return found;
}

function createParts(emu: Emulator): DirectDrawParts {
  const lazy = (): Context => ctx;
  const ddMethods = directDrawMethods(lazy, () => factory);
  const paletteChanged = (palette: Palette): void => {
    for (const { primary } of ctx.objects) if (primary && ctx.palettes.get(primary.palette) === palette) presentSurface(ctx, primary);
  };
  let direct3dOf: Context['direct3dOf'] | null = null;
  const ctx: Context = {
    emu, display: new Display(emu), objects: new Set(),
    directDraws: new DirectDrawClasses(emu, new ComClass(emu, 'IDirectDraw', directDrawArgs(1), ddMethods), ddMethods),
    surfaces: new ComClass<View<Surface>>(emu, 'IDirectDrawSurface7', SURFACE_ARGS, surfaceMethods(lazy, s => factory.destroy(s))),
    textures: new ComClass<Surface>(emu, 'IDirect3DTexture2', TEXTURE_ARGS, textureMethods(lazy, s => factory.destroy(s))),
    direct3dOf: object => (direct3dOf ??= createDirect3D(ctx, owner => queryDirectDraw(ctx, owner, 1)))(object),
    palettes: new ComClass<Palette>(emu, 'IDirectDrawPalette', PALETTE_ARGS, paletteMethods(lazy, paletteChanged)),
    clippers: new ComClass<Clipper>(emu, 'IDirectDrawClipper', CLIPPER_ARGS, clipperMethods(lazy)),
  };
  const factory = new SurfaceFactory(ctx);
  return { ctx, factory };
}

export function registerDdraw(emu: Emulator): void {
  const ddraw = emu.registerDll('DDRAW.DLL');
  const context = (): Context => directDrawOf(emu).ctx;

  const create = (out: number, version: number): number => {
    if (!out) return DDERR_INVALIDPARAMS;
    const object: DirectDraw = { identity: new Identity(), primary: null };
    context().objects.add(object);
    emu.memory.writeU32(out, addressOf(context().directDraws, object, version));
    return DD_OK;
  };
  ddraw.register('DirectDrawCreate', 3, () => create(emu.readArg(1), 1)); // (guid, out, outer)
  ddraw.register('DirectDrawCreateEx', 4, () => { // (guid, out, iid, outer)
    const version = DDRAW_VERSIONS[emu.memory.readU32(emu.readArg(2))];
    return version ? create(emu.readArg(1), version) : E_NOINTERFACE;
  });
  ddraw.register('DirectDrawCreateClipper', 3, () => { // (flags, out, outer)
    emu.memory.writeU32(emu.readArg(1), context().clippers.create({ hwnd: 0, rects: null, references: 1 }));
    return DD_OK;
  });

  const enumerate = (wide: boolean, extended: boolean) => (): number => { // (callback, context[, flags])
    const callback = emu.readArg(0), userContext = emu.readArg(1);
    if (!callback) return DDERR_INVALIDPARAMS;
    const [description, name] = [DRIVER_DESCRIPTION, DRIVER_NAME].map(text => {
      const address = emu.allocHeap((text.length + 1) * 2);
      if (wide) emu.memory.writeUTF16String(address, text); else emu.memory.writeCString(address, text);
      return address;
    });
    emu.callCallback(callback, [0, description, name, userContext, ...(extended ? [0] : [])]);
    return DD_OK;
  };
  ddraw.register('DirectDrawEnumerateA', 2, enumerate(false, false));
  ddraw.register('DirectDrawEnumerateW', 2, enumerate(true, false));
  ddraw.register('DirectDrawEnumerateExA', 3, enumerate(false, true));
  ddraw.register('DirectDrawEnumerateExW', 3, enumerate(true, true));
}
