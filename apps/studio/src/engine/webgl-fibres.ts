import { clamp, lerp, smoothstep } from "./splines";
import { cameraDollyZSpline, type TimelineFrameState } from "./timeline";

export interface StageDebugHandle {
  webgl2: boolean;
  shadersOk: boolean;
  shaderError: string | null;
  fboFormat: "RGBA16F" | "RGBA8" | "none";
  tau: number;
  sSm: number;
  width: number;
  height: number;
  dpr: number;
  drawCalls: number;
  frames: number;
}

declare global {
  interface Window {
    __REDLINEVM_STAGE__?: StageDebugHandle;
  }
}

const SEGMENTS = 96;
const VERTS_PER_RIBBON = (SEGMENTS + 1) * 2;

const HERO_STRANDS = 420;
const BRUSH_STRANDS = 460;
const BEAM_STRANDS = 250;
const IRIS_STRANDS = 720;
const WALL_BEADS = 300;
const BOKEH_DISCS = 30;

// Deterministic PRNG for zero-flicker repeatable strand seeds
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStrandSeeds(count: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const data = new Float32Array(count * 8);
  for (let i = 0; i < count; i++) {
    const o = i * 8;
    data[o + 0] = rand();
    data[o + 1] = rand();
    data[o + 2] = rand();
    data[o + 3] = rand();
    data[o + 4] = rand();
    data[o + 5] = rand();
    data[o + 6] = rand();
    data[o + 7] = rand();
  }
  return data;
}

function makeBeadSeeds(count: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o + 0] = rand();
    data[o + 1] = rand();
    data[o + 2] = rand();
    data[o + 3] = rand();
  }
  return data;
}

const SHARED_GLSL_HELPERS = /* glsl */ `
const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;

vec3 toLinear(vec3 c) {
  return c * c;
}

// Colours in sRGB then squared to linear
vec3 fibrePalette(float t, float hot) {
  vec3 cDeep = toLinear(vec3(0.647, 0.431, 0.212));   // #a56e36
  vec3 cGold = toLinear(vec3(0.906, 0.741, 0.392));   // #e7bd64
  vec3 cHi   = toLinear(vec3(0.969, 0.902, 0.769));   // #f7e6c4
  vec3 body = mix(cDeep, cGold, smoothstep(0.0, 0.72, t));
  return mix(body, cHi, smoothstep(0.55, 1.0, hot));
}

vec4 projectCam(vec3 worldPos, vec2 aspectScale, float camZ, float camYaw, float zOffset) {
  float cy = cos(camYaw);
  float sy = sin(camYaw);
  vec3 p = worldPos;
  p.x = worldPos.x * cy - worldPos.z * sy;
  p.z = worldPos.x * sy + worldPos.z * cy;
  p.z += zOffset;
  // Perspective camera at z = camZ, vertical FOV 30 deg, mirrored X so fans point left
  float dz = max(0.15, camZ - p.z);
  float f = 1.0 / tan(radians(15.0)); // cot(FOV/2)
  vec2 ndc = vec2(-p.x * f / aspectScale.x, p.y * f / aspectScale.y) / dz;
  // Map depth to clip space conservatively without near-plane popping
  return vec4(ndc, dz, 1.0);
}

// 16-point looping Catmull-Rom curve for Moment 10 braided tube rush
vec3 crPoint(int idx) {
  int i = idx & 15;
  if (i == 0)  return vec3( 0.00,  0.00,  0.00);
  if (i == 1)  return vec3( 0.34,  0.22,  0.18);
  if (i == 2)  return vec3( 0.62,  0.08,  0.42);
  if (i == 3)  return vec3( 0.48, -0.26,  0.56);
  if (i == 4)  return vec3( 0.14, -0.34,  0.34);
  if (i == 5)  return vec3(-0.22, -0.18,  0.14);
  if (i == 6)  return vec3(-0.56,  0.06, -0.10);
  if (i == 7)  return vec3(-0.62,  0.28, -0.34);
  if (i == 8)  return vec3(-0.28,  0.36, -0.52);
  if (i == 9)  return vec3( 0.12,  0.20, -0.44);
  if (i == 10) return vec3( 0.44, -0.04, -0.26);
  if (i == 11) return vec3( 0.54, -0.28, -0.08);
  if (i == 12) return vec3( 0.24, -0.38,  0.08);
  if (i == 13) return vec3(-0.14, -0.26,  0.20);
  if (i == 14) return vec3(-0.36, -0.04,  0.12);
  return vec3(-0.18,  0.12, -0.02);
}

vec3 evalCatmullRom(float u) {
  float t = fract(u) * 16.0;
  int i = int(floor(t));
  float f = fract(t);
  float f2 = f * f;
  float f3 = f2 * f;
  vec3 p0 = crPoint(i - 1);
  vec3 p1 = crPoint(i);
  vec3 p2 = crPoint(i + 1);
  vec3 p3 = crPoint(i + 2);
  return 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * f +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * f2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * f3
  );
}
`;

// Unified instanced ribbon vertex shader (handles Hero fan, Brush fan, Stem, Beam/Hourglass/Tube, Radial Iris)
const RIBBON_VERT = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec4 aSeed0;
layout(location = 1) in vec4 aSeed1;

uniform int uMode; // 0=heroFan, 1=stem, 2=brushFan, 3=beamHourglassTube, 4=radialIris
uniform float uTime;
uniform float uTau;
uniform vec2 uResolution;
uniform float uCamZ;
uniform float uCamYaw;
uniform float uCamZOffset;
uniform float uFocus;
uniform float uDof;
uniform float uAlpha;
uniform float uDensity;
uniform float uGrow;
uniform float uPortrait;
uniform float uStrandCount;
uniform float uWallSettle;
uniform float uCurtainThin;
uniform float uBrushDroop;
uniform float uBrushSpread;
uniform vec2 uBrushOrigin;
uniform float uBeamHorn;
uniform float uBeamRoll;
uniform float uHourglassMix;
uniform float uHourglassTwist;
uniform float uHourglassRadius;
uniform float uTubeCollapse;
uniform float uLoopMix;
uniform float uLoopScale;
uniform float uLoopZ;
uniform float uIrisInner;
uniform float uIrisOuter;
uniform float uIrisTilt;
uniform float uIrisY;

