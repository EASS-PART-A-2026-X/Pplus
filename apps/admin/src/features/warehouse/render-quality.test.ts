import { describe, expect, it } from 'vitest';
import { isSoftwareRenderer, mapPixelRatio, rendererName } from './render-quality';

const UNMASKED = 0x9246;
const RENDERER = 0x1f01;

/** A WebGL context that answers only what the detection asks for. */
function gl(opts: { unmasked?: string; masked?: string; ext?: boolean; throws?: boolean }) {
  return {
    RENDERER,
    getExtension: (name: string) =>
      name === 'WEBGL_debug_renderer_info' && opts.ext !== false ? { UNMASKED_RENDERER_WEBGL: UNMASKED } : null,
    getParameter: (p: number) => {
      if (opts.throws) throw new Error('context lost');
      if (p === UNMASKED) return opts.unmasked ?? null;
      if (p === RENDERER) return opts.masked ?? 'WebKit WebGL';
      return null;
    },
  } as unknown as WebGLRenderingContext;
}

describe('isSoftwareRenderer', () => {
  it.each([
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'Google SwiftShader',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Mesa softpipe',
  ])('treats %s as software', (name) => {
    expect(isSoftwareRenderer(gl({ unmasked: name }))).toBe(true);
  });

  it.each([
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Apple M2',
    'Mali-G710',
  ])('treats %s as a GPU', (name) => {
    expect(isSoftwareRenderer(gl({ unmasked: name }))).toBe(false);
  });

  it('falls back to the plain RENDERER string when the unmasked one is unavailable', () => {
    expect(isSoftwareRenderer(gl({ ext: false, masked: 'Google SwiftShader' }))).toBe(true);
    expect(rendererName(gl({ ext: false, masked: 'WebKit WebGL' }))).toBe('WebKit WebGL');
  });

  it('keeps the full look when it cannot tell', () => {
    expect(isSoftwareRenderer(null)).toBe(false);
    expect(isSoftwareRenderer(undefined)).toBe(false);
    expect(isSoftwareRenderer({} as WebGLRenderingContext)).toBe(false);
    expect(isSoftwareRenderer(gl({ throws: true }))).toBe(false);
  });
});

describe('mapPixelRatio', () => {
  it('renders 1.5×–2× on a GPU', () => {
    expect(mapPixelRatio(1, false)).toBe(1.5);
    expect(mapPixelRatio(2, false)).toBe(2);
    expect(mapPixelRatio(3, false)).toBe(2);
    expect(mapPixelRatio(0, false)).toBe(1.5);
  });

  it('renders at no more than 1× in lite mode', () => {
    expect(mapPixelRatio(1, true)).toBe(1);
    expect(mapPixelRatio(2, true)).toBe(1);
    expect(mapPixelRatio(0.8, true)).toBe(0.8);
    expect(mapPixelRatio(0, true)).toBe(1);
  });
});
