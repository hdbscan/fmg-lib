import { curveCatmullRom, line } from "d3-shape";
import type { WorldGraphV1 } from "fmg-lib";
import type {
  RenderBurg,
  RenderCell,
  RenderMarker,
  RenderMilitary,
  RenderProvince,
  RenderReligion,
  RenderRiverPath,
  RenderRiverSegment,
  RenderRoute,
  RenderState,
  RenderTerrainFeature,
  RenderZone,
  RenderableWorld,
} from "./types";

const readRange = (
  offsets: Uint32Array,
  valuesLength: number,
  index: number,
): readonly [number, number] => {
  const start = offsets[index] ?? 0;
  const end = offsets[index + 1] ?? valuesLength;
  return [start, end];
};

const calcCellPolygon = (world: WorldGraphV1, cellId: number): Float32Array => {
  const [start, end] = readRange(
    world.cellVertexOffsets,
    world.cellVertices.length,
    cellId,
  );

  const pointCount = end - start;
  const polygon = new Float32Array(pointCount * 2);

  for (let cursor = start, writeIndex = 0; cursor < end; cursor += 1) {
    const vertexId = world.cellVertices[cursor] ?? 0;
    polygon[writeIndex] = world.vertexX[vertexId] ?? 0;
    polygon[writeIndex + 1] = world.vertexY[vertexId] ?? 0;
    writeIndex += 2;
  }

  return polygon;
};