out float vSide;
out float vS;
out float vAlpha;
out float vHot;
out float vBodyT;

${SHARED_GLSL_HELPERS}

// 20-step arc-length fan integration per spec
vec3 integrateFan(float sTarget, vec3 origin, float len, float spread, float droop, float waveAmp, float freq, float phase, float speed, float azim, float curlAmt, float isHero) {
  float steps = 20.0;
  float ds = (sTarget * len) / steps;
  vec3 pos = origin;
  float baseAngle = (aSeed0.x - 0.5) * 2.0 * spread;
  float earlyBend = (aSeed0.y - 0.5) * 0.55;
  float curl = (aSeed1.x - 0.5) * curlAmt;
  float az = (aSeed0.z - 0.5) * azim;
  float angle = baseAngle * 0.35 + earlyBend * 0.25;
  for (int k = 0; k < 20; k++) {
    float frac = float(k) / steps;
    float s = frac * sTarget;
    float wave = sin(s * freq + phase - uTime * speed * 1.4) * waveAmp * (0.25 + 0.75 * frac);
    float targetA = baseAngle * (0.4 + 0.75 * frac) + earlyBend * smoothstep(0.0, 0.35, frac);
    float gravity = -droop * pow(frac, 1.35);
    angle = max(-1.62, targetA + gravity + wave + curl * frac * frac);
    float dz = sin(az) * 0.55 * (0.2 + 0.8 * frac);
    float planar = sqrt(max(0.1, 1.0 - dz * dz));
    pos.x += cos(angle) * planar * ds;
    pos.y += sin(angle) * planar * ds;
    pos.z += dz * ds;
    if (isHero > 0.5 && uWallSettle > 0.0) {
      float raggedX = 0.47 + (aSeed1.y - 0.5) * 0.035;
      pos.x = mix(pos.x, min(pos.x, raggedX + frac * 0.24), uWallSettle * 0.42 * smoothstep(0.45, 0.9, s));
    }
  }
  return pos;
}

