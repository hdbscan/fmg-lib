import { curveBasisClosed, line } from "d3-shape";
import simplify from "simplify-js";

type Point = { x: number; y: number };

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const ringToPoints = (
  ring: Float32Array,
  width: number,
  height: number,
): Point[] => {
  const points: Point[] = [];
  for (let index = 0; index < ring.length; index += 2) {
    points.push({
      x: clamp(ring[index] ?? 0, 0, width),
      y: clamp(ring[index + 1] ?? 0, 0, height),
    });
  }

  const simplified = simplify(points, 0.3, false);
  if (simplified.length >= 3) {
    return simplified;
  }

  return points;
};

const polygonArea = (ring: Float32Array): number => {
  let total = 0;
  for (let index = 0; index < ring.length; index += 2) {
    const nextIndex = (index + 2) % ring.length;
    const x0 = ring[index] ?? 0;
    const y0 = ring[index + 1] ?? 0;
    const x1 = ring[nextIndex] ?? 0;
    const y1 = ring[nextIndex + 1] ?? 0;
    total += x0 * y1 - x1 * y0;
  }
  return Math.abs(total) * 0.5;
};

const lineGenerator = line<Point>()
  .x((point: Point) => point.x)
  .y((point: Point) => point.y)
  .curve(curveBasisClosed);

const roundPath = (path: string): string =>
  path.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return value;
    }
    return `${Math.round(numeric * 10) / 10}`;
  });

export const buildFeaturePath = (
  rings: readonly Float32Array[],
  width: number,
  height: number,
): string | null => {
  const parts: string[] = [];
  const orderedRings = [...rings].sort(
    (left, right) => polygonArea(right) - polygonArea(left),
  );
  for (const ring of orderedRings.slice(0, 1)) {
    const points = ringToPoints(ring, width, height);
    if (points.length < 3) {
      continue;
    }

    const path = lineGenerator(points);
    if (!path) {
      continue;
    }

    parts.push(`${roundPath(path)}Z`);
  }

  return parts.length > 0 ? parts.join(" ") : null;
};

export const buildFeaturePathFromVertexChain = (
  vertexChain: Uint32Array,
  vertexX: Float32Array,
  vertexY: Float32Array,
  width: number,
  height: number,
): string | null => {
  const ring = new Float32Array(vertexChain.length * 2);
  for (let index = 0; index < vertexChain.length; index += 1) {
    const vertexId = vertexChain[index] ?? 0;
    ring[index * 2] = vertexX[vertexId] ?? 0;
    ring[index * 2 + 1] = vertexY[vertexId] ?? 0;
  }
  return buildFeaturePath([ring], width, height);
};