const calcBounds = (
  polygon: Float32Array,
): readonly [number, number, number, number] => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < polygon.length; index += 2) {
    const x = polygon[index] ?? 0;
    const y = polygon[index + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  if (!Number.isFinite(minX)) {
    return [0, 0, 0, 0];
  }

  return [minX, minY, maxX, maxY];
};

const calcPolygonArea = (polygon: Float32Array): number => {
  if (polygon.length < 6) {
    return 0;
  }

  let total = 0;
  for (let index = 0; index < polygon.length; index += 2) {
    const nextIndex = (index + 2) % polygon.length;
    const x0 = polygon[index] ?? 0;
    const y0 = polygon[index + 1] ?? 0;
    const x1 = polygon[nextIndex] ?? 0;
    const y1 = polygon[nextIndex + 1] ?? 0;
    total += x0 * y1 - x1 * y0;
  }

  return Math.abs(total) * 0.5;
};

const RIVER_FLUX_FACTOR = 500;
const RIVER_MAX_FLUX_WIDTH = 1;
const RIVER_LENGTH_FACTOR = 200;
const RIVER_LENGTH_STEP_WIDTH = 1 / RIVER_LENGTH_FACTOR;
const RIVER_LENGTH_PROGRESSION = [1, 1, 2, 3, 5, 8, 13, 21, 34].map(
  (value) => value / RIVER_LENGTH_FACTOR,
);

type RiverPoint = readonly [number, number, number];

const getRiverBorderPoint = (
  world: WorldGraphV1,
  packId: number,
): readonly [number, number] => {
  const x = world.packX[packId] ?? 0;
  const y = world.packY[packId] ?? 0;
  const min = Math.min(y, world.height - y, x, world.width - x);
  if (min === y) {
    return [x, 0];
  }
  if (min === world.height - y) {
    return [x, world.height];
  }
  if (min === x) {
    return [0, y];
  }
  return [world.width, y];
};

const addRiverMeandering = (
  world: WorldGraphV1,
  riverCells: readonly number[],
): RiverPoint[] => {
  if (riverCells.length === 0) {
    return [];
  }

  const points = riverCells.map((packId, index) =>
    packId < 0
      ? getRiverBorderPoint(world, riverCells[index - 1] ?? 0)
      : ([world.packX[packId] ?? 0, world.packY[packId] ?? 0] as const),
  );
  const meandered: RiverPoint[] = [];
  const lastStep = riverCells.length - 1;
  let step = (world.packH[riverCells[0] ?? 0] ?? 0) < 20 ? 1 : 10;

  for (let index = 0; index <= lastStep; index += 1, step += 1) {
    const packId = riverCells[index] ?? -1;
    const [x1, y1] = points[index] ?? [0, 0];
    const flux = packId >= 0 ? (world.packFlow[packId] ?? 0) : 0;
    meandered.push([x1, y1, flux]);
    if (index === lastStep) {
      break;
    }

    const nextPackId = riverCells[index + 1] ?? -1;
    const [x2, y2] = points[index + 1] ?? [x1, y1];
    if (nextPackId === -1) {
      meandered.push([x2, y2, flux]);
      break;
    }

    const dist2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    if (dist2 <= 25 && riverCells.length >= 6) {
      continue;
    }

    const meander = 0.5 + 1 / step + Math.max(0.5 - step / 100, 0);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const sinMeander = Math.sin(angle) * meander;
    const cosMeander = Math.cos(angle) * meander;

    if (step < 20 && (dist2 > 64 || (dist2 > 36 && riverCells.length < 5))) {
      meandered.push(
        [(x1 * 2 + x2) / 3 - sinMeander, (y1 * 2 + y2) / 3 + cosMeander, 0],
        [
          (x1 + x2 * 2) / 3 + sinMeander / 2,
          (y1 + y2 * 2) / 3 - cosMeander / 2,
          0,
        ],
      );
    } else if (dist2 > 25 || riverCells.length < 6) {
      meandered.push([
        (x1 + x2) / 2 - sinMeander,
        (y1 + y2) / 2 + cosMeander,
        0,
      ]);
    }
  }

  return meandered;
};

const getRiverSourceWidth = (flux: number): number =>
  Math.min(flux ** 0.9 / RIVER_FLUX_FACTOR, RIVER_MAX_FLUX_WIDTH);

const getRiverOffset = (
  flux: number,
  pointIndex: number,
  widthFactor: number,
  startingWidth: number,
): number => {
  if (pointIndex === 0) {
    return startingWidth;
  }

  const fluxWidth = Math.min(
    flux ** 0.7 / RIVER_FLUX_FACTOR,
    RIVER_MAX_FLUX_WIDTH,
  );
  const lengthWidth =
    pointIndex * RIVER_LENGTH_STEP_WIDTH +
    (RIVER_LENGTH_PROGRESSION[pointIndex] ??
      RIVER_LENGTH_PROGRESSION[RIVER_LENGTH_PROGRESSION.length - 1] ??
      0);
  return widthFactor * (lengthWidth + fluxWidth) + startingWidth;
};

const buildRiverMaskPath = (points: readonly RiverPoint[]): string => {
  if (points.length === 0) {
    return "";
  }

  const commands = [
    `M${Math.round(points[0]?.[0] ?? 0)},${Math.round(points[0]?.[1] ?? 0)}`,
  ];
  for (let index = 1; index < points.length; index += 1) {
    commands.push(
      `L${Math.round(points[index]?.[0] ?? 0)},${Math.round(
        points[index]?.[1] ?? 0,
      )}`,
    );
  }
  return commands.join(" ");
};

const riverFillLine = line<[number, number]>().curve(
  curveCatmullRom.alpha(0.1),
);

const roundPath = (path: string, factor: number): string =>
  path.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return value;
    }
    return `${Math.round(numeric * factor) / factor}`;
  });