vec3 evalRibbonPoint(float s, out float outHot, out float outBodyT, out float outAlphaMod) {
  outHot = 0.0;
  outBodyT = s;
  outAlphaMod = 1.0;
  float lenScale = mix(1.0, 1.5, uPortrait);
  float sprScale = mix(1.0, 0.85, uPortrait);
  float yShift = mix(0.0, 0.36, uPortrait);

  if (uMode == 0) {
    // Hero Fan (right origin -> pointing left in mirrored X camera)
    float driftX = uCurtainThin * 0.58;
    vec3 origin = vec3(-1.32 - driftX, 0.04 + yShift + (aSeed0.w - 0.5) * 0.16, (aSeed1.z - 0.5) * 0.55);
    float waveAmp = mix(0.06, 0.22, smoothstep(3.2, 4.4, uTau));
    float freq = 3.2 + aSeed1.w * 2.4;
    float phase = aSeed0.w * TWO_PI + aSeed1.x * 3.0;
    float speed = 0.45 + aSeed1.y * 0.55;
    float len = (1.92 + aSeed1.w * 0.52) * uGrow * lenScale;
    float spread = (0.62 + 0.14 * uCurtainThin) * sprScale;
    vec3 p = integrateFan(s, origin, len, spread, 0.18 + 0.08 * aSeed0.y, waveAmp, freq, phase, speed, 0.95, 0.28, 1.0);
    // Dim left side to 30% when ragged wall settles over intro 1.9..3.0s
    float dimLeft = mix(1.0, mix(1.0, 0.30, smoothstep(0.42, 0.85, s)), uWallSettle);
    float wallGlow = smoothstep(0.44, 0.48, p.x) * (1.0 - smoothstep(0.48, 0.56, p.x)) * uWallSettle;
    float strandKeep = step(aSeed1.z, uDensity);
    float curtainKeep = mix(1.0, step(0.42, aSeed0.w), uCurtainThin);
    outBodyT = 1.0 - s * 0.85;
    outHot = clamp(wallGlow * 1.15 + smoothstep(0.0, 0.18, 1.0 - s) * 0.55, 0.0, 1.0);
    outAlphaMod = dimLeft * strandKeep * curtainKeep * (0.42 + 0.58 * aSeed0.w);
    return p;
  }

  if (uMode == 1) {
    // Bright stem line growing from right edge to wall node (x = 0.545 + 0.06)
    float startX = -1.35;
    float endX = -0.605;
    float x = mix(startX, mix(startX, endX, uGrow), s);
    float jitter = (aSeed0.x - 0.5) * 0.018;
    float wave = sin(s * 6.0 - uTime * 2.0 + aSeed0.y * TWO_PI) * 0.008;
    outHot = smoothstep(0.6, 1.0, s) * 0.9 + 0.45;
    outBodyT = 0.8 + 0.2 * s;
    outAlphaMod = 1.0 - 0.25 * (1.0 - s);
    return vec3(x, jitter + wave + yShift, (aSeed0.z - 0.5) * 0.04);
  }

  if (uMode == 2) {
    // 460-strand Brush Fan splitting past wall node with trumpet neck & droop
    vec3 origin = vec3(-uBrushOrigin.x, uBrushOrigin.y + yShift * 0.8, 0.0);
    // Trumpet neck opening
    float neckSpread = (0.28 + 0.95 * smoothstep(0.0, 0.28, s)) * uBrushSpread * sprScale;
    float len = (1.65 + aSeed1.w * 0.45) * uGrow * lenScale;
    float freq = 3.0 + aSeed1.x * 2.2;
    float phase = aSeed0.w * TWO_PI;
    vec3 p = integrateFan(s, origin, len, 0.62 * neckSpread, uBrushDroop, 0.08, freq, phase, 0.55 + aSeed1.y * 0.4, 0.72, 0.24, 0.0);
    // Add clean trumpet offset at neck
    float trumpet = pow(max(0.0, s), 1.8) * 0.22 * uBrushSpread * (aSeed0.x - 0.5);
    p.y += trumpet * 0.45;
    outBodyT = 1.0 - s * 0.78;
    outHot = clamp(smoothstep(0.22, 0.0, s) * 0.95 + smoothstep(0.7, 1.0, aSeed0.w) * 0.22, 0.0, 1.0);
    outAlphaMod = 0.36 + 0.64 * aSeed0.w;
    return p;
  }

  if (uMode == 3) {
    // 250-strand Beam -> Horn -> Ruled Hourglass -> Braided Tube -> 16-pt Catmull-Rom Path
    float idx = aSeed0.x * uStrandCount;
    // 72 evenly ordered angles for hourglass ruled surface
    float angle72 = (floor(mod(idx, 72.0)) / 72.0) * TWO_PI;
    float jitterA = (aSeed0.y - 0.5) * 0.035;
    float theta = mix(aSeed0.y * TWO_PI, angle72 + jitterA, uHourglassMix);

    // Stage A: Horn / Beam
    float hornR = mix(0.04, mix(0.40, 0.09, smoothstep(0.45, 1.0, s)), smoothstep(0.0, 0.55, s)) * uBeamHorn;
    float beamLen = 2.65;
    vec3 pBeam = vec3(
      mix(-1.12, 1.53, s),
      cos(theta) * hornR,
      sin(theta) * hornR
    );
    // Apply beam roll
    float cr = cos(uBeamRoll);
    float sr = sin(uBeamRoll);
    vec3 pBeamRot = vec3(
      pBeam.x * cr - pBeam.y * sr,
      pBeam.x * sr + pBeam.y * cr,
      pBeam.z
    );

    // Stage B: Ruled Hourglass (twist 0.6 -> 2.75 rad, ring radius 1.0 -> 1.35 -> collapses to 0.03)
    float ringR = mix(uHourglassRadius, 0.03, uTubeCollapse) * mix(1.0, 0.65, uPortrait);
    float zA = -0.95;
    float zB = 0.95;
    vec3 endA = vec3(cos(theta) * ringR, sin(theta) * ringR, zA);
    vec3 endB = vec3(cos(theta + uHourglassTwist) * ringR, sin(theta + uHourglassTwist) * ringR, zB);
    vec3 pHourglass = mix(endA, endB, s);
    // Slight rotation so ruled waist reads clearly in 3D
    float hRotY = 0.42 + uTime * 0.08;
    float chy = cos(hRotY);
    float shy = sin(hRotY);
    vec3 pHourRot = vec3(
      pHourglass.x * chy - pHourglass.z * shy,
      pHourglass.y + yShift * 0.5,
      pHourglass.x * shy + pHourglass.z * chy
    );

    // Stage C: 16-point looping Catmull-Rom path with satin braid shading
    float pathU = s + aSeed1.z * 0.14 + uTime * 0.04;
    vec3 center = evalCatmullRom(pathU) * uLoopScale * mix(1.0, 0.65, uPortrait);
    vec3 nextP = evalCatmullRom(pathU + 0.01) * uLoopScale * mix(1.0, 0.65, uPortrait);
    vec3 tang = normalize(nextP - center + vec3(1e-5));
    vec3 upRef = abs(tang.y) > 0.85 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 bN = normalize(cross(tang, upRef));
    vec3 bB = cross(tang, bN);
    float ph = theta + s * 10.0 + uTime * 0.45;
    float tubeR = (0.045 + 0.095 * aSeed0.z) * uLoopScale * mix(1.0, 0.65, uPortrait);
    vec3 pLoop = center + (cos(ph) * bN + sin(ph) * bB) * tubeR + vec3(0.0, yShift * 0.35, uLoopZ);

    vec3 p = mix(pBeamRot, pHourRot, uHourglassMix);
    p = mix(p, pLoop, uLoopMix);

    // Satin shading for looping tube: rim = |cos(ph)|^2, centre 1.5x -> edge 0.12x
    float rim = pow(abs(cos(ph)), 2.0);
    float satinMod = mix(1.5, 0.12, rim);
    outBodyT = mix(1.0 - abs(s - 0.5) * 1.4, 0.45 + 0.55 * (1.0 - rim), uLoopMix);
    outHot = mix(smoothstep(0.18, 0.0, abs(s - 0.5)) * 0.85, (1.0 - rim) * 0.9, uLoopMix);
    outAlphaMod = mix(0.45 + 0.55 * aSeed0.w, satinMod * 0.72, uLoopMix);
    return p;
  }

  // uMode == 4: 720-strand Radial Iris on shallow cone framing the rising Workbench
  float ang = (aSeed0.x + (aSeed0.y - 0.5) * 0.008) * TWO_PI;
  float rJitter = 0.88 + 0.24 * aSeed0.z;
  float r = mix(uIrisInner, uIrisOuter * rJitter, s) * mix(1.0, 0.65, uPortrait);
  float coneZ = -pow(s, 1.15) * 0.55;
  float shimmer = sin(s * 8.0 - uTime * 1.3 + aSeed0.w * TWO_PI) * 0.015 * s;
  vec3 rawIris = vec3(cos(ang) * r, sin(ang) * r + shimmer, coneZ);
  // Tilt cone forward/back by uIrisTilt around X axis
  float ct = cos(uIrisTilt);
  float st = sin(uIrisTilt);
  vec3 tilted = vec3(
    rawIris.x,
    rawIris.y * ct - rawIris.z * st + uIrisY + yShift * 0.4,
    rawIris.y * st + rawIris.z * ct
  );
  outBodyT = 1.0 - s * 0.85;
  outHot = clamp(smoothstep(0.28, 0.0, s) * 1.0 + smoothstep(0.85, 1.0, aSeed1.x) * 0.25, 0.0, 1.0);
  outAlphaMod = (0.34 + 0.66 * aSeed0.w) * (1.0 - 0.35 * s);
  return tilted;
}

