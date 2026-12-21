import { clamp, createMonotoneSpline, lerp, smoothstep } from "./splines";

export const SCROLL_MAX_S = 18.0;
export const SCROLL_K_RATIO = 0.22;
export const SCROLL_SMOOTH_TAU_SEC = 0.15;

// Piecewise-linear sSm -> τ mapping per spec
const S_BREAKS = [0, 2.5, 3.0, 10.5, 11.1, 18.0] as const;
const TAU_BREAKS = [3.2, 5.7, 7.0, 14.5, 15.7, 22.6] as const;

export const heroGrowthSpline = createMonotoneSpline([
  [0.2, 0.0],
  [0.4, 0.26],
  [0.6, 0.43],
  [1.0, 0.72],
  [1.5, 0.9],
  [2.1, 1.0],
]);

export const cameraDollyZSpline = createMonotoneSpline([
  [3.2, 0.0],
  [3.55, 0.5],
  [4.0, 2.4],
  [4.35, 3.2],
  [4.6, 3.5],
]);

export const workbenchRiseSpline = createMonotoneSpline([
  [19.3, 0.0],
  [20.4, 0.45],
  [21.6, 0.85],
  [22.6, 1.0],
]);

export function scrollYToS(scrollY: number, innerHeight: number): number {
  const k = Math.max(1, SCROLL_K_RATIO * innerHeight);
  return clamp(scrollY / k, 0, SCROLL_MAX_S);
}

export function sToTau(sSm: number): number {
  const s = clamp(sSm, S_BREAKS[0], S_BREAKS[S_BREAKS.length - 1]!);
  for (let i = 0; i < S_BREAKS.length - 1; i++) {
    const s0 = S_BREAKS[i]!;
    const s1 = S_BREAKS[i + 1]!;
    if (s <= s1) {
      const f = (s - s0) / Math.max(1e-9, s1 - s0);
      return lerp(TAU_BREAKS[i]!, TAU_BREAKS[i + 1]!, f);
    }
  }
  return TAU_BREAKS[TAU_BREAKS.length - 1]!;
}

export function tauToS(tauTarget: number): number {
  const t = clamp(tauTarget, TAU_BREAKS[0], TAU_BREAKS[TAU_BREAKS.length - 1]!);
  for (let i = 0; i < TAU_BREAKS.length - 1; i++) {
    const t0 = TAU_BREAKS[i]!;
    const t1 = TAU_BREAKS[i + 1]!;
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-9, t1 - t0);
      return lerp(S_BREAKS[i]!, S_BREAKS[i + 1]!, f);
    }
  }
  return S_BREAKS[S_BREAKS.length - 1]!;
}

export function tauToScrollY(tauTarget: number, innerHeight: number): number {
  const k = Math.max(1, SCROLL_K_RATIO * innerHeight);
  return tauToS(tauTarget) * k;
}

export interface TimelineFrameState {
  introTime: number;
  sSm: number;
  tau: number;
  reducedMotion: boolean;
  // Load intro states
  navOpacity: number;
  heroTitleElapsed: number;
  heroPrimaryWipe: number; // 0..1 left -> right
  heroParagraphOpacity: number;
  heroSecondaryOpacity: number;
  heroFanGrow: number;
  heroDensity: number;
  heroWallSettle: number;
  // Hero exit (τ 3.6..3.95)
  heroOpacity: number;
  heroShiftVh: number;
  // Section B (scrambles in at τ 4.8, exits 7.0..7.9)
  secBVisible: boolean;
  secBElapsed: number;
  secBOpacity: number;
  secBShiftVh: number;
  // Section C (scrambles in at τ 14.0, exits 15.75..16.45)
  secCVisible: boolean;
  secCElapsed: number;
  secCOpacity: number;
  secCShiftVh: number;
  // Rising Workbench (τ 19.3..22.6)
  wbProgress: number;
  wbOpacity: number;
  wbTranslateYVh: number;
  wbRotateXDeg: number;
  wbInteractive: boolean;
}

export function computeTimelineState(
  introTime: number,
  sSm: number,
  reducedMotion: boolean,
): TimelineFrameState {
  const tau = sToTau(sSm);
  const t = reducedMotion ? 10.0 : introTime;

  const navOpacity = smoothstep(0.067, 0.13, t);
  const heroTitleElapsed = reducedMotion ? 99 : Math.max(0, t - 0.13);
  const heroPrimaryWipe = smoothstep(0.83, 1.13, t);
  const heroParagraphOpacity = smoothstep(0.97, 1.3, t);
  const heroSecondaryOpacity = smoothstep(1.17, 1.3, t);
  const heroFanGrow = reducedMotion ? 1 : heroGrowthSpline(t);
  const heroDensity = reducedMotion ? 1 : lerp(0.3, 1.0, smoothstep(0.3, 2.0, t));
  const heroWallSettle = reducedMotion ? 1 : smoothstep(1.9, 3.0, t);

  const heroExit = smoothstep(3.6, 3.95, tau);
  const heroOpacity = 1 - heroExit;
  const heroShiftVh = -75 * heroExit;

  const secBVisible = tau >= 4.75 && tau <= 8.05;
  const secBElapsed = reducedMotion ? 99 : Math.max(0, (tau - 4.8) * 0.85);
  const secBExit = smoothstep(7.0, 7.9, tau);
  const secBOpacity = tau < 4.8 ? 0 : 1 - secBExit;
  const secBShiftVh = -75 * secBExit;

  const secCVisible = tau >= 13.95 && tau <= 16.6;
  const secCElapsed = reducedMotion ? 99 : Math.max(0, (tau - 14.0) * 0.9);
  const secCExit = smoothstep(15.75, 16.45, tau);
  const secCOpacity = tau < 14.0 ? 0 : 1 - secCExit;
  const secCShiftVh = -75 * secCExit;

  const wbProgress = workbenchRiseSpline(tau);
  const wbOpacity = smoothstep(19.3, 20.0, tau);
  const wbTranslateYVh = lerp(62, 0, wbProgress);
  const wbRotateXDeg = lerp(48, 0, wbProgress);
  const wbInteractive = tau >= 21.8;

  return {
    introTime: t,
    sSm,
    tau,
    reducedMotion,
    navOpacity,
    heroTitleElapsed,
    heroPrimaryWipe,
    heroParagraphOpacity,
    heroSecondaryOpacity,
    heroFanGrow,
    heroDensity,
    heroWallSettle,
    heroOpacity,
    heroShiftVh,
    secBVisible,
    secBElapsed,
    secBOpacity,
    secBShiftVh,
    secCVisible,
    secCElapsed,
    secCOpacity,
    secCShiftVh,
    wbProgress,
    wbOpacity,
    wbTranslateYVh,
    wbRotateXDeg,
    wbInteractive,
  };
}