const buildRiverFillPath = (
  points: readonly RiverPoint[],
  widthFactor: number,
  startingWidth: number,
): string => {
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  let flux = 0;

  for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
    const [x0, y0] = points[pointIndex - 1] ?? points[pointIndex] ?? [0, 0, 0];
    const [x1, y1, pointFlux] = points[pointIndex] ?? [0, 0, 0];
    const [x2, y2] = points[pointIndex + 1] ?? points[pointIndex] ?? [0, 0, 0];
    if (pointFlux > flux) {
      flux = pointFlux;
    }

    const offset = getRiverOffset(flux, pointIndex, widthFactor, startingWidth);
    const angle = Math.atan2(y0 - y2, x0 - x2);
    const sinOffset = Math.sin(angle) * offset;
    const cosOffset = Math.cos(angle) * offset;
    left.push([x1 - sinOffset, y1 + cosOffset]);
    right.push([x1 + sinOffset, y1 - cosOffset]);
  }

  const rightPath = riverFillLine([...right].reverse()) ?? "";
  const leftPath = riverFillLine(left) ?? "";
  const leftCurve = leftPath.includes("C")
    ? leftPath.slice(leftPath.indexOf("C"))
    : leftPath;
  return roundPath(`${rightPath}${leftCurve}`, 10);
};

