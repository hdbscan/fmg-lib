import { scaleSequential } from "d3-scale";
import { interpolateSpectral } from "d3-scale-chromatic";
import { curveBasisClosed, line } from "d3-shape";
import type { RenderTerrainFeature, RenderableWorld } from "../adapter";
import { buildFeaturePathFromVertexChain } from "./feature-path";

const roundSvgPath = (pathValue: string): string =>
  pathValue.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (value) => {
    const numeric = Number(value);
    return Number.isFinite(numeric)
      ? `${Math.round(numeric * 10) / 10}`
      : value;
  });

const createHeightColor = (value: number): string =>
  String(
    scaleSequential(interpolateSpectral)(
      1 - (value < 20 ? value - 5 : value) / 100,
    ),
  );

const heightLine = line<readonly [number, number]>().curve(curveBasisClosed);
const oceanLine = line<readonly [number, number]>().curve(curveBasisClosed);

type GridVertexTopology = Readonly<{
  c: number[][];
  v: number[][];
  p: Array<readonly [number, number]>;
}>;

const deriveGridVertexTopology = (
  world: RenderableWorld["source"],
): GridVertexTopology => {
  const vertexCells = Array.from(
    { length: world.vertexX.length },
    () => [] as number[],
  );
  const vertexNeighbors = Array.from(
    { length: world.vertexX.length },
    () => new Set<number>(),
  );

  for (let cellId = 0; cellId < world.cellCount; cellId += 1) {
    const start = world.cellVertexOffsets[cellId] ?? 0;
    const end = world.cellVertexOffsets[cellId + 1] ?? start;
    const vertices = Array.from(world.cellVertices.slice(start, end));
    for (let index = 0; index < vertices.length; index += 1) {
      const vertexId = vertices[index] ?? 0;
      if (vertexCells[vertexId]?.at(-1) !== cellId) {
        vertexCells[vertexId]?.push(cellId);
      }
      const previous =
        vertices[(index - 1 + vertices.length) % vertices.length] ?? 0;
      const next = vertices[(index + 1) % vertices.length] ?? 0;
      vertexNeighbors[vertexId]?.add(previous);
      vertexNeighbors[vertexId]?.add(next);
    }
  }

  return {
    c: vertexCells,
    v: vertexNeighbors.map((neighbors) => [...neighbors]),
    p: Array.from({ length: world.vertexX.length }, (_, vertexId) => [
      world.vertexX[vertexId] ?? 0,
      world.vertexY[vertexId] ?? 0,
    ]),
  };
};

const buildHeightmapSvgPaths = (world: RenderableWorld["source"]): string => {
  const cells = {
    i: Array.from({ length: world.cellCount }, (_, index) => index),
    h: Array.from(world.cellsH),
    c: Array.from({ length: world.cellCount }, (_, cellId) => {
      const start = world.cellNeighborOffsets[cellId] ?? 0;
      const end = world.cellNeighborOffsets[cellId + 1] ?? start;
      return Array.from(world.cellNeighbors.slice(start, end));
    }),
    v: Array.from({ length: world.cellCount }, (_, cellId) => {
      const start = world.cellVertexOffsets[cellId] ?? 0;
      const end = world.cellVertexOffsets[cellId + 1] ?? start;
      return Array.from(world.cellVertices.slice(start, end));
    }),
  };
  const vertices = deriveGridVertexTopology(world);
  const used = new Uint8Array(world.cellCount);
  const heights = Array.from(cells.i).sort(
    (left, right) => (cells.h[left] ?? 0) - (cells.h[right] ?? 0),
  );
  const paths = new Array(101).fill("");
  let currentLayer = 20;

  const connectVertices = (startVertex: number, height: number): number[] => {
    const chain: number[] = [];
    const maxIterations = vertices.c.length;
    for (
      let index = 0, current = startVertex;
      index === 0 || (current !== startVertex && index < maxIterations);
      index += 1
    ) {
      const previous = chain[chain.length - 1];
      chain.push(current);
      const adjacentCells = vertices.c[current] ?? [];
      for (const cellId of adjacentCells.filter(
        (cellId) => (cells.h[cellId] ?? 0) === height,
      )) {
        used[cellId] = 1;
      }
      const c0 =
        adjacentCells[0] === undefined ||
        (cells.h[adjacentCells[0]] ?? 0) < height;
      const c1 =
        adjacentCells[1] === undefined ||
        (cells.h[adjacentCells[1]] ?? 0) < height;
      const c2 =
        adjacentCells[2] === undefined ||
        (cells.h[adjacentCells[2]] ?? 0) < height;
      const neighbors = vertices.v[current] ?? [];
      if (neighbors[0] !== previous && c0 !== c1) {
        current = neighbors[0] ?? current;
      } else if (neighbors[1] !== previous && c1 !== c2) {
        current = neighbors[1] ?? current;
      } else if (neighbors[2] !== previous && c0 !== c2) {
        current = neighbors[2] ?? current;
      }
      if (current === chain[chain.length - 1]) {
        break;
      }
    }
    return chain;
  };

  for (const cellId of heights) {
    const height = cells.h[cellId] ?? 0;
    if (height > currentLayer) {
      currentLayer += 6;
    }
    if (height < currentLayer || currentLayer > 100 || used[cellId]) {
      continue;
    }
    const onBorder = (cells.c[cellId] ?? []).some(
      (neighborId) => (cells.h[neighborId] ?? 0) < height,
    );
    if (!onBorder) {
      continue;
    }
    const startVertex = (cells.v[cellId] ?? []).find((vertexId) =>
      (vertices.c[vertexId] ?? []).some(
        (adjacentCellId) => (cells.h[adjacentCellId] ?? 0) < height,
      ),
    );
    if (startVertex === undefined) {
      continue;
    }
    const chain = connectVertices(startVertex, height);
    if (chain.length < 3) {
      continue;
    }
    const points = chain.map(
      (vertexId) =>
        (vertices.p[vertexId] ?? [0, 0]) as readonly [number, number],
    );
    const pathValue = heightLine(points) ?? "";
    if (!pathValue) {
      continue;
    }
    paths[height] += `${roundSvgPath(pathValue)}Z`;
  }

  return paths
    .map((pathValue, height) =>
      pathValue && pathValue.length >= 10
        ? `<path d="${pathValue}" fill="${createHeightColor(height)}" data-height="${height}"></path>`
        : "",
    )
    .join("");
};

