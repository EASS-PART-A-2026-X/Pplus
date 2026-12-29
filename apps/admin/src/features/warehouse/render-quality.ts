/*
 * Render quality for the 3D map. A machine without a usable GPU runs WebGL on the CPU (Chrome's
 * SwiftShader, Mesa's llvmpipe, Windows' basic render driver). There, soft shadows and the
 * above-screen pixel density cost several times more than they are worth, so the map drops to a
 * lite mode: the screen's own density and no shadows. Machines with a GPU keep the full look.
 */

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software ?(rasterizer|renderer)|microsoft basic render/i;

/** The GPU name WebGL reports, unmasked where the browser allows it; '' when it reports none. */
export function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined): string {
  if (!gl || typeof gl.getParameter !== 'function') return '';
  try {
    const info = gl.getExtension?.('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    return typeof name === 'string' ? name : '';
  } catch {
    return '';
  }
}

/** True when WebGL is drawn on the CPU rather than a GPU. Unknown renderers count as GPUs. */
export function isSoftwareRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined): boolean {
  return SOFTWARE_RENDERER.test(rendererName(gl));
}

/** Pixel ratio for the map's canvas: the screen's own density in lite mode, else 1.5×–2×. */
export function mapPixelRatio(devicePixelRatio: number, lite: boolean): number {
  const dpr = devicePixelRatio || 1;
  return lite ? Math.min(dpr, 1) : Math.min(Math.max(dpr, 1.5), 2);
}