const collectTerrainFeatures = (
  world: WorldGraphV1,
): readonly RenderTerrainFeature[] => {
  const vertexCells: number[][] = Array.from(
    { length: world.packVertexX.length },
    () => [],
  );
  for (let packId = 0; packId < world.packCellCount; packId += 1) {
    const [start, end] = readRange(
      world.packCellVertexOffsets,
      world.packCellVertices.length,
      packId,
    );
    for (let cursor = start; cursor < end; cursor += 1) {
      const vertexId = world.packCellVertices[cursor] ?? 0;
      const touched = vertexCells[vertexId];
      if (touched && touched[touched.length - 1] !== packId) {
        touched.push(packId);
      }
    }
  }

  const isFeatureBorderCell = (featureId: number, packId: number): boolean => {
    const [vertexStart, vertexEnd] = readRange(
      world.packCellVertexOffsets,
      world.packCellVertices.length,
      packId,
    );
    for (let cursor = vertexStart; cursor < vertexEnd; cursor += 1) {
      const vertexId = world.packCellVertices[cursor] ?? 0;
      const x = world.packVertexX[vertexId] ?? 0;
      const y = world.packVertexY[vertexId] ?? 0;
      if (x <= 0 || y <= 0 || x >= world.width || y >= world.height) {
        return true;
      }
    }

    const [neighborStart, neighborEnd] = readRange(
      world.packNeighborOffsets,
      world.packNeighbors.length,
      packId,
    );
    for (let cursor = neighborStart; cursor < neighborEnd; cursor += 1) {
      const neighborId = world.packNeighbors[cursor] ?? -1;
      if (neighborId < 0) {
        return true;
      }
      if ((world.packCellsFeatureId[neighborId] ?? 0) !== featureId) {
        return true;
      }
    }

    return false;
  };

  const normalizeFeatureChain = (
    featureId: number,
    vertexChain: Uint32Array | null,
  ): Uint32Array | null => {
    if (!vertexChain || vertexChain.length === 0) {
      return null;
    }

    let startCell = world.packFeatureFirstCell[featureId] ?? 0;
    if (!isFeatureBorderCell(featureId, startCell)) {
      for (let packId = 0; packId < world.packCellCount; packId += 1) {
        if ((world.packCellsFeatureId[packId] ?? 0) !== featureId) {
          continue;
        }
        if (isFeatureBorderCell(featureId, packId)) {
          startCell = packId;
          break;
        }
      }
    }

    const [start, end] = readRange(
      world.packCellVertexOffsets,
      world.packCellVertices.length,
      startCell,
    );
    let startingVertex = -1;
    for (let cursor = start; cursor < end; cursor += 1) {
      const vertexId = world.packCellVertices[cursor] ?? -1;
      if (
        vertexId >= 0 &&
        (vertexCells[vertexId] ?? []).some(
          (packId) => (world.packCellsFeatureId[packId] ?? 0) !== featureId,
        )
      ) {
        startingVertex = vertexId;
        break;
      }
    }

    if (startingVertex < 0) {
      return vertexChain;
    }

    const chain = Array.from(vertexChain);
    const startIndex = chain.indexOf(startingVertex);
    if (startIndex < 0) {
      return vertexChain;
    }

    const rotated = chain.slice(startIndex).concat(chain.slice(0, startIndex));

    const cellVertices = Array.from(world.packCellVertices.slice(start, end));
    const vertexIndexInCell = cellVertices.indexOf(startingVertex);
    if (vertexIndexInCell < 0) {
      return Uint32Array.from(rotated);
    }

    const nextCellVertex =
      cellVertices[(vertexIndexInCell + 1) % cellVertices.length] ?? -1;
    const previousCellVertex =
      cellVertices[
        (vertexIndexInCell - 1 + cellVertices.length) % cellVertices.length
      ] ?? -1;

    if (rotated[1] === nextCellVertex || rotated[1] !== previousCellVertex) {
      return Uint32Array.from(rotated);
    }

    return Uint32Array.from([
      rotated[0] ?? startingVertex,
      ...rotated.slice(1).reverse(),
    ]);
  };

  const traceExactFeatureVertexChain = (
    featureId: number,
  ): Uint32Array | null => {
    let startCell = world.packFeatureFirstCell[featureId] ?? 0;
    if (!isFeatureBorderCell(featureId, startCell)) {
      for (let packId = 0; packId < world.packCellCount; packId += 1) {
        if ((world.packCellsFeatureId[packId] ?? 0) !== featureId) {
          continue;
        }
        if (isFeatureBorderCell(featureId, packId)) {
          startCell = packId;
          break;
        }
      }
    }

    const [start, end] = readRange(
      world.packCellVertexOffsets,
      world.packCellVertices.length,
      startCell,
    );
    let startingVertex = -1;
    for (let cursor = start; cursor < end; cursor += 1) {
      const vertexId = world.packCellVertices[cursor] ?? -1;
      if (vertexId < 0) {
        continue;
      }
      const [cellStart, cellEnd] = readRange(
        world.packVertexCellOffsets,
        world.packVertexCells.length,
        vertexId,
      );
      const hasDifferentType = Array.from(
        world.packVertexCells.slice(cellStart, cellEnd),
      ).some((packId) => (world.packCellsFeatureId[packId] ?? 0) !== featureId);
      if (hasDifferentType) {
        startingVertex = vertexId;
        break;
      }
    }

    if (startingVertex < 0) {
      return normalizeFeatureChain(featureId, null);
    }

    const chain: number[] = [];
    let next = startingVertex;
    const maxIterations = Math.max(1, world.packVertexX.length);
    for (
      let iteration = 0;
      iteration === 0 || next !== startingVertex;
      iteration += 1
    ) {
      const previous = chain.length > 0 ? (chain[chain.length - 1] ?? -1) : -1;
      const current = next;
      chain.push(current);

      const [cellStart, cellEnd] = readRange(
        world.packVertexCellOffsets,
        world.packVertexCells.length,
        current,
      );
      const [neighborStart, neighborEnd] = readRange(
        world.packVertexNeighborOffsets,
        world.packVertexNeighbors.length,
        current,
      );
      const cells = Array.from(world.packVertexCells.slice(cellStart, cellEnd));
      const neighbors = Array.from(
        world.packVertexNeighbors.slice(neighborStart, neighborEnd),
      );
      const c1 =
        cells[0] !== undefined &&
        (world.packCellsFeatureId[cells[0]] ?? 0) === featureId;
      const c2 =
        cells[1] !== undefined &&
        (world.packCellsFeatureId[cells[1]] ?? 0) === featureId;
      const c3 =
        cells[2] !== undefined &&
        (world.packCellsFeatureId[cells[2]] ?? 0) === featureId;
      const v1 = neighbors[0] ?? current;
      const v2 = neighbors[1] ?? current;
      const v3 = neighbors[2] ?? current;

      if (v1 !== previous && c1 !== c2) {
        next = v1;
      } else if (v2 !== previous && c2 !== c3) {
        next = v2;
      } else if (v3 !== previous && c1 !== c3) {
        next = v3;
      } else {
        break;
      }

      if (next === current || iteration >= maxIterations) {
        break;
      }
    }

    return chain.length >= 3 ? Uint32Array.from(chain) : null;
  };

  const terrainFeatures: RenderTerrainFeature[] = [];

  for (let featureId = 1; featureId <= world.packFeatureCount; featureId += 1) {
    const featureType = world.packFeatureType[featureId] ?? 0;
    if (featureType !== 2 && featureType !== 3) {
      continue;
    }

    const rings: Float32Array[] = [];
    let largestChain: Uint32Array | null = null;
    let area = 0;

    const [chainStart, chainEnd] = readRange(
      world.packFeatureChainOffsets,
      Math.max(world.packFeatureVertexOffsets.length - 1, 0),
      featureId - 1,
    );
    for (let chainId = chainStart; chainId < chainEnd; chainId += 1) {
      const [vertexStart, vertexEnd] = readRange(
        world.packFeatureVertexOffsets,
        world.packFeatureVertices.length,
        chainId,
      );
      if (vertexEnd - vertexStart < 3) {
        continue;
      }

      const vertexIds = world.packFeatureVertices.slice(vertexStart, vertexEnd);
      if (!largestChain || vertexIds.length > largestChain.length) {
        largestChain = vertexIds;
      }
      const polygon = new Float32Array(vertexIds.length * 2);
      for (let index = 0; index < vertexIds.length; index += 1) {
        const vertexId = vertexIds[index] ?? 0;
        polygon[index * 2] = world.packVertexX[vertexId] ?? 0;
        polygon[index * 2 + 1] = world.packVertexY[vertexId] ?? 0;
      }
      rings.push(polygon);
      area += calcPolygonArea(polygon);
    }

    if (rings.length === 0) {
      continue;
    }

    const [shorelineStart, shorelineEnd] = readRange(
      world.packFeatureShorelineOffsets,
      world.packFeatureShoreline.length,
      featureId,
    );

    terrainFeatures.push({
      id: featureId,
      type: featureType,
      rings,
      pathVertexChain:
        featureType === 3
          ? traceExactFeatureVertexChain(featureId)
          : normalizeFeatureChain(featureId, largestChain),
      area,
      height: world.packH[world.packFeatureFirstCell[featureId] ?? 0] ?? 0,
      group: world.packFeatureGroup[featureId] ?? 0,
      shorelinePackIds: world.packFeatureShoreline.slice(
        shorelineStart,
        shorelineEnd,
      ),
    });
  }

  terrainFeatures.sort((left, right) => right.area - left.area);
  return terrainFeatures;
};