void main() {
  int vid = gl_VertexID;
  int segIdx = vid >> 1;
  float side = (vid & 1) == 0 ? -1.0 : 1.0;
  float s = float(segIdx) / ${SEGMENTS}.0;
  float sNext = min(1.0, s + 1.0 / ${SEGMENTS}.0);
  float sPrev = max(0.0, s - 1.0 / ${SEGMENTS}.0);

  float hot, bodyT, alphaMod;
  vec3 p = evalRibbonPoint(s, hot, bodyT, alphaMod);
  float dummyH, dummyB, dummyA;
  vec3 pPrev = evalRibbonPoint(sPrev, dummyH, dummyB, dummyA);
  vec3 pNext = evalRibbonPoint(sNext, dummyH, dummyB, dummyA);

  vec4 cCur = projectCam(p, vec2(uResolution.x / max(1.0, uResolution.y), 1.0), uCamZ, uCamYaw, uCamZOffset);
  vec4 cPrev = projectCam(pPrev, vec2(uResolution.x / max(1.0, uResolution.y), 1.0), uCamZ, uCamYaw, uCamZOffset);
  vec4 cNext = projectCam(pNext, vec2(uResolution.x / max(1.0, uResolution.y), 1.0), uCamZ, uCamYaw, uCamZOffset);

  vec2 scrDir = (cNext.xy - cPrev.xy) * uResolution * 0.5;
  float dirLen = length(scrDir);
  vec2 scrNorm = dirLen > 1e-4 ? vec2(-scrDir.y, scrDir.x) / dirLen : vec2(0.0, 1.0);

  // Depth-of-field ribbon blur width & inverse alpha scaling
  float wDepth = cCur.z;
  float baseWidthPx = uMode == 1 ? 2.4 : (uMode == 4 ? 1.05 : (0.9 + aSeed1.x * 1.15));
  float dofPx = abs(wDepth - uFocus) * uDof;
  float effWidthPx = clamp(baseWidthPx + dofPx, 0.8, 34.0);
  float invAlpha = clamp(baseWidthPx / effWidthPx, 0.08, 1.0);

  // 6% tip fade + slight fade near origin
  float tipFade = smoothstep(1.0, 0.94, s) * smoothstep(0.0, 0.025, s);

  vec2 ndcOffset = (scrNorm * side * effWidthPx) / max(vec2(1.0), uResolution);
  gl_Position = vec4(cCur.xy + ndcOffset, 0.0, 1.0);

  vSide = side;
  vS = s;
  vHot = hot;
  vBodyT = bodyT;
  vAlpha = uAlpha * alphaMod * invAlpha * tipFade;
}
`;

const RIBBON_FRAG = /* glsl */ `#version 300 es
precision highp float;

in float vSide;
in float vS;
in float vAlpha;
in float vHot;
in float vBodyT;

out vec4 fragColor;

${SHARED_GLSL_HELPERS}

void main() {
  if (vAlpha <= 0.001) discard;
  float x = abs(vSide);
  float body = exp(-x * x * 2.4);
  float core = exp(-x * x * 14.0);
  vec3 col = fibrePalette(vBodyT, clamp(vHot + core * 0.55, 0.0, 1.0));
  float energy = (body * 0.72 + core * 1.15) * vAlpha;
  fragColor = vec4(col * energy, 1.0);
}
`;

// Particle wall beads (300) & floating intro bokeh discs (30)
const BEAD_VERT = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec4 aSeed;

uniform int uBeadMode; // 0=wall1, 1=wall2, 2=introBokeh
uniform float uTime;
uniform float uTau;
uniform vec2 uResolution;
uniform float uCamZ;
uniform float uCamYaw;
uniform float uCamZOffset;
uniform float uAlpha;
uniform float uPortrait;

out vec2 vUv;
out float vSoft;
out float vAlpha;
out float vHot;

${SHARED_GLSL_HELPERS}

void main() {
  int vid = gl_VertexID;
  vec2 corner = vec2(
    (vid & 1) == 0 ? -1.0 : 1.0,
    (vid & 2) == 0 ? -1.0 : 1.0
  );
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float yShift = mix(0.0, 0.36, uPortrait);

  vec3 pos;
  float sizePx;
  float isBokeh = 0.0;
  float alphaMod = 1.0;

  if (uBeadMode == 2) {
    // 30 floating intro bokeh discs (10-160px)
    float bx = (aSeed.x - 0.5) * 3.1;
    float by = (aSeed.y - 0.5) * 1.7 + sin(uTime * 0.25 + aSeed.z * TWO_PI) * 0.06;
    float bz = (aSeed.w - 0.5) * 2.8;
    pos = vec3(bx, by, bz);
    sizePx = mix(10.0, 160.0, pow(aSeed.z, 1.6));
    isBokeh = 1.0;
    alphaMod = 0.09 + 0.14 * (1.0 - aSeed.z);
  } else if (uBeadMode == 0) {
    // Wall 1: 300 beads near x=0.47 (28-step strand crossing style + 7% large soft bokeh discs)
    float wx = 0.45 + (aSeed.x - 0.5) * 0.085;
    float wy = (aSeed.y - 0.5) * 1.35 + yShift + sin(uTime * 0.65 + aSeed.z * TWO_PI) * 0.03;
    float wz = (aSeed.z - 0.5) * 0.72;
    pos = vec3(wx, wy, wz);
    isBokeh = step(0.93, aSeed.w);
    sizePx = isBokeh > 0.5 ? mix(28.0, 74.0, aSeed.x) : mix(2.2, 6.5, aSeed.w);
    alphaMod = isBokeh > 0.5 ? 0.26 : (0.55 + 0.45 * aSeed.w);
  } else {
    // Wall 2: τ 8.5..11.5
    float wx = -0.35 + (aSeed.x - 0.5) * 0.22;
    float wy = 0.18 + (aSeed.y - 0.5) * 1.2 + yShift + sin(uTime * 0.55 + aSeed.z * TWO_PI) * 0.04;
    float wz = (aSeed.z - 0.5) * 0.65;
    pos = vec3(wx, wy, wz);
    isBokeh = step(0.93, aSeed.w);
    sizePx = isBokeh > 0.5 ? mix(24.0, 68.0, aSeed.x) : mix(2.0, 5.8, aSeed.w);
    alphaMod = isBokeh > 0.5 ? 0.24 : (0.5 + 0.5 * aSeed.w);
  }

  vec4 cPos = projectCam(pos, vec2(aspect, 1.0), uCamZ, uCamYaw, uCamZOffset);
  vec2 offset = (corner * sizePx) / max(vec2(1.0), uResolution);
  gl_Position = vec4(cPos.xy + offset, 0.0, 1.0);
  vUv = corner;
  vSoft = isBokeh;
  vHot = 0.5 + 0.5 * aSeed.w;
  vAlpha = uAlpha * alphaMod;
}
`;

const BEAD_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
in float vSoft;
in float vAlpha;
in float vHot;

