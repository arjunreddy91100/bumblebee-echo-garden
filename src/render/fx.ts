import { Material, Vector3 } from 'three';

/** Uniforms shared by every swaying plant material. */
export const WIND = {
  uTime: { value: 0 },
  /** The bee's position: nearby plants lean away from its wake. */
  uBee: { value: new Vector3(0, -999, 0) },
};

/**
 * Inject wind sway + "bee wake" into a stock material's vertex shader.
 * Plants are authored with y=0 at the root, so displacement grows with height.
 * Only valid for meshes at the identity transform (instances carry the world matrix).
 */
export function addSway<T extends Material>(mat: T, amount: number, push: number): T {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = WIND.uTime;
    shader.uniforms.uBee = WIND.uBee;
    shader.uniforms.uSwayAmt = { value: amount };
    shader.uniforms.uPush = { value: push };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uTime;\nuniform vec3 uBee;\nuniform float uSwayAmt;\nuniform float uPush;',
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
          float swayScale = length( instanceMatrix[1].xyz );
        #else
          float swayScale = 1.0;
        #endif
        {
          float hgt = max( position.y, 0.0 );
          float ph = uTime * 1.4 + mvPosition.x * 0.06 + mvPosition.z * 0.08;
          vec2 sway = vec2( sin( ph ) + 0.5 * sin( ph * 2.3 + 1.7 ), cos( ph * 0.8 ) + 0.4 * sin( ph * 1.9 ) );
          sway *= uSwayAmt * hgt * hgt * swayScale;
          vec2 away = mvPosition.xz - uBee.xz;
          float wake = smoothstep( 11.0, 1.5, length( away ) ) * smoothstep( 16.0, 3.0, abs( mvPosition.y - uBee.y ) );
          sway += normalize( away + vec2( 0.0001 ) ) * wake * uPush * hgt * swayScale;
          mvPosition.xz += sway;
        }
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  mat.customProgramCacheKey = () => `sway:${amount}:${push}`;
  return mat;
}