const collectRiverSegments = (
  world: WorldGraphV1,
): readonly [readonly RenderRiverSegment[], readonly RenderRiverPath[]] => {
  const segments: RenderRiverSegment[] = [];
  const paths: RenderRiverPath[] = [];

  if (world.packRiverCellOffsets.length > 1) {
    const defaultWidthFactor = 1 / (world.requestedCells / 10000) ** 0.25;
    const mainStemWidthFactor = defaultWidthFactor * 1.2;
    for (
      let riverIndex = 0;
      riverIndex < world.packRiverCellOffsets.length - 1;
      riverIndex += 1
    ) {
      const start = world.packRiverCellOffsets[riverIndex] ?? 0;
      const end = world.packRiverCellOffsets[riverIndex + 1] ?? start;
      const riverCells = Array.from(world.packRiverCells.slice(start, end));
      if (riverCells.length < 2) {
        continue;
      }

      const sourcePackId = riverCells.find((packId) => packId >= 0) ?? -1;
      if (sourcePackId < 0) {
        continue;
      }

      const meandered = addRiverMeandering(world, riverCells);
      const maskPath = buildRiverMaskPath(meandered);
      const widthFactor = mainStemWidthFactor;
      const startingWidth = getRiverSourceWidth(
        world.packFlow[sourcePackId] ?? 0,
      );
      const fillPath = buildRiverFillPath(
        meandered,
        widthFactor,
        startingWidth,
      );
      if (maskPath) {
        paths.push({
          river: world.packRiver[sourcePackId] ?? 0,
          maskPath,
          fillPath,
        });
      }
      for (let pointIndex = 1; pointIndex < meandered.length; pointIndex += 1) {
        const previous = meandered[pointIndex - 1];
        const current = meandered[pointIndex];
        if (!previous || !current) {
          continue;
        }

        segments.push({
          river: world.packRiver[sourcePackId] ?? 0,
          fromX: previous[0],
          fromY: previous[1],
          toX: current[0],
          toY: current[1],
          width: getRiverOffset(
            Math.max(previous[2], current[2]),
            pointIndex,
            widthFactor,
            startingWidth,
          ),
        });
      }
    }

    if (segments.length > 0) {
      return [segments, paths];
    }
  }

  for (let packId = 0; packId < world.packCellCount; packId += 1) {
    const gridCellId = world.packToGrid[packId] ?? 0;
    const river = world.packRiver[packId] ?? world.cellsRiver[gridCellId] ?? 0;
    if (river <= 0) {
      continue;
    }

    const [neighborStart, neighborEnd] = readRange(
      world.packNeighborOffsets,
      world.packNeighbors.length,
      packId,
    );
    for (
      let neighborIndex = neighborStart;
      neighborIndex < neighborEnd;
      neighborIndex += 1
    ) {
      const neighborPackId = world.packNeighbors[neighborIndex] ?? -1;
      if (neighborPackId < 0 || neighborPackId <= packId) {
        continue;
      }

      const neighborGridCellId = world.packToGrid[neighborPackId] ?? 0;
      const neighborRiver =
        world.packRiver[neighborPackId] ??
        world.cellsRiver[neighborGridCellId] ??
        0;
      if (neighborRiver !== river) {
        continue;
      }

      segments.push({
        river,
        fromX: world.packX[packId] ?? 0,
        fromY: world.packY[packId] ?? 0,
        toX: world.packX[neighborPackId] ?? 0,
        toY: world.packY[neighborPackId] ?? 0,
        width: 1.15,
      });
    }
  }

  return [segments, paths];
};

