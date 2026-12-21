export type SplinePoint = readonly [number, number];

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline with flat end tangents (zero overshoot).
 * Ensures exact deterministic reverse playback when scrolling upward.
 */
export function createMonotoneSpline(
  points: readonly SplinePoint[],
): (x: number) => number {
  const n = points.length;
  if (n === 0) return () => 0;
  if (n === 1) return () => points[0]![1];

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = points[i]![0];
    ys[i] = points[i]![1];
  }

  const dx = new Float64Array(n - 1);
  const slopes = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-9, xs[i + 1]! - xs[i]!);
    slopes[i] = (ys[i + 1]! - ys[i]!) / dx[i]!;
  }

  // Flat end tangents per spec
  const m = new Float64Array(n);
  m[0] = 0;
  m[n - 1] = 0;

  for (let i = 1; i < n - 1; i++) {
    const s0 = slopes[i - 1]!;
    const s1 = slopes[i]!;
    if (s0 * s1 <= 0) {
      m[i] = 0;
    } else {
      const h0 = dx[i - 1]!;
      const h1 = dx[i]!;
      const w1 = 2 * h1 + h0;
      const w2 = h1 + 2 * h0;
      m[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    }
  }

  // Fritsch-Carlson monotonicity clamp
  for (let i = 0; i < n - 1; i++) {
    const s = slopes[i]!;
    if (s === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const alpha = m[i]! / s;
    const beta = m[i + 1]! / s;
    const sq = alpha * alpha + beta * beta;
    if (sq > 9) {
      const t = 3 / Math.sqrt(sq);
      m[i] = t * alpha * s;
      m[i + 1] = t * beta * s;
    }
  }

  return (x: number): number => {
    if (x <= xs[0]!) return ys[0]!;
    if (x >= xs[n - 1]!) return ys[n - 1]!;

    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid]! <= x) lo = mid;
      else hi = mid;
    }

    const h = dx[lo]!;
    const t = (x - xs[lo]!) / h;
    const t2 = t * t;
    const t3 = t2 * t;

    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    return h00 * ys[lo]! + h10 * h * m[lo]! + h01 * ys[lo + 1]! + h11 * h * m[lo + 1]!;
  };
}