const buildOceanLayerSvgPaths = (world: RenderableWorld["source"]): string => {
  const cells = {
    i: Array.from({ length: world.cellCount }, (_, index) => index),
    t: Array.from(world.cellsCoast),
    b: Array.from(world.cellsBorder),
    c: Array.from({ length: world.cellCount }, (_, cellId) => {
      const start = world.cellNeighborOffsets[cellId] ?? 0;
      const end = world.cellNeighborOffsets[cellId + 1] ?? start;
      return Array.from(world.cellNeighbors.slice(start, end));
    }),
    v: Array.from({ length: world.cellCount }, (_, cellId) => {
      const start = world.cellVertexOffsets[cellId] ?? 0;
      const end = world.cellVertexOffsets[cellId + 1] ?? start;
      return Array.from(world.cellVertices.slice(start, end));
    }),
  };
  const vertices = deriveGridVertexTopology(world);
  const used = new Uint8Array(world.cellCount);
  const limits = [-6, -3, -1];
  const opacity = 0.13;
  const chains = new Map<number, string[]>();

  const connectVertices = (
    startVertex: number,
    threshold: number,
  ): number[] => {
    const chain: number[] = [];
    for (
      let index = 0, current = startVertex;
      index === 0 || (current !== startVertex && index < 10000);
      index += 1
    ) {
      const previous = chain[chain.length - 1];
      chain.push(current);
      const adjacentCells = vertices.c[current] ?? [];
      for (const cellId of adjacentCells.filter(
        (cellId) => (cells.t[cellId] ?? 0) === threshold,
      )) {
        used[cellId] = 1;
      }
      const neighbors = vertices.v[current] ?? [];
      const c0 =
        adjacentCells[0] === undefined ||
        (cells.t[adjacentCells[0]] ?? 0) === 0 ||
        (cells.t[adjacentCells[0]] ?? 0) === threshold - 1;
      const c1 =
        adjacentCells[1] === undefined ||
        (cells.t[adjacentCells[1]] ?? 0) === 0 ||
        (cells.t[adjacentCells[1]] ?? 0) === threshold - 1;
      const c2 =
        adjacentCells[2] === undefined ||
        (cells.t[adjacentCells[2]] ?? 0) === 0 ||
        (cells.t[adjacentCells[2]] ?? 0) === threshold - 1;
      if (neighbors[0] !== previous && c0 !== c1) {
        current = neighbors[0] ?? current;
      } else if (neighbors[1] !== previous && c1 !== c2) {
        current = neighbors[1] ?? current;
      } else if (neighbors[2] !== previous && c0 !== c2) {
        current = neighbors[2] ?? current;
      }
      if (current === chain[chain.length - 1]) {
        break;
      }
    }
    if (chain.length > 0) {
      chain.push(chain[0] ?? startVertex);
    }
    return chain;
  };

  const findStart = (cellId: number, threshold: number): number | undefined => {
    if (cells.b[cellId]) {
      return (cells.v[cellId] ?? []).find((vertexId) => {
        const [x, y] = vertices.p[vertexId] ?? [0, 0];
        return x <= 0 || y <= 0 || x >= world.width || y >= world.height;
      });
    }
    const neighborIndex = (cells.c[cellId] ?? []).findIndex((neighborId) => {
      const value = cells.t[neighborId] ?? 0;
      return value < threshold || value === 0;
    });
    return neighborIndex >= 0 ? cells.v[cellId]?.[neighborIndex] : undefined;
  };

  for (const cellId of cells.i) {
    const threshold = cells.t[cellId] ?? 0;
    if (threshold > 0 || used[cellId] || !limits.includes(threshold)) {
      continue;
    }
    const startVertex = findStart(cellId, threshold);
    if (startVertex === undefined) {
      continue;
    }
    used[cellId] = 1;
    const chain = connectVertices(startVertex, threshold);
    if (chain.length < 4) {
      continue;
    }
    const points = chain.map(
      (vertexId) =>
        (vertices.p[vertexId] ?? [0, 0]) as readonly [number, number],
    );
    const pathValue = oceanLine(points) ?? "";
    if (!pathValue) {
      continue;
    }
    const layerPaths = chains.get(threshold) ?? [];
    layerPaths.push(roundSvgPath(pathValue));
    chains.set(threshold, layerPaths);
  }

  return [...chains.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(
      ([, pathValues]) =>
        `<path d="${pathValues.join("")}" fill="#ecf2f9" fill-opacity="${opacity}"></path>`,
    )
    .join("");
};

export type ParityStyledSvgData = Readonly<{
  width: number;
  height: number;
  featureDefs: ReadonlyArray<Readonly<{ id: number; d: string }>>;
  landMaskUses: ReadonlyArray<number>;
  lakeMaskUses: ReadonlyArray<number>;
  oceanPaths: ReadonlyArray<
    Readonly<{ d: string; fill: string; opacity: number }>
  >;
  heightPaths: ReadonlyArray<Readonly<{ d: string; fill: string }>>;
  lakeUses: ReadonlyArray<number>;
  riverPaths: ReadonlyArray<Readonly<{ id: number; d: string }>>;
  coastlineUses: ReadonlyArray<number>;
}>;

export const buildParityStyledSvgData = (
  renderable: RenderableWorld,
): ParityStyledSvgData => {
  const world = renderable.source;
  const width = renderable.width;
  const height = renderable.height;
  const landFeatures = renderable.terrainFeatures.filter(
    (feature) => feature.type === 3 && feature.pathVertexChain,
  );
  const lakeFeatures = renderable.terrainFeatures.filter(
    (feature) => feature.type === 2 && feature.pathVertexChain,
  );
  const featurePath = (feature: RenderTerrainFeature): string | null =>
    feature.pathVertexChain
      ? buildFeaturePathFromVertexChain(
          feature.pathVertexChain,
          world.packVertexX,
          world.packVertexY,
          width,
          height,
        )
      : null;

  const featureDefs = renderable.terrainFeatures
    .filter((feature) => feature.pathVertexChain)
    .map((feature) => {
      const path = featurePath(feature);
      return path ? { id: feature.id, d: path } : null;
    })
    .filter(
      (feature): feature is { id: number; d: string } => feature !== null,
    );

  return {
    width,
    height,
    featureDefs,
    landMaskUses: landFeatures.map((feature) => feature.id),
    lakeMaskUses: lakeFeatures.map((feature) => feature.id),
    oceanPaths:
      buildOceanLayerSvgPaths(world)
        .match(
          /<path d="([^"]+)" fill="#ecf2f9" fill-opacity="([^"]+)"><\/path>/g,
        )
        ?.map((entry) => {
          const match =
            /<path d="([^"]+)" fill="#ecf2f9" fill-opacity="([^"]+)"><\/path>/.exec(
              entry,
            );
          return {
            d: match?.[1] ?? "",
            fill: "#ecf2f9",
            opacity: Number(match?.[2] ?? 0.13),
          };
        }) ?? [],
    heightPaths:
      buildHeightmapSvgPaths(world)
        .match(/<path d="([^"]+)" fill="([^"]+)" data-height="\d+"><\/path>/g)
        ?.map((entry) => {
          const match =
            /<path d="([^"]+)" fill="([^"]+)" data-height="\d+"><\/path>/.exec(
              entry,
            );
          return {
            d: match?.[1] ?? "",
            fill: match?.[2] ?? createHeightColor(20),
          };
        }) ?? [],
    lakeUses: lakeFeatures.map((feature) => feature.id),
    riverPaths: renderable.riverPaths.map((riverPath) => ({
      id: riverPath.river,
      d: riverPath.fillPath,
    })),
    coastlineUses: landFeatures.map((feature) => feature.id),
  };
};