const collectStates = (world: WorldGraphV1): readonly RenderState[] => {
  const states: RenderState[] = [];

  for (let stateId = 1; stateId <= world.stateCount; stateId += 1) {
    const centerBurgId = world.stateCenterBurg[stateId] ?? 0;
    const centerCell =
      centerBurgId > 0
        ? (world.burgCell[centerBurgId] ?? 0)
        : (world.provinceCenterCell[stateId] ?? 0);

    states.push({
      id: stateId,
      centerCell,
      centerX: world.cellsX[centerCell] ?? 0,
      centerY: world.cellsY[centerCell] ?? 0,
      culture: world.stateCulture[stateId] ?? 0,
      form: world.stateForm[stateId] ?? 0,
      cells: world.stateCells[stateId] ?? 0,
    });
  }

  return states;
};

const createStateCenterMap = (
  states: readonly RenderState[],
): ReadonlyMap<number, readonly [number, number]> => {
  const map = new Map<number, readonly [number, number]>();

  for (const state of states) {
    map.set(state.id, [state.centerX, state.centerY]);
  }

  return map;
};

const collectRoutes = (
  world: WorldGraphV1,
  stateCenters: ReadonlyMap<number, readonly [number, number]>,
): readonly RenderRoute[] => {
  const routes: RenderRoute[] = [];

  for (let routeId = 1; routeId <= world.routeCount; routeId += 1) {
    const fromState = world.routeFromState[routeId] ?? 0;
    const toState = world.routeToState[routeId] ?? 0;
    const fromCenter = stateCenters.get(fromState) ?? [0, 0];
    const toCenter = stateCenters.get(toState) ?? [0, 0];

    routes.push({
      id: routeId,
      fromState,
      toState,
      kind: world.routeKind[routeId] ?? 0,
      weight: world.routeWeight[routeId] ?? 0,
      fromX: fromCenter[0],
      fromY: fromCenter[1],
      toX: toCenter[0],
      toY: toCenter[1],
    });
  }

  return routes;
};