out vec4 fragColor;

${SHARED_GLSL_HELPERS}

void main() {
  float r = length(vUv);
  if (r >= 1.0 || vAlpha <= 0.001) discard;
  float spark = exp(-r * r * 5.2);
  float disc = smoothstep(1.0, 0.18, r) * (0.7 + 0.3 * smoothstep(0.6, 0.9, r));
  float mask = mix(spark, disc, vSoft);
  vec3 col = fibrePalette(0.65 + 0.35 * (1.0 - r), vHot);
  fragColor = vec4(col * mask * vAlpha, 1.0);
}
`;

const QUAD_VERT = /* glsl */ `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Separable 9-tap Gaussian blur
const BLUR_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
out vec4 fragColor;

void main() {
  vec3 sum = texture(uTex, vUv).rgb * 0.227027;
  sum += texture(uTex, vUv + uDir * 1.384615).rgb * 0.316216;
  sum += texture(uTex, vUv - uDir * 1.384615).rgb * 0.316216;
  sum += texture(uTex, vUv + uDir * 3.230769).rgb * 0.070270;
  sum += texture(uTex, vUv - uDir * 3.230769).rgb * 0.070270;
  fragColor = vec4(sum, 1.0);
}
`;

// Composite sharp + blurQuarter * 0.26 + blurEighth * 0.34, tone curve 1 - exp(-c * 0.95) over #0e0904
const COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSharp;
uniform sampler2D uQuarter;
uniform sampler2D uEighth;
out vec4 fragColor;

void main() {
  vec3 bgSRGB = vec3(0.0549, 0.0353, 0.0157); // #0e0904
  vec3 bgLin = bgSRGB * bgSRGB;
  vec3 sharp = texture(uSharp, vUv).rgb;
  vec3 q = texture(uQuarter, vUv).rgb;
  vec3 e = texture(uEighth, vUv).rgb;
  vec3 hdr = sharp + q * 0.26 + e * 0.34;
  vec3 mapped = 1.0 - exp(-hdr * 0.95);
  vec3 combined = bgLin + mapped;
  vec3 srgb = sqrt(clamp(combined, 0.0, 1.0));
  fragColor = vec4(srgb, 1.0);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to allocate WebGL shader.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "Unknown shader compile error.";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to allocate WebGL program.");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? "Unknown program link error.";
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

function createTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  useFloat: boolean,
): RenderTarget {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  if (useFloat) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { fbo, tex, width: w, height: h };
}

function destroyTarget(gl: WebGL2RenderingContext, rt: RenderTarget | null): void {
  if (!rt) return;
  gl.deleteFramebuffer(rt.fbo);
  gl.deleteTexture(rt.tex);
}

export class WebGLFibresEngine {
  private readonly gl: WebGL2RenderingContext | null = null;
  private useFloat: boolean = false;
  private readonly debug: StageDebugHandle;

  private ribbonProg: WebGLProgram | null = null;
  private beadProg: WebGLProgram | null = null;
  private blurProg: WebGLProgram | null = null;
  private compProg: WebGLProgram | null = null;

  private ribbonLocs: Record<string, WebGLUniformLocation | null> = {};
  private beadLocs: Record<string, WebGLUniformLocation | null> = {};
  private blurLocs: Record<string, WebGLUniformLocation | null> = {};
  private compLocs: Record<string, WebGLUniformLocation | null> = {};

  private heroVao: WebGLVertexArrayObject | null = null;
  private stemVao: WebGLVertexArrayObject | null = null;
  private brushVao: WebGLVertexArrayObject | null = null;
  private beamVao: WebGLVertexArrayObject | null = null;
  private irisVao: WebGLVertexArrayObject | null = null;
  private wall1Vao: WebGLVertexArrayObject | null = null;
  private wall2Vao: WebGLVertexArrayObject | null = null;
  private bokehVao: WebGLVertexArrayObject | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;

  private sceneRt: RenderTarget | null = null;
  private qRtA: RenderTarget | null = null;
  private qRtB: RenderTarget | null = null;
  private eRtA: RenderTarget | null = null;
  private eRtB: RenderTarget | null = null;

  private width = 1;
  private height = 1;
  private dpr = 1;
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.debug = {
      webgl2: false,
      shadersOk: false,
      shaderError: null,
      fboFormat: "none",
      tau: 3.2,
      sSm: 0,
      width: 0,
      height: 0,
      dpr: 1,
      drawCalls: 0,
      frames: 0,
    };
    window.__REDLINEVM_STAGE__ = this.debug;

    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      this.debug.shaderError = "WebGL2 unavailable — rendering #0e0904 fallback.";
      return;
    }

    this.gl = gl;
    this.debug.webgl2 = true;

    const extFloat = gl.getExtension("EXT_color_buffer_float");
    this.useFloat = Boolean(extFloat);
    if (this.useFloat) {
      const probe = createTarget(gl, 4, 4, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, probe.fbo);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      destroyTarget(gl, probe);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        this.useFloat = false;
      }
    }
    this.debug.fboFormat = this.useFloat ? "RGBA16F" : "RGBA8";

    try {
      this.ribbonProg = linkProgram(gl, RIBBON_VERT, RIBBON_FRAG);
      this.beadProg = linkProgram(gl, BEAD_VERT, BEAD_FRAG);
      this.blurProg = linkProgram(gl, QUAD_VERT, BLUR_FRAG);
      this.compProg = linkProgram(gl, QUAD_VERT, COMPOSITE_FRAG);

      const rNames = [
        "uMode", "uTime", "uTau", "uResolution", "uCamZ", "uCamYaw", "uCamZOffset",
        "uFocus", "uDof", "uAlpha", "uDensity", "uGrow", "uPortrait", "uStrandCount",
        "uWallSettle", "uCurtainThin", "uBrushDroop", "uBrushSpread", "uBrushOrigin",
        "uBeamHorn", "uBeamRoll", "uHourglassMix", "uHourglassTwist", "uHourglassRadius",
        "uTubeCollapse", "uLoopMix", "uLoopScale", "uLoopZ", "uIrisInner", "uIrisOuter",
        "uIrisTilt", "uIrisY",
      ];
      for (const n of rNames) this.ribbonLocs[n] = gl.getUniformLocation(this.ribbonProg, n);

      const bNames = [
        "uBeadMode", "uTime", "uTau", "uResolution", "uCamZ", "uCamYaw", "uCamZOffset",
        "uAlpha", "uPortrait",
      ];
      for (const n of bNames) this.beadLocs[n] = gl.getUniformLocation(this.beadProg, n);

      this.blurLocs["uTex"] = gl.getUniformLocation(this.blurProg, "uTex");
      this.blurLocs["uDir"] = gl.getUniformLocation(this.blurProg, "uDir");
      this.compLocs["uSharp"] = gl.getUniformLocation(this.compProg, "uSharp");
      this.compLocs["uQuarter"] = gl.getUniformLocation(this.compProg, "uQuarter");
      this.compLocs["uEighth"] = gl.getUniformLocation(this.compProg, "uEighth");

      this.heroVao = this.makeStrandVao(gl, HERO_STRANDS, 101);
      this.stemVao = this.makeStrandVao(gl, 6, 202);
      this.brushVao = this.makeStrandVao(gl, BRUSH_STRANDS, 303);
      this.beamVao = this.makeStrandVao(gl, BEAM_STRANDS, 404);
      this.irisVao = this.makeStrandVao(gl, IRIS_STRANDS, 505);

      this.wall1Vao = this.makeBeadVao(gl, WALL_BEADS, 606);
      this.wall2Vao = this.makeBeadVao(gl, WALL_BEADS, 707);
      this.bokehVao = this.makeBeadVao(gl, BOKEH_DISCS, 808);
      this.quadVao = gl.createVertexArray();

      this.debug.shadersOk = true;
    } catch (err) {
      this.debug.shadersOk = false;
      this.debug.shaderError = err instanceof Error ? err.message : String(err);
      console.error("[RedlineVM WebGL2]", this.debug.shaderError);
      return;
    }

    this.resize(window.innerWidth, window.innerHeight);
  }

  private makeStrandVao(
    gl: WebGL2RenderingContext,
    count: number,
    seed: number,
  ): WebGLVertexArrayObject {
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, makeStrandSeeds(count, seed), gl.STATIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);
    return vao;
  }

  private makeBeadVao(
    gl: WebGL2RenderingContext,
    count: number,
    seed: number,
  ): WebGLVertexArrayObject {
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, makeBeadSeeds(count, seed), gl.STATIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.bindVertexArray(null);
    return vao;
  }

  resize(cssWidth: number, cssHeight: number): void {
    const gl = this.gl;
    if (!gl || !this.debug.shadersOk || this.destroyed) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    const w = Math.max(1, Math.floor(cssWidth * this.dpr));
    const h = Math.max(1, Math.floor(cssHeight * this.dpr));
    if (w === this.width && h === this.height && this.sceneRt) return;
    this.width = w;
    this.height = h;
    gl.canvas.width = w;
    gl.canvas.height = h;

    destroyTarget(gl, this.sceneRt);
    destroyTarget(gl, this.qRtA);
    destroyTarget(gl, this.qRtB);
    destroyTarget(gl, this.eRtA);
    destroyTarget(gl, this.eRtB);

    this.sceneRt = createTarget(gl, w, h, this.useFloat);
    this.qRtA = createTarget(gl, w * 0.25, h * 0.25, this.useFloat);
    this.qRtB = createTarget(gl, w * 0.25, h * 0.25, this.useFloat);
    this.eRtA = createTarget(gl, w * 0.125, h * 0.125, this.useFloat);
    this.eRtB = createTarget(gl, w * 0.125, h * 0.125, this.useFloat);

    this.debug.width = w;
    this.debug.height = h;
    this.debug.dpr = this.dpr;
  }

  render(state: TimelineFrameState, elapsedSec: number): void {
    const gl = this.gl;
    if (
      !gl ||
      !this.debug.shadersOk ||
      this.destroyed ||
      !this.sceneRt ||
      !this.qRtA ||
      !this.qRtB ||
      !this.eRtA ||
      !this.eRtB
    ) {
      return;
    }

    const tau = state.tau;
    const isPortrait =
      window.innerWidth <= 820 || window.innerWidth / Math.max(1, window.innerHeight) < 1
        ? 1.0
        : 0.0;

    // Beat 1: Hard camera dolly τ 3.2..4.6
    const dollyZ = cameraDollyZSpline(tau) * (1 - smoothstep(6.2, 8.2, tau));
    const camYaw = 0.18 * smoothstep(3.2, 4.6, tau) * (1 - smoothstep(7.0, 9.2, tau));
    const camZ = 6.0;

    // Scene pass with additive blending in linear space
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneRt.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    let drawCalls = 0;

    // Helper for ribbon draws
    const drawRibbon = (opts: {
      mode: number;
      vao: WebGLVertexArrayObject | null;
      count: number;
      alpha: number;
      focus?: number;
      dof?: number;
      density?: number;
      grow?: number;
      curtainThin?: number;
      brushDroop?: number;
      brushSpread?: number;
      brushOrigin?: [number, number];
      beamHorn?: number;
      beamRoll?: number;
      hourglassMix?: number;
      hourglassTwist?: number;
      hourglassRadius?: number;
      tubeCollapse?: number;
      loopMix?: number;
      loopScale?: number;
      loopZ?: number;
      irisInner?: number;
      irisOuter?: number;
      irisTilt?: number;
      irisY?: number;
    }) => {
      if (!opts.vao || opts.alpha <= 0.002) return;
      gl.useProgram(this.ribbonProg);
      gl.bindVertexArray(opts.vao);
      gl.uniform1i(this.ribbonLocs["uMode"] ?? null, opts.mode);
      gl.uniform1f(this.ribbonLocs["uTime"] ?? null, elapsedSec);
      gl.uniform1f(this.ribbonLocs["uTau"] ?? null, tau);
      gl.uniform2f(this.ribbonLocs["uResolution"] ?? null, this.width, this.height);
      gl.uniform1f(this.ribbonLocs["uCamZ"] ?? null, camZ);
      gl.uniform1f(this.ribbonLocs["uCamYaw"] ?? null, camYaw);
      gl.uniform1f(this.ribbonLocs["uCamZOffset"] ?? null, dollyZ);
      gl.uniform1f(this.ribbonLocs["uFocus"] ?? null, opts.focus ?? 6.0);
      gl.uniform1f(this.ribbonLocs["uDof"] ?? null, opts.dof ?? 1.8);
      gl.uniform1f(this.ribbonLocs["uAlpha"] ?? null, opts.alpha);
      gl.uniform1f(this.ribbonLocs["uDensity"] ?? null, opts.density ?? 1.0);
      gl.uniform1f(this.ribbonLocs["uGrow"] ?? null, opts.grow ?? 1.0);
      gl.uniform1f(this.ribbonLocs["uPortrait"] ?? null, isPortrait);
      gl.uniform1f(this.ribbonLocs["uStrandCount"] ?? null, opts.count);
      gl.uniform1f(this.ribbonLocs["uWallSettle"] ?? null, state.heroWallSettle);
      gl.uniform1f(this.ribbonLocs["uCurtainThin"] ?? null, opts.curtainThin ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uBrushDroop"] ?? null, opts.brushDroop ?? 2.2);
      gl.uniform1f(this.ribbonLocs["uBrushSpread"] ?? null, opts.brushSpread ?? 1.1);
      gl.uniform2f(
        this.ribbonLocs["uBrushOrigin"] ?? null,
        opts.brushOrigin?.[0] ?? 0.605,
        opts.brushOrigin?.[1] ?? 0.0,
      );
      gl.uniform1f(this.ribbonLocs["uBeamHorn"] ?? null, opts.beamHorn ?? 1.0);
      gl.uniform1f(this.ribbonLocs["uBeamRoll"] ?? null, opts.beamRoll ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uHourglassMix"] ?? null, opts.hourglassMix ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uHourglassTwist"] ?? null, opts.hourglassTwist ?? 0.6);
      gl.uniform1f(this.ribbonLocs["uHourglassRadius"] ?? null, opts.hourglassRadius ?? 1.0);
      gl.uniform1f(this.ribbonLocs["uTubeCollapse"] ?? null, opts.tubeCollapse ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uLoopMix"] ?? null, opts.loopMix ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uLoopScale"] ?? null, opts.loopScale ?? 0.7);
      gl.uniform1f(this.ribbonLocs["uLoopZ"] ?? null, opts.loopZ ?? 0.0);
      gl.uniform1f(this.ribbonLocs["uIrisInner"] ?? null, opts.irisInner ?? 0.03);
      gl.uniform1f(this.ribbonLocs["uIrisOuter"] ?? null, opts.irisOuter ?? 0.95);
      gl.uniform1f(this.ribbonLocs["uIrisTilt"] ?? null, opts.irisTilt ?? 0.8);
      gl.uniform1f(this.ribbonLocs["uIrisY"] ?? null, opts.irisY ?? 0.5);

      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, VERTS_PER_RIBBON, opts.count);
      drawCalls++;
    };

    const drawBeads = (
      mode: number,
      vao: WebGLVertexArrayObject | null,
      count: number,
      alpha: number,
    ) => {
      if (!vao || alpha <= 0.002) return;
      gl.useProgram(this.beadProg);
      gl.bindVertexArray(vao);
      gl.uniform1i(this.beadLocs["uBeadMode"] ?? null, mode);
      gl.uniform1f(this.beadLocs["uTime"] ?? null, elapsedSec);
      gl.uniform1f(this.beadLocs["uTau"] ?? null, tau);
      gl.uniform2f(this.beadLocs["uResolution"] ?? null, this.width, this.height);
      gl.uniform1f(this.beadLocs["uCamZ"] ?? null, camZ);
      gl.uniform1f(this.beadLocs["uCamYaw"] ?? null, camYaw);
      gl.uniform1f(this.beadLocs["uCamZOffset"] ?? null, dollyZ);
      gl.uniform1f(this.beadLocs["uAlpha"] ?? null, alpha);
      gl.uniform1f(this.beadLocs["uPortrait"] ?? null, isPortrait);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      drawCalls++;
    };

    // 1. Floating intro bokeh discs (fade in 0.9..1.8s, fade out τ 3.3..4.6)
    const bokehAlpha =
      smoothstep(0.9, 1.8, state.introTime) * (1 - smoothstep(3.3, 4.6, tau));
    drawBeads(2, this.bokehVao, BOKEH_DISCS, bokehAlpha);

    // 2. Hero Fan (active 0..9.8, curtain thins & drifts right 7.0..9.8)
    const heroFadeOut = 1 - smoothstep(8.2, 9.8, tau);
    const curtainThin = smoothstep(7.0, 9.8, tau);
    drawRibbon({
      mode: 0,
      vao: this.heroVao,
      count: HERO_STRANDS,
      alpha: 0.42 * heroFadeOut,
      density: state.heroDensity,
      grow: state.heroFanGrow,
      curtainThin,
      focus: 6.0,
      dof: 1.85,
    });

    // 3. Wall 1 Particle Beads (300) lighting up τ 3.2..4.6
    const wall1Alpha =
      Math.max(state.heroWallSettle * 0.45, smoothstep(3.2, 4.4, tau)) *
      (1 - smoothstep(6.2, 8.2, tau));
    drawBeads(0, this.wall1Vao, WALL_BEADS, wall1Alpha);

    // 4. Bright Stem Line (τ 4.15..4.6 -> fades out after brush opens 7.4)
    const stemGrow = smoothstep(4.15, 4.6, tau);
    const stemAlpha = stemGrow * (1 - smoothstep(6.8, 7.6, tau)) * 0.92;
    drawRibbon({
      mode: 1,
      vao: this.stemVao,
      count: 6,
      alpha: stemAlpha,
      grow: stemGrow,
      focus: 6.0,
      dof: 0.7,
    });

    // 5. 460-strand Brush Fan (τ 4.6..11.2)
    const brushIn = smoothstep(4.6, 5.9, tau);
    const brushLift = smoothstep(7.0, 9.8, tau);
    const brushOut = 1 - smoothstep(10.0, 11.4, tau);
    const brushFocus = lerp(6.0 + 2.8, 6.0, smoothstep(7.0, 8.2, tau));
    drawRibbon({
      mode: 2,
      vao: this.brushVao,
      count: BRUSH_STRANDS,
      alpha: 0.34 * brushIn * brushOut,
      grow: smoothstep(4.6, 5.7, tau),
      focus: brushFocus,
      dof: 2.1,
      brushDroop: lerp(2.2, 0.1, brushLift),
      brushSpread: lerp(1.1, 2.2, brushLift),
      brushOrigin: [lerp(0.605, 1.08, brushLift), lerp(0.0, 0.18, brushLift)],
    });

    // 6. Wall 2 Particle Beads (τ 8.5..11.5)
    const wall2Alpha = smoothstep(8.5, 9.5, tau) * (1 - smoothstep(10.5, 11.5, tau));
    drawBeads(1, this.wall2Vao, WALL_BEADS, wall2Alpha);

    // 7. 250-strand Beam / Horn -> Ruled Hourglass -> Braided Tube -> 16-pt Loop (τ 9.0..18.6)
    const beamIn = smoothstep(9.0, 10.2, tau);
    const beamOut = 1 - smoothstep(18.2, 18.6, tau);
    const hourglassMix = smoothstep(12.0, 13.6, tau);
    const beamRoll = lerp(
      lerp(0.0, -0.35, smoothstep(9.0, 12.0, tau)),
      -Math.PI,
      smoothstep(12.0, 14.2, tau),
    );
    const softBand =
      smoothstep(12.8, 13.25, tau) * (1 - smoothstep(13.5, 14.2, tau));
    const tubeCollapse = smoothstep(15.7, 16.4, tau);
    const loopMix = smoothstep(16.0, 17.2, tau);
    drawRibbon({
      mode: 3,
      vao: this.beamVao,
      count: BEAM_STRANDS,
      alpha: 0.44 * beamIn * beamOut,
      focus: lerp(6.0, 15.0, softBand),
      dof: mixVal(1.6, 2.6, softBand),
      beamHorn: lerp(0.25, 1.0, smoothstep(9.2, 11.4, tau)),
      beamRoll,
      hourglassMix,
      hourglassTwist: lerp(0.6, 2.75, smoothstep(12.0, 14.5, tau)),
      hourglassRadius: lerp(1.0, 1.35, smoothstep(12.0, 14.5, tau)),
      tubeCollapse,
      loopMix,
      loopScale: lerp(0.7, 1.9, smoothstep(16.0, 18.6, tau)),
      loopZ: lerp(0.0, 4.4, smoothstep(16.2, 18.6, tau)),
    });

    // 8. 720-strand Radial Iris framing the rising Workbench (τ 18.55..22.6)
    const irisIn = smoothstep(18.55, 20.2, tau);
    drawRibbon({
      mode: 4,
      vao: this.irisVao,
      count: IRIS_STRANDS,
      alpha: 0.34 * irisIn * lerp(1.0, 0.72, smoothstep(21.2, 22.6, tau)),
      focus: 6.0,
      dof: 1.35,
      irisInner: lerp(0.03, 0.32, irisIn),
      irisOuter: lerp(0.05, 0.95, irisIn),
      irisTilt: lerp(0.8, 0.5, smoothstep(19.0, 22.0, tau)),
      irisY: lerp(0.5, 0.4, smoothstep(19.0, 22.4, tau)),
    });

    gl.disable(gl.BLEND);

    // Separable 9-tap Gaussian Bloom Pass (quarter res H+V, eighth res H+V)
    gl.useProgram(this.blurProg);
    gl.bindVertexArray(this.quadVao);
    gl.uniform1i(this.blurLocs["uTex"] ?? null, 0);

    // Quarter H
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.qRtA.fbo);
    gl.viewport(0, 0, this.qRtA.width, this.qRtA.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneRt.tex);
    gl.uniform2f(this.blurLocs["uDir"] ?? null, 1.0 / this.qRtA.width, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // Quarter V
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.qRtB.fbo);
    gl.bindTexture(gl.TEXTURE_2D, this.qRtA.tex);
    gl.uniform2f(this.blurLocs["uDir"] ?? null, 0.0, 1.0 / this.qRtB.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // Eighth H
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.eRtA.fbo);
    gl.viewport(0, 0, this.eRtA.width, this.eRtA.height);
    gl.bindTexture(gl.TEXTURE_2D, this.qRtB.tex);
    gl.uniform2f(this.blurLocs["uDir"] ?? null, 1.0 / this.eRtA.width, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // Eighth V
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.eRtB.fbo);
    gl.bindTexture(gl.TEXTURE_2D, this.eRtA.tex);
    gl.uniform2f(this.blurLocs["uDir"] ?? null, 0.0, 1.0 / this.eRtB.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    // Composite to screen: sharp + q*0.26 + e*0.34, tone curve 1 - exp(-c * 0.95) over #0e0904
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.compProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneRt.tex);
    gl.uniform1i(this.compLocs["uSharp"] ?? null, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.qRtB.tex);
    gl.uniform1i(this.compLocs["uQuarter"] ?? null, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.eRtB.tex);
    gl.uniform1i(this.compLocs["uEighth"] ?? null, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawCalls++;

    gl.bindVertexArray(null);

    this.debug.tau = Number(clamp(tau, 0, 30).toFixed(3));
    this.debug.sSm = Number(state.sSm.toFixed(3));
    this.debug.drawCalls = drawCalls;
    this.debug.frames++;
  }

  destroy(): void {
    this.destroyed = true;
    const gl = this.gl;
    if (!gl) return;
    destroyTarget(gl, this.sceneRt);
    destroyTarget(gl, this.qRtA);
    destroyTarget(gl, this.qRtB);
    destroyTarget(gl, this.eRtA);
    destroyTarget(gl, this.eRtB);
    if (this.ribbonProg) gl.deleteProgram(this.ribbonProg);
    if (this.beadProg) gl.deleteProgram(this.beadProg);
    if (this.blurProg) gl.deleteProgram(this.blurProg);
    if (this.compProg) gl.deleteProgram(this.compProg);
    const vaos = [
      this.heroVao, this.stemVao, this.brushVao, this.beamVao, this.irisVao,
      this.wall1Vao, this.wall2Vao, this.bokehVao, this.quadVao,
    ];
    for (const v of vaos) if (v) gl.deleteVertexArray(v);
  }
}

function mixVal(a: number, b: number, t: number): number {
  return lerp(a, b, t);
}