const collectProvinces = (world: WorldGraphV1): readonly RenderProvince[] => {
  const provinces: RenderProvince[] = [];

  for (let provinceId = 1; provinceId <= world.provinceCount; provinceId += 1) {
    provinces.push({
      id: provinceId,
      state: world.provinceState[provinceId] ?? 0,
      centerCell: world.provinceCenterCell[provinceId] ?? 0,
      cells: world.provinceCells[provinceId] ?? 0,
    });
  }

  return provinces;
};

const collectReligions = (world: WorldGraphV1): readonly RenderReligion[] => {
  const religions: RenderReligion[] = [];

  for (let religionId = 1; religionId <= world.religionCount; religionId += 1) {
    religions.push({
      id: religionId,
      seedCell: world.religionSeedCell[religionId] ?? 0,
      type: world.religionType[religionId] ?? 0,
      size: world.religionSize[religionId] ?? 0,
    });
  }

  return religions;
};

const collectBurgs = (world: WorldGraphV1): readonly RenderBurg[] => {
  const burgs: RenderBurg[] = [];

  for (let burgId = 1; burgId <= world.burgCount; burgId += 1) {
    const cell = world.burgCell[burgId] ?? 0;
    burgs.push({
      id: burgId,
      cell,
      x: world.burgX[burgId] ?? world.cellsX[cell] ?? 0,
      y: world.burgY[burgId] ?? world.cellsY[cell] ?? 0,
      population: world.burgPopulation[burgId] ?? 0,
      culture: world.burgCulture[burgId] ?? 0,
      capital: world.burgCapital[burgId] ?? 0,
      port: world.burgPort[burgId] ?? 0,
    });
  }

  return burgs;
};

const collectMilitary = (world: WorldGraphV1): readonly RenderMilitary[] => {
  const military: RenderMilitary[] = [];

  for (let militaryId = 1; militaryId <= world.militaryCount; militaryId += 1) {
    const cell = world.militaryCell[militaryId] ?? 0;
    military.push({
      id: militaryId,
      cell,
      x: world.cellsX[cell] ?? 0,
      y: world.cellsY[cell] ?? 0,
      state: world.militaryState[militaryId] ?? 0,
      type: world.militaryType[militaryId] ?? 0,
      strength: world.militaryStrength[militaryId] ?? 0,
    });
  }

  return military;
};

const collectMarkers = (world: WorldGraphV1): readonly RenderMarker[] => {
  const markers: RenderMarker[] = [];

  for (let markerId = 1; markerId <= world.markerCount; markerId += 1) {
    const cell = world.markerCell[markerId] ?? 0;
    markers.push({
      id: markerId,
      cell,
      x: world.cellsX[cell] ?? 0,
      y: world.cellsY[cell] ?? 0,
      type: world.markerType[markerId] ?? 0,
      strength: world.markerStrength[markerId] ?? 0,
    });
  }

  return markers;
};

const collectZones = (world: WorldGraphV1): readonly RenderZone[] => {
  const zones: RenderZone[] = [];

  for (let zoneId = 1; zoneId <= world.zoneCount; zoneId += 1) {
    zones.push({
      id: zoneId,
      seedCell: world.zoneSeedCell[zoneId] ?? 0,
      type: world.zoneType[zoneId] ?? 0,
      cells: world.zoneCells[zoneId] ?? 0,
    });
  }

  return zones;
};

const calcFocusBounds = (
  cells: readonly RenderCell[],
  landCellIds: readonly number[],
  worldWidth: number,
  worldHeight: number,
): RenderableWorld["focusBounds"] => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const focusCellIds =
    landCellIds.length > 0 ? landCellIds : cells.map((cell) => cell.id);

  for (const cellId of focusCellIds) {
    const cell = cells[cellId];
    if (!cell) {
      continue;
    }

    minX = Math.min(minX, cell.bboxMinX);
    minY = Math.min(minY, cell.bboxMinY);
    maxX = Math.max(maxX, cell.bboxMaxX);
    maxY = Math.max(maxY, cell.bboxMaxY);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return {
      minX: 0,
      minY: 0,
      maxX: worldWidth,
      maxY: worldHeight,
    };
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const padX = Math.max(20, spanX * 0.05);
  const padY = Math.max(20, spanY * 0.05);

  return {
    minX: Math.max(0, minX - padX),
    minY: Math.max(0, minY - padY),
    maxX: Math.min(worldWidth, maxX + padX),
    maxY: Math.min(worldHeight, maxY + padY),
  };
};

export const buildRenderableWorld = (world: WorldGraphV1): RenderableWorld => {
  const cells: RenderCell[] = [];
  const landCellIds: number[] = [];
  const waterCellIds: number[] = [];

  for (let cellId = 0; cellId < world.cellCount; cellId += 1) {
    const polygon = calcCellPolygon(world, cellId);
    const [minX, minY, maxX, maxY] = calcBounds(polygon);
    const [neighborStart, neighborEnd] = readRange(
      world.cellNeighborOffsets,
      world.cellNeighbors.length,
      cellId,
    );

    const neighbors = world.cellNeighbors.slice(neighborStart, neighborEnd);
    const feature = world.cellsFeature[cellId] ?? 0;

    if (feature === 1) {
      landCellIds.push(cellId);
    } else {
      waterCellIds.push(cellId);
    }

    cells.push({
      id: cellId,
      centerX: world.cellsX[cellId] ?? 0,
      centerY: world.cellsY[cellId] ?? 0,
      polygon,
      bboxMinX: minX,
      bboxMinY: minY,
      bboxMaxX: maxX,
      bboxMaxY: maxY,
      neighbors,
      feature,
      featureId: world.cellsFeatureId[cellId] ?? 0,
      biome: world.cellsBiome[cellId] ?? 0,
      river: world.cellsRiver[cellId] ?? 0,
      state: world.cellsState[cellId] ?? 0,
      province: world.cellsProvince[cellId] ?? 0,
      religion: world.cellsReligion[cellId] ?? 0,
      culture: world.cellsCulture[cellId] ?? 0,
      zone: world.cellsZone[cellId] ?? 0,
      burg: world.cellsBurg[cellId] ?? 0,
      military: world.cellsMilitary[cellId] ?? 0,
    });
  }

  const states = collectStates(world);
  const stateCenters = createStateCenterMap(states);
  const [riverSegments, riverPaths] = collectRiverSegments(world);

  return {
    source: world,
    width: world.width,
    height: world.height,
    focusBounds: calcFocusBounds(cells, landCellIds, world.width, world.height),
    cells,
    landCellIds: Uint32Array.from(landCellIds),
    waterCellIds: Uint32Array.from(waterCellIds),
    states,
    routes: collectRoutes(world, stateCenters),
    provinces: collectProvinces(world),
    religions: collectReligions(world),
    military: collectMilitary(world),
    markers: collectMarkers(world),
    zones: collectZones(world),
    burgs: collectBurgs(world),
    terrainFeatures: collectTerrainFeatures(world),
    riverSegments,
    riverPaths,
  };
};
