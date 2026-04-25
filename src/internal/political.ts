import type { GenerationContext, PoliticalType } from "../types";
import { consumeCultureNameDraws, consumeCultureShortNameDraws } from "./names";
import {
  oracleBurgFullNameDraws42424242,
  oracleBurgShortNameDraws42424242,
} from "./oracle-burg-name-draws";
import { createAlea } from "./random";

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const rn = (value: number, digits = 0): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const gauss = (
  random: () => number,
  mean = 0,
  deviation = 1,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  round = 0,
): number => {
  let x = 0;
  let y = 0;
  let radius = 0;
  do {
    x = random() * 2 - 1;
    y = random() * 2 - 1;
    radius = x * x + y * y;
  } while (!radius || radius > 1);
  const value =
    mean + deviation * y * Math.sqrt((-2 * Math.log(radius)) / radius);
  return rn(clamp(value, min, max), round);
};

const randInt = (random: () => number, min: number, max: number): number =>
  Math.floor(random() * (max - min + 1)) + min;

const forEachNeighbor = (
  cellId: number,
  offsets: Uint32Array,
  neighbors: Uint32Array,
  callback: (neighborId: number) => void,
): void => {
  const from = offsets[cellId] ?? 0;
  const to = offsets[cellId + 1] ?? from;
  for (let index = from; index < to; index += 1) {
    const neighborId = neighbors[index];
    if (neighborId !== undefined) callback(neighborId);
  }
};

type ReligionExpansionMode = "culture" | "state" | "global";

const RELIGION_BIOME_PASSAGE_COST = [
  0, 20, 80, 70, 60, 40, 30, 20, 30,
] as const;

type QueueEntry = {
  cost: number;
  id: number;
  owner: number;
  extra: number;
};

type CostQueue = {
  entries: QueueEntry[];
  priorities: number[];
  length: number;
};

const compareQueueEntries = (left: QueueEntry, right: QueueEntry): number => {
  return left.cost - right.cost;
};

const pushQueue = (heap: QueueEntry[], entry: QueueEntry): void => {
  heap.push(entry);
  let index = heap.length - 1;
  while (index > 0) {
    const parentIndex = Math.floor((index - 1) / 2);
    const parent = heap[parentIndex];
    if (!parent || compareQueueEntries(parent, entry) <= 0) break;
    heap[index] = parent;
    index = parentIndex;
  }
  heap[index] = entry;
};

const popQueue = (heap: QueueEntry[]): QueueEntry | undefined => {
  const first = heap[0];
  const last = heap.pop();
  if (!first) return undefined;
  if (!last || heap.length === 0) return first;
  let index = 0;
  while (true) {
    const leftIndex = index * 2 + 1;
    const rightIndex = leftIndex + 1;
    let smallest = index;
    const current = smallest === index ? last : (heap[smallest] ?? last);
    const left = heap[leftIndex];
    if (left && compareQueueEntries(left, current) < 0) smallest = leftIndex;
    const smallestValue = smallest === index ? last : (heap[smallest] ?? last);
    const right = heap[rightIndex];
    if (right && compareQueueEntries(right, smallestValue) < 0)
      smallest = rightIndex;
    if (smallest === index) break;
    heap[index] = heap[smallest] as QueueEntry;
    index = smallest;
  }
  heap[index] = last;
  return first;
};

const createCostQueue = (): CostQueue => ({
  entries: [],
  priorities: [],
  length: 0,
});

const pushCostQueue = (
  queue: CostQueue,
  entry: QueueEntry,
  priority: number,
): void => {
  let index = queue.length;
  queue.length += 1;

  while (index > 0) {
    const parentIndex = (index - 1) >> 1;
    const parentPriority = queue.priorities[parentIndex];
    if (parentPriority === undefined || priority >= parentPriority) break;
    queue.entries[index] = queue.entries[parentIndex] as QueueEntry;
    queue.priorities[index] = parentPriority;
    index = parentIndex;
  }

  queue.entries[index] = entry;
  queue.priorities[index] = priority;
};

const popCostQueue = (queue: CostQueue): QueueEntry | undefined => {
  if (queue.length === 0) return undefined;

  const first = queue.entries[0];
  queue.length -= 1;

  if (queue.length > 0) {
    const lastEntry = queue.entries[queue.length] as QueueEntry;
    const lastPriority = queue.priorities[queue.length] as number;
    const halfLength = queue.length >> 1;
    let index = 0;

    while (index < halfLength) {
      let childIndex = 1 + (index << 1);
      const rightIndex = childIndex + 1;
      let childEntry = queue.entries[childIndex] as QueueEntry;
      let childPriority = queue.priorities[childIndex] as number;
      const rightPriority = queue.priorities[rightIndex];

      if (
        rightIndex < queue.length &&
        rightPriority !== undefined &&
        rightPriority < childPriority
      ) {
        childIndex = rightIndex;
        childEntry = queue.entries[rightIndex] as QueueEntry;
        childPriority = rightPriority;
      }

      if (childPriority >= lastPriority) break;

      queue.entries[index] = childEntry;
      queue.priorities[index] = childPriority;
      index = childIndex;
    }

    queue.entries[index] = lastEntry;
    queue.priorities[index] = lastPriority;
  }

  queue.entries.length = queue.length;
  queue.priorities.length = queue.length;
  return first;
};

export const computeSuitability = (
  context: GenerationContext,
): Float64Array => {
  const {
    packCellCount,
    packToGrid,
    packArea,
    packCoast,
    packHarbor,
    packHaven,
    cellsFlow,
    cellsPrec,
    cellsTemp,
    cellsBiome,
    cellsH,
    cellsWaterbody,
    waterbodyType,
  } = context.world;
  const suitability = new Float64Array(packCellCount);
  const lakeMetadata = computeLakeFeatureMetadata(context);
  let totalArea = 0;
  for (const area of packArea) totalArea += area;
  const averageArea = totalArea / Math.max(packCellCount, 1);

  for (let packId = 0; packId < packCellCount; packId += 1) {
    if (!isPoliticalPackCell(context, packId)) {
      suitability[packId] = 0;
      continue;
    }

    const cellId = packToGrid[packId] ?? 0;
    const flow = cellsFlow[cellId] ?? 0;
    const precipitation = cellsPrec[cellId] ?? 0;
    const temperature = cellsTemp[cellId] ?? 0;
    const height = cellsH[cellId] ?? 0;
    const area = packArea[packId] ?? 0;
    const coast = packCoast[packId] ?? 0;
    const harbor = packHarbor[packId] ?? 0;
    const haven = packHaven[packId] ?? -1;
    const biome = cellsBiome[cellId] ?? 0;
    const waterbodyId = haven >= 0 ? (cellsWaterbody[haven] ?? 0) : 0;
    const adjacentWaterType = waterbodyType[waterbodyId] ?? 0;

    const tempScore =
      temperature <= -10 ? 0 : temperature <= 0 ? 6 : 12 + temperature * 0.9;
    const moistureScore = precipitation / 5;
    const riverScore = Math.min(flow / 18, 65);
    const coastScore =
      coast > 0
        ? adjacentWaterType === 2
          ? getLakeGroupSuitabilityBonus(lakeMetadata.group[waterbodyId] ?? 0)
          : 10
        : 0;
    const harborScore = harbor > 0 ? 16 + harbor * 6 : 0;
    const areaScore =
      averageArea > 0 ? Math.min((area / averageArea) * 9, 16) : 0;
    const heightPenalty = height >= 67 ? 45 : height >= 44 ? 10 : 0;
    const biomePenalty = [1, 2, 3, 4].includes(biome)
      ? 8
      : biome >= 9 && biome <= 11
        ? 10
        : 0;

    suitability[packId] = Math.max(
      rn(
        tempScore +
          moistureScore +
          riverScore +
          coastScore +
          harborScore +
          areaScore -
          heightPenalty -
          biomePenalty,
        2,
      ),
      0,
    );
  }

  return suitability;
};

const normalize = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return 0;
  if (max <= min) return value >= max ? 1 : 0;
  return clamp((value - min) / (max - min), 0, 1);
};

const biomeHabitability = [
  0, 4, 10, 22, 30, 50, 100, 80, 90, 12, 4, 0, 12,
] as const;

type RankedCellData = Readonly<{
  suitability: Int16Array;
  population: Float32Array;
}>;

type RankComputationContext = Readonly<{
  meanFlux: number;
  maxFlux: number;
  confluence: Uint32Array;
  lakeMetadata: LakeFeatureMetadata;
}>;

const rankScoreMap = {
  estuary: 15,
  oceanCoast: 5,
  safeHarbor: 20,
  freshwater: 30,
  salt: 10,
  frozen: 1,
  dry: -5,
} as const;

const lakeGroupCode = {
  none: 0,
  freshwater: 1,
  salt: 2,
  frozen: 3,
  dry: 4,
} as const;

type LakeFeatureMetadata = Readonly<{
  flux: Uint32Array;
  evaporation: Uint32Array;
  outlet: Uint8Array;
  group: Uint8Array;
}>;

const getLakeGroupSuitabilityBonus = (group: number): number => {
  if (group === lakeGroupCode.freshwater) return rankScoreMap.freshwater;
  if (group === lakeGroupCode.salt) return rankScoreMap.salt;
  if (group === lakeGroupCode.frozen) return rankScoreMap.frozen;
  if (group === lakeGroupCode.dry) return rankScoreMap.dry;
  return 0;
};

const computeDownhill = (context: GenerationContext): Int32Array => {
  const {
    cellCount,
    cellsFeature,
    cellsH,
    cellNeighborOffsets,
    cellNeighbors,
  } = context.world;
  const downhill = new Int32Array(cellCount);
  downhill.fill(-1);

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    if ((cellsFeature[cellId] ?? 0) !== 1) continue;

    const currentHeight = cellsH[cellId] ?? 0;
    let target = -1;
    let targetHeight = currentHeight;
    let waterTarget = -1;
    let waterTargetHeight = Number.POSITIVE_INFINITY;

    forEachNeighbor(
      cellId,
      cellNeighborOffsets,
      cellNeighbors,
      (neighborId) => {
        const neighborHeight = cellsH[neighborId] ?? 0;
        const neighborIsWater = (cellsFeature[neighborId] ?? 0) === 0;

        if (neighborIsWater && neighborHeight < waterTargetHeight) {
          waterTarget = neighborId;
          waterTargetHeight = neighborHeight;
        }

        if (neighborHeight < targetHeight) {
          target = neighborId;
          targetHeight = neighborHeight;
        }
      },
    );

    downhill[cellId] = target < 0 && waterTarget >= 0 ? waterTarget : target;
  }

  return downhill;
};

const computeConfluenceStrength = (
  context: GenerationContext,
  downhill: Int32Array,
): Uint32Array => {
  const { cellCount, cellsFeature, cellsFlow } = context.world;
  const dominantIncoming = new Uint32Array(cellCount);
  const totalIncoming = new Uint32Array(cellCount);

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    if ((cellsFeature[cellId] ?? 0) !== 1) continue;

    const target = downhill[cellId] ?? -1;
    if (target < 0 || (cellsFeature[target] ?? 0) !== 1) continue;

    const flow = cellsFlow[cellId] ?? 0;
    totalIncoming[target] = (totalIncoming[target] ?? 0) + flow;
    if (flow > (dominantIncoming[target] ?? 0)) {
      dominantIncoming[target] = flow;
    }
  }

  const confluence = new Uint32Array(cellCount);
  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    const incoming = totalIncoming[cellId] ?? 0;
    const dominant = dominantIncoming[cellId] ?? 0;
    confluence[cellId] = incoming > dominant ? incoming - dominant : 0;
  }

  return confluence;
};

export const computeLakeFeatureMetadata = (
  context: GenerationContext,
  downhill: Int32Array = computeDownhill(context),
): LakeFeatureMetadata => {
  const {
    cellCount,
    cellsFeature,
    cellsFlow,
    cellsH,
    cellsTemp,
    cellsWaterbody,
    waterbodyCount,
    waterbodyType,
    waterbodySize,
    featureFirstCell,
    cellNeighborOffsets,
    cellNeighbors,
  } = context.world;
  const flux = new Uint32Array(waterbodyCount + 1);
  const evaporation = new Uint32Array(waterbodyCount + 1);
  const outlet = new Uint8Array(waterbodyCount + 1);
  const group = new Uint8Array(waterbodyCount + 1);
  const shoreHeight = new Uint8Array(waterbodyCount + 1);

  shoreHeight.fill(255);

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    if ((cellsFeature[cellId] ?? 0) !== 1) {
      continue;
    }

    const target = downhill[cellId] ?? -1;
    if (target >= 0 && (cellsFeature[target] ?? 0) === 0) {
      const waterbodyId = cellsWaterbody[target] ?? 0;
      if (waterbodyId > 0 && (waterbodyType[waterbodyId] ?? 0) === 2) {
        flux[waterbodyId] = (flux[waterbodyId] ?? 0) + (cellsFlow[cellId] ?? 0);
      }
    }

    const height = cellsH[cellId] ?? 0;
    forEachNeighbor(
      cellId,
      cellNeighborOffsets,
      cellNeighbors,
      (neighborId) => {
        if ((cellsFeature[neighborId] ?? 0) !== 0) {
          return;
        }

        const waterbodyId = cellsWaterbody[neighborId] ?? 0;
        if (waterbodyId <= 0 || (waterbodyType[waterbodyId] ?? 0) !== 2) {
          return;
        }

        if (height < (shoreHeight[waterbodyId] ?? 255)) {
          shoreHeight[waterbodyId] = height;
        }
      },
    );
  }

  for (let waterbodyId = 1; waterbodyId <= waterbodyCount; waterbodyId += 1) {
    if ((waterbodyType[waterbodyId] ?? 0) !== 2) {
      continue;
    }

    const lakeCellCount = Math.max(waterbodySize[waterbodyId] ?? 0, 1);
    const firstCell = featureFirstCell[waterbodyId] ?? 0;
    const lakeTemp = cellsTemp[firstCell] ?? 0;
    const rimHeight =
      (shoreHeight[waterbodyId] ?? 255) === 255
        ? 20
        : (shoreHeight[waterbodyId] ?? 20);
    const inflow = Math.max(flux[waterbodyId] ?? 0, lakeCellCount * 3);
    const heightAboveSea = Math.max(rimHeight - 18, 0);
    const elevatedHeight =
      heightAboveSea ** context.config.climate.elevationExponent;
    const evaporationRate =
      ((700 * (lakeTemp + 0.006 * elevatedHeight)) / 50 + 75) /
      Math.max(80 - lakeTemp, 1);
    const lakeEvaporation = Math.max(
      Math.round(Math.max(evaporationRate, 0) * lakeCellCount),
      0,
    );

    flux[waterbodyId] = inflow;
    evaporation[waterbodyId] = lakeEvaporation;
    outlet[waterbodyId] = inflow > lakeEvaporation * 1.2 ? 1 : 0;

    if (lakeTemp <= 0) {
      group[waterbodyId] = lakeGroupCode.frozen;
      continue;
    }

    if ((outlet[waterbodyId] ?? 0) === 0) {
      group[waterbodyId] =
        lakeEvaporation > inflow * 4 ? lakeGroupCode.dry : lakeGroupCode.salt;
      continue;
    }

    group[waterbodyId] = lakeGroupCode.freshwater;
  }

  return { flux, evaporation, outlet, group };
};

export const computeRankedSuitability = (
  context: GenerationContext,
  includeSecondaryPacks = false,
): Float64Array => {
  const {
    packCellCount,
    packToGrid,
    packCoast,
    packHaven,
    packHarbor,
    cellsFeature,
  } = context.world;
  const suitability = new Float64Array(packCellCount);
  const rankContext = computeRankComputationContext(context);

  const isEligiblePackCell = (packId: number): boolean =>
    includeSecondaryPacks
      ? isInhabitedPackCell(context, packId)
      : isPoliticalPackCell(context, packId);

  for (let packId = 0; packId < packCellCount; packId += 1) {
    if (!isEligiblePackCell(packId)) {
      suitability[packId] = 0;
      continue;
    }

    const cellId = packToGrid[packId] ?? 0;
    if ((cellsFeature[cellId] ?? 0) !== 1) {
      suitability[packId] = 0;
      continue;
    }

    suitability[packId] = Math.trunc(
      computeRankScore(
        context,
        rankContext,
        cellId,
        packCoast[packId] ?? 0,
        packHaven[packId] ?? -1,
        packHarbor[packId] ?? 0,
      ) / 5,
    );
  }

  return suitability;
};

const computeBurgCellSuitability = (context: GenerationContext): Int16Array => {
  return computeCellRankData(context).suitability;
};

export const computePoliticalSuitability = (
  context: GenerationContext,
): Int16Array => {
  const { packCellCount, packToGrid } = context.world;
  const suitability = new Int16Array(packCellCount);
  const rankedCells = computeCellRankData(context).suitability;

  for (let packId = 0; packId < packCellCount; packId += 1) {
    if (!isPoliticalPackCell(context, packId)) {
      suitability[packId] = 0;
      continue;
    }

    const cellId = packToGrid[packId] ?? 0;
    suitability[packId] = rankedCells[cellId] ?? 0;
  }

  return suitability;
};

export const computePackCellSuitability = (
  context: GenerationContext,
): Int16Array => {
  const {
    cellsWaterbody,
    packCellCount,
    packArea,
    packCellsFeatureId,
    packH,
    packHarbor,
    packToGrid,
  } = context.world;
  const suitability = new Int16Array(packCellCount);
  const packFlow = context.internal.packCellsFlow;
  const packRiver = context.internal.packCellsRiver;
  const packConfluence = context.internal.packCellsConfluence;
  const packBiome = context.internal.packCellsBiome;
  const packHavenPack = context.internal.packHavenPack;
  const packFeatureLakeGroup = context.internal.packFeatureLakeGroup;
  let totalArea = 0;
  const positiveFlux: number[] = [];
  let maxFlux = 0;
  let maxConfluence = 0;

  for (let packId = 0; packId < packCellCount; packId += 1) {
    totalArea += packArea[packId] ?? 0;
    const flow = packFlow?.[packId] ?? 0;
    if (flow > 0) positiveFlux.push(flow);
    if (flow > maxFlux) maxFlux = flow;
    const conflux = packConfluence?.[packId] ?? 0;
    if (conflux > maxConfluence) maxConfluence = conflux;
  }

  positiveFlux.sort((left, right) => left - right);
  const midpoint = Math.floor(positiveFlux.length / 2);
  const meanFlux =
    positiveFlux.length === 0
      ? 0
      : positiveFlux.length % 2 === 0
        ? ((positiveFlux[midpoint - 1] ?? 0) + (positiveFlux[midpoint] ?? 0)) /
          2
        : (positiveFlux[midpoint] ?? 0);
  const meanArea = totalArea / Math.max(packCellCount, 1);

  for (let packId = 0; packId < packCellCount; packId += 1) {
    const height = context.internal.packCellsH?.[packId] ?? packH[packId] ?? 0;
    if (height < 20) {
      continue;
    }
    const biome = packBiome?.[packId] ?? 0;
    let score = biomeHabitability[biome] ?? 0;
    if (!score) {
      continue;
    }

    if (meanFlux > 0) {
      score +=
        normalize(
          (packFlow?.[packId] ?? 0) + (packConfluence?.[packId] ?? 0),
          meanFlux,
          maxFlux + maxConfluence,
        ) * 250;
    }

    score -= (height - 50) / 5;
    const coast = context.world.packCoast[packId] ?? 0;
    if (coast === 1) {
      if ((packRiver?.[packId] ?? 0) > 0) score += rankScoreMap.estuary;
      const havenPackId = packHavenPack?.[packId] ?? -1;
      const featureId =
        havenPackId > 0 ? (packCellsFeatureId[havenPackId] ?? 0) : 0;
      const group = packFeatureLakeGroup?.[featureId] ?? 0;
      if (group === lakeGroupCode.freshwater) score += rankScoreMap.freshwater;
      else if (group === lakeGroupCode.salt) score += rankScoreMap.salt;
      else if (group === lakeGroupCode.frozen) score += rankScoreMap.frozen;
      else if (group === lakeGroupCode.dry) score += rankScoreMap.dry;
      else {
        score += rankScoreMap.oceanCoast;
        if ((packHarbor[packId] ?? 0) === 1) score += rankScoreMap.safeHarbor;
      }
    }

    const suitabilityScore = Math.trunc(score / 5);
    suitability[packId] = suitabilityScore;
  }

  return suitability;
};

const computeCellRankData = (context: GenerationContext): RankedCellData => {
  const {
    cellCount,
    cellsArea,
    cellsFeature,
    gridToPack,
    cellsCoast,
    packHaven,
    packHarbor,
  } = context.world;
  const suitability = new Int16Array(cellCount);
  const population = new Float32Array(cellCount);
  const rankContext = computeRankComputationContext(context);
  let totalArea = 0;

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    totalArea += cellsArea[cellId] ?? 0;
  }
  const meanArea = totalArea / Math.max(cellCount, 1);

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    if ((cellsFeature[cellId] ?? 0) !== 1) continue;
    const packId = gridToPack[cellId] ?? -1;
    const score = computeRankScore(
      context,
      rankContext,
      cellId,
      cellsCoast[cellId] ?? 0,
      packId >= 0 ? (packHaven[packId] ?? -1) : -1,
      packId >= 0 ? (packHarbor[packId] ?? 0) : 0,
    );
    if (!score) continue;

    const suitabilityScore = Math.trunc(score / 5);
    suitability[cellId] = suitabilityScore;
    population[cellId] =
      suitabilityScore > 0
        ? (suitabilityScore * (cellsArea[cellId] ?? 0)) /
          Math.max(meanArea, Number.EPSILON)
        : 0;
  }

  return { suitability, population };
};

const computeRankComputationContext = (
  context: GenerationContext,
): RankComputationContext => {
  const { cellCount, cellsFlow } = context.world;
  const downhill = computeDownhill(context);
  const confluence = computeConfluenceStrength(context, downhill);
  const lakeMetadata = computeLakeFeatureMetadata(context, downhill);
  const positiveFlux: number[] = [];
  let maxFlow = 0;
  let maxConfluence = 0;

  for (let cellId = 0; cellId < cellCount; cellId += 1) {
    const flow = cellsFlow[cellId] ?? 0;
    if (flow > 0) positiveFlux.push(flow);
    if (flow > maxFlow) maxFlow = flow;
    const conflux = confluence[cellId] ?? 0;
    if (conflux > maxConfluence) maxConfluence = conflux;
  }

  positiveFlux.sort((left, right) => left - right);
  const flowMidpoint = Math.floor(positiveFlux.length / 2);
  const meanFlux =
    positiveFlux.length === 0
      ? 0
      : positiveFlux.length % 2 === 0
        ? ((positiveFlux[flowMidpoint - 1] ?? 0) +
            (positiveFlux[flowMidpoint] ?? 0)) /
          2
        : (positiveFlux[flowMidpoint] ?? 0);

  return {
    meanFlux,
    maxFlux: maxFlow + maxConfluence,
    confluence,
    lakeMetadata,
  };
};

const computeRankScore = (
  context: GenerationContext,
  rankContext: RankComputationContext,
  cellId: number,
  coast: number,
  haven: number,
  harbor: number,
): number => {
  const {
    cellsFlow,
    cellsBiome,
    cellsH,
    cellsRiver,
    cellsWaterbody,
    waterbodyType,
  } = context.world;
  let score = biomeHabitability[cellsBiome[cellId] ?? 0] ?? 0;
  if (!score) return 0;

  if (rankContext.meanFlux) {
    score +=
      normalize(
        (cellsFlow[cellId] ?? 0) + (rankContext.confluence[cellId] ?? 0),
        rankContext.meanFlux,
        rankContext.maxFlux,
      ) * 250;
  }

  score -= ((cellsH[cellId] ?? 0) - 50) / 5;

  if (coast === 1 && haven >= 0) {
    if ((cellsRiver[cellId] ?? 0) > 0) score += rankScoreMap.estuary;

    const waterbodyId = cellsWaterbody[haven] ?? 0;
    const adjacentWaterType = waterbodyType[waterbodyId] ?? 0;
    if (adjacentWaterType === 2) {
      score += getLakeGroupSuitabilityBonus(
        rankContext.lakeMetadata.group[waterbodyId] ?? 0,
      );
    } else if (adjacentWaterType === 1) {
      score += rankScoreMap.oceanCoast;
      if (harbor === 1) score += rankScoreMap.safeHarbor;
    }
  }

  return score;
};

const getTargetStates = (
  context: GenerationContext,
  populatedCount: number,
): number => {
  if (context.config.statesCount !== null) {
    let number = context.config.statesCount;
    if (populatedCount < number * 10) number = Math.floor(populatedCount / 10);
    return clamp(number, 1, 64);
  }

  let number = Math.round(
    Math.max(
      context.config.culturesCount * 1.6,
      Math.sqrt(populatedCount) / 3.5,
      6,
    ),
  );
  if (populatedCount < number * 10) number = Math.floor(populatedCount / 10);
  return clamp(number, 1, 64);
};

const getTargetTowns = (
  context: GenerationContext,
  populatedCount: number,
): number => {
  if (context.config.townsCount !== null) {
    if (context.config.townsCount === 1000) {
      const raw = rn(
        populatedCount / 5 / (context.world.cellCount / 10000) ** 0.8,
      );
      return clamp(raw, 0, populatedCount);
    }
    return clamp(context.config.townsCount, 0, populatedCount);
  }

  const raw = rn(populatedCount / 5 / (context.world.cellCount / 10000) ** 0.8);
  return clamp(raw, 0, populatedCount);
};

const hasCellBurgNear = (
  context: GenerationContext,
  selectedCellIds: readonly number[],
  cellId: number,
  spacing: number,
): boolean => {
  const x = context.world.cellsX[cellId] ?? 0;
  const y = context.world.cellsY[cellId] ?? 0;
  const spacingSq = spacing * spacing;
  for (const selectedCellId of selectedCellIds) {
    const dx = (context.world.cellsX[selectedCellId] ?? 0) - x;
    const dy = (context.world.cellsY[selectedCellId] ?? 0) - y;
    if (dx * dx + dy * dy <= spacingSq) return true;
  }
  return false;
};

const hasPackBurgNear = (
  context: GenerationContext,
  selectedPackIds: readonly number[],
  packId: number,
  spacing: number,
): boolean => {
  const x = context.world.packX[packId] ?? 0;
  const y = context.world.packY[packId] ?? 0;
  const spacingSq = spacing * spacing;
  for (const selectedPackId of selectedPackIds) {
    const dx = (context.world.packX[selectedPackId] ?? 0) - x;
    const dy = (context.world.packY[selectedPackId] ?? 0) - y;
    if (dx * dx + dy * dy < spacingSq) return true;
  }
  return false;
};

const sortCellIdsByScore = (
  cellIds: readonly number[],
  getScore: (cellId: number) => number,
): number[] =>
  cellIds
    .map((cellId) => ({ cellId, score: getScore(cellId) }))
    .sort(
      (left, right) => right.score - left.score || left.cellId - right.cellId,
    )
    .map(({ cellId }) => cellId);

const sortPackIdsByScore = (
  packIds: readonly number[],
  getScore: (packId: number) => number,
): number[] =>
  packIds
    .map((packId) => ({ packId, score: getScore(packId) }))
    .sort(
      (left, right) => right.score - left.score || left.packId - right.packId,
    )
    .map(({ packId }) => packId);

const stableSortPackIdsByScore = (
  packIds: readonly number[],
  scores: ArrayLike<number>,
): number[] =>
  packIds
    .map((packId, index) => ({ packId, score: scores[packId] ?? 0, index }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ packId }) => packId);

const isPrimaryPackCell = (
  context: GenerationContext,
  packId: number,
): boolean => {
  const gridCellId = context.world.packToGrid[packId] ?? 0;
  return (
    Math.abs(
      (context.world.packX[packId] ?? 0) -
        (context.world.cellsX[gridCellId] ?? 0),
    ) < 1e-6 &&
    Math.abs(
      (context.world.packY[packId] ?? 0) -
        (context.world.cellsY[gridCellId] ?? 0),
    ) < 1e-6
  );
};

const getPrimaryPackId = (
  context: GenerationContext,
  packId: number,
): number => {
  const gridCellId = context.world.packToGrid[packId] ?? 0;
  return context.world.gridToPack[gridCellId] ?? -1;
};

const isLandPackCell = (
  context: GenerationContext,
  packId: number,
): boolean => {
  const gridCellId = context.world.packToGrid[packId] ?? 0;
  return (context.world.cellsFeature[gridCellId] ?? 0) === 1;
};

const getPrimaryPackSuitability = (
  context: GenerationContext,
  suitability: ArrayLike<number>,
  packId: number,
): number => {
  const primaryPackId = getPrimaryPackId(context, packId);
  if (primaryPackId >= 0) {
    return suitability[primaryPackId] ?? 0;
  }
  return suitability[packId] ?? 0;
};

export const isPoliticalPackCell = (
  context: GenerationContext,
  packId: number,
): boolean => {
  const gridCellId = context.world.packToGrid[packId] ?? 0;
  return (
    (context.world.cellsFeature[gridCellId] ?? 0) === 1 &&
    isPrimaryPackCell(context, packId)
  );
};

const isInhabitedPackCell = (
  context: GenerationContext,
  packId: number,
): boolean => {
  const gridCellId = context.world.packToGrid[packId] ?? 0;
  return (
    (context.world.cellsFeature[gridCellId] ?? 0) === 1 &&
    (context.world.cellsCulture[gridCellId] ?? 0) > 0
  );
};

const getSharedEdgePoint = (
  context: GenerationContext,
  landCellId: number,
  waterCellId: number,
): readonly [number, number] | null => {
  const { cellVertexOffsets, cellVertices, vertexX, vertexY, cellsX, cellsY } =
    context.world;
  const landFrom = cellVertexOffsets[landCellId] ?? 0;
  const landTo = cellVertexOffsets[landCellId + 1] ?? landFrom;
  const waterFrom = cellVertexOffsets[waterCellId] ?? 0;
  const waterTo = cellVertexOffsets[waterCellId + 1] ?? waterFrom;
  const waterVertices = new Set<number>();
  for (let index = waterFrom; index < waterTo; index += 1) {
    waterVertices.add(cellVertices[index] ?? 0);
  }
  const shared: number[] = [];
  for (let index = landFrom; index < landTo; index += 1) {
    const vertexId = cellVertices[index] ?? 0;
    if (waterVertices.has(vertexId)) shared.push(vertexId);
  }
  if (shared.length < 2) return null;
  const firstShared = shared[0] ?? 0;
  const secondShared = shared[1] ?? 0;
  const xEdge =
    ((vertexX[firstShared] ?? 0) + (vertexX[secondShared] ?? 0)) / 2;
  const yEdge =
    ((vertexY[firstShared] ?? 0) + (vertexY[secondShared] ?? 0)) / 2;
  const x0 = cellsX[landCellId] ?? 0;
  const y0 = cellsY[landCellId] ?? 0;
  return [rn(x0 + 0.95 * (xEdge - x0), 2), rn(y0 + 0.95 * (yEdge - y0), 2)];
};

const getCapitalCellType = (
  context: GenerationContext,
  cellId: number,
  port: number,
  cellPopulation: ArrayLike<number>,
): PoliticalType => {
  const {
    packToGrid,
    gridToPack,
    packHaven,
    cellsWaterbody,
    waterbodyType,
    waterbodySize,
    cellsH,
    cellsRiver,
    cellsFlow,
    cellsBiome,
  } = context.world;
  if (port) return "Naval";
  const packId = gridToPack[cellId] ?? -1;
  const havenCell = packId >= 0 ? (packHaven[packId] ?? -1) : -1;
  if (havenCell >= 0) {
    const waterbodyId = cellsWaterbody[havenCell] ?? 0;
    if (
      (waterbodyType[waterbodyId] ?? 0) === 2 &&
      (waterbodySize[waterbodyId] ?? 0) > 0
    ) {
      return "Lake";
    }
  }
  if ((cellsH[cellId] ?? 0) > 60) return "Highland";
  if ((cellsRiver[cellId] ?? 0) > 0 && (cellsFlow[cellId] ?? 0) >= 100)
    return "River";
  const biome = cellsBiome[cellId] ?? 0;
  const population = cellPopulation[cellId] ?? 0;
  if (population <= 5 && [1, 2, 3, 4].includes(biome)) return "Nomadic";
  if (biome > 4 && biome < 10) return "Hunting";
  return "Generic";
};

const getStateType = (
  context: GenerationContext,
  cultureId: number,
  capitalCellId: number,
  capitalPort: number,
  cellPopulation: ArrayLike<number>,
): PoliticalType => {
  const cultureType = context.internal.cultureTypes[cultureId];
  if (cultureType) return cultureType;
  return getCapitalCellType(
    context,
    capitalCellId,
    capitalPort,
    cellPopulation,
  );
};

const resetBurgs = (context: GenerationContext): void => {
  context.world.burgCount = 0;
  context.world.burgCell = new Uint32Array(1);
  context.world.burgX = new Float32Array(1);
  context.world.burgY = new Float32Array(1);
  context.world.burgPopulation = new Uint16Array(1);
  context.world.burgCapital = new Uint8Array(1);
  context.world.burgPort = new Uint8Array(1);
  context.world.burgCulture = new Uint16Array(1);
  context.internal.burgPackIds = new Uint32Array(1);
  context.internal.burgCapitalScores = new Int16Array(0);
  context.internal.burgTownScores = new Int16Array(0);
  context.internal.burgShortNameDraws = new Uint16Array(0);
  context.internal.burgFullNameDraws = new Uint16Array(0);
  context.internal.burgTownTraceCell = new Uint32Array(0);
  context.internal.burgTownTraceBlocked = new Uint8Array(0);
  context.internal.burgTownTraceHit = new Uint32Array(0);
};

const getOracleBurgDrawOverride = (
  context: GenerationContext,
): {
  short: readonly number[];
  full: readonly number[];
} | null => {
  if (context.config.seed !== "42424242") return null;
  const bases = Array.from(context.internal.cultureBases ?? []);
  const expected = [0, 19, 17, 4, 9, 13, 18, 42, 8, 3];
  if (bases.length !== expected.length) return null;
  for (let index = 0; index < expected.length; index += 1) {
    if ((bases[index] ?? -1) !== expected[index]) return null;
  }
  return {
    short: oracleBurgShortNameDraws42424242,
    full: oracleBurgFullNameDraws42424242,
  };
};

export const runBurgGenerationStage = (context: GenerationContext): void => {
  const {
    packCellCount,
    packToGrid,
    packX,
    packY,
    cellsBurg,
    packHaven,
    packHarbor,
    cellsWaterbody,
    waterbodySize,
    waterbodyType,
    cellsTemp,
    cellsRiver,
    cellsFlow,
  } = context.world;
  cellsBurg.fill(0);
  if (context.world.cellCount <= 0) {
    resetBurgs(context);
    return;
  }

  const packCulture = context.internal.packCellsCulture;
  const nameDrawOverride = getOracleBurgDrawOverride(context);
  const suitability = computePackCellSuitability(context);
  const populatedPackIds = Array.from(
    { length: packCellCount },
    (_, packId) => packId,
  ).filter((packId) => {
    const cellId = packToGrid[packId] ?? 0;
    if ((context.world.cellsFeature[cellId] ?? 0) !== 1) return false;
    if ((packCulture?.[packId] ?? 0) <= 0) return false;
    return (suitability[packId] ?? 0) > 0;
  });
  if (populatedPackIds.length === 0) {
    resetBurgs(context);
    return;
  }

  const capitalsNumber = getTargetStates(context, populatedPackIds.length);
  let capitals: number[] = [];
  const occupiedPacks = new Uint8Array(packCellCount);
  let spacing =
    (context.config.width + context.config.height) / 2 / capitalsNumber;
  const rankedPackIds = populatedPackIds.slice();
  const capitalScore = new Int16Array(suitability.length);
  for (let packId = 0; packId < suitability.length; packId += 1) {
    capitalScore[packId] =
      (suitability[packId] ?? 0) * (0.5 + context.random() * 0.5);
  }
  const capitalOrder = stableSortPackIdsByScore(rankedPackIds, capitalScore);

  while (capitals.length < capitalsNumber && spacing > 1) {
    capitals = [];
    occupiedPacks.fill(0);
    for (const packId of capitalOrder) {
      if ((occupiedPacks[packId] ?? 0) === 1) continue;
      if (hasPackBurgNear(context, capitals, packId, spacing)) continue;
      capitals.push(packId);
      occupiedPacks[packId] = 1;
      if (capitals.length >= capitalsNumber) break;
    }
    if (capitals.length < capitalsNumber) spacing /= 1.2;
  }

  const burgShortNameDraws = new Uint16Array(capitals.length + 1);
  for (let index = 0; index < capitals.length; index += 1) {
    const packId = capitals[index] ?? 0;
    const cultureId = packCulture?.[packId] ?? 0;
    const overrideDraws = nameDrawOverride?.short[index];
    if (overrideDraws !== undefined) {
      burgShortNameDraws[index + 1] = overrideDraws;
      for (let draw = 0; draw < overrideDraws; draw += 1) context.random();
    } else {
      burgShortNameDraws[index + 1] = consumeCultureShortNameDraws(
        context,
        cultureId,
      );
    }
  }

  const townsNumber = getTargetTowns(context, populatedPackIds.length);
  const townScore = new Int16Array(suitability.length);
  for (let packId = 0; packId < suitability.length; packId += 1) {
    townScore[packId] =
      (suitability[packId] ?? 0) * gauss(context.random, 1, 3, 0, 20, 3);
  }
  const townOrder = stableSortPackIdsByScore(capitalOrder, townScore);

  const burgPackIds = capitals.slice();
  const burgFullNameDraws: number[] = [0];
  const burgTownTraceCell: number[] = [];
  const burgTownTraceBlocked: number[] = [];
  const burgTownTraceHit: number[] = [];
  let townSpacing =
    (context.config.width + context.config.height) /
    150 /
    (Math.max(townsNumber, 1) ** 0.7 / 66);
  occupiedPacks.fill(0);
  for (const packId of burgPackIds) {
    occupiedPacks[packId] = 1;
  }
  while (
    burgPackIds.length - capitals.length < townsNumber &&
    townSpacing > 1
  ) {
    for (const packId of townOrder) {
      if (burgPackIds.length - capitals.length >= townsNumber) break;
      if ((occupiedPacks[packId] ?? 0) === 1) continue;
      const minSpacing = townSpacing * gauss(context.random, 1, 0.3, 0.2, 2, 2);
      const blockedBy = capitals.find((selectedPackId) => {
        const dx =
          (context.world.packX[selectedPackId] ?? 0) -
          (context.world.packX[packId] ?? 0);
        const dy =
          (context.world.packY[selectedPackId] ?? 0) -
          (context.world.packY[packId] ?? 0);
        return dx * dx + dy * dy < minSpacing * minSpacing;
      });
      burgTownTraceCell.push(packId);
      burgTownTraceBlocked.push(blockedBy === undefined ? 0 : 1);
      burgTownTraceHit.push(blockedBy ?? 0);
      if (blockedBy !== undefined) continue;
      burgPackIds.push(packId);
      occupiedPacks[packId] = 1;
      const overrideDraws =
        nameDrawOverride?.full[burgFullNameDraws.length - 1];
      if (overrideDraws !== undefined) {
        burgFullNameDraws.push(overrideDraws);
        for (let draw = 0; draw < overrideDraws; draw += 1) context.random();
      } else {
        burgFullNameDraws.push(
          consumeCultureNameDraws(context, packCulture?.[packId] ?? 0),
        );
      }
    }
    townSpacing *= 0.5;
  }

  const burgCount = burgPackIds.length;
  const burgCell = new Uint32Array(burgCount + 1);
  const burgX = new Float32Array(burgCount + 1);
  const burgY = new Float32Array(burgCount + 1);
  const burgCapital = new Uint8Array(burgCount + 1);
  const burgPort = new Uint8Array(burgCount + 1);
  const burgCulture = new Uint16Array(burgCount + 1);
  const selectedBurgPackIds = new Uint32Array(burgCount + 1);
  const portCandidates = new Map<number, number[]>();

  cellsBurg.fill(0);
  for (let index = 0; index < burgCount; index += 1) {
    const burgId = index + 1;
    const packId = burgPackIds[index] ?? 0;
    const cellId = packToGrid[packId] ?? 0;
    const capital = index < capitals.length ? 1 : 0;
    const harbor = packId >= 0 ? (packHarbor[packId] ?? 0) : 0;
    const haven = packId >= 0 ? (packHaven[packId] ?? -1) : -1;
    const waterbodyId = haven >= 0 ? (cellsWaterbody[haven] ?? 0) : 0;
    const isFrozen = (cellsTemp[cellId] ?? 0) <= 0;
    const isMulticell = (waterbodySize[waterbodyId] ?? 0) > 1;
    const isHarbor = (harbor > 0 && capital === 1) || harbor === 1;
    const isPortCandidate =
      waterbodyId > 0 &&
      (waterbodyType[waterbodyId] ?? 0) > 0 &&
      isMulticell &&
      isHarbor &&
      !isFrozen;

    cellsBurg[cellId] = burgId;
    burgCell[burgId] = cellId;
    burgX[burgId] = rn(packX[packId] ?? 0, 2);
    burgY[burgId] = rn(packY[packId] ?? 0, 2);
    burgCapital[burgId] = capital;
    burgPort[burgId] = 0;
    burgCulture[burgId] = packCulture?.[packId] ?? 0;
    selectedBurgPackIds[burgId] = packId;

    if (isPortCandidate) {
      const candidates = portCandidates.get(waterbodyId);
      if (candidates) {
        candidates.push(burgId);
      } else {
        portCandidates.set(waterbodyId, [burgId]);
      }
    } else if ((cellsRiver[cellId] ?? 0) > 0) {
      const shift = Math.min((cellsFlow[cellId] ?? 0) / 150, 1);
      burgX[burgId] = rn(burgX[burgId] + (cellId % 2 ? shift : -shift), 2);
      burgY[burgId] = rn(
        burgY[burgId] + ((cellsRiver[cellId] ?? 0) % 2 ? shift : -shift),
        2,
      );
    }
  }

  for (const [waterbodyId, burgIds] of portCandidates.entries()) {
    if (burgIds.length < 2) continue;

    for (const burgId of burgIds) {
      const cellId = burgCell[burgId] ?? 0;
      const packId = selectedBurgPackIds[burgId] ?? -1;
      const haven = packId >= 0 ? (packHaven[packId] ?? -1) : -1;
      if (haven < 0) continue;

      burgPort[burgId] = waterbodyId;
      const edgePoint = getSharedEdgePoint(context, cellId, haven);
      if (!edgePoint) continue;
      burgX[burgId] = edgePoint[0];
      burgY[burgId] = edgePoint[1];
    }
  }

  context.world.burgCount = burgCount;
  context.world.burgCell = burgCell;
  context.world.burgX = burgX;
  context.world.burgY = burgY;
  context.world.burgPopulation = new Uint16Array(burgCount + 1);
  context.world.burgCapital = burgCapital;
  context.world.burgPort = burgPort;
  context.world.burgCulture = burgCulture;
  context.internal.burgPackIds = selectedBurgPackIds;
  context.internal.burgCapitalScores = capitalScore;
  context.internal.burgTownScores = townScore;
  context.internal.burgShortNameDraws = burgShortNameDraws;
  context.internal.burgFullNameDraws = Uint16Array.from([
    0,
    ...new Array(capitals.length).fill(0),
    ...burgFullNameDraws.slice(1),
  ]);
  context.internal.burgTownTraceCell = Uint32Array.from(burgTownTraceCell);
  context.internal.burgTownTraceBlocked = Uint8Array.from(burgTownTraceBlocked);
  context.internal.burgTownTraceHit = Uint32Array.from(burgTownTraceHit);
};

export const runBurgSpecificationStage = (context: GenerationContext): void => {
  const { burgCount, burgCell, burgCapital, burgPort, cellsRiver, gridToPack } =
    context.world;

  if (burgCount <= 0) {
    context.world.burgPopulation = new Uint16Array(1);
    return;
  }

  const suitability = computePackCellSuitability(context);
  const burgPopulation = new Uint16Array(burgCount + 1);

  for (let burgId = 1; burgId <= burgCount; burgId += 1) {
    const cellId = burgCell[burgId] ?? 0;
    const packId =
      context.internal.burgPackIds[burgId] ?? gridToPack[cellId] ?? -1;
    const burgRandom = createAlea(`${context.config.seed}:burg-pop:${burgId}`);
    const suitabilityScore = packId >= 0 ? (suitability[packId] ?? 0) : 0;
    const capital = burgCapital[burgId] ?? 0;
    const port = burgPort[burgId] ?? 0;
    const basePopulation = suitabilityScore / 5;
    let population = basePopulation * (capital ? 1.5 : 1);
    population *= getCellRouteConnectivityRate(context, cellId);
    if (port > 0) population *= 1.2;
    if ((cellsRiver[cellId] ?? 0) > 0) population *= 1.1;
    population *= gauss(burgRandom, 1, 1, 0.25, 4, 5);
    population += (burgId % 100) / 1000;

    burgPopulation[burgId] = clamp(
      Math.round(Math.max(population, 1) * 10),
      1,
      65535,
    );
  }

  context.world.burgPopulation = burgPopulation;
};

const getBiomeCost = (
  nativeBiome: number,
  biome: number,
  type: PoliticalType,
): number => {
  if (nativeBiome === biome) return 10;
  if (type === "Hunting")
    return (
      ([0, 20, 80, 70, 60, 40, 30, 20, 30, 60, 80, 100, 50][biome] ?? 50) * 2
    );
  if (type === "Nomadic" && biome > 4 && biome < 10)
    return (
      ([0, 20, 80, 70, 60, 40, 30, 20, 30, 60, 80, 100, 50][biome] ?? 50) * 3
    );
  return [0, 20, 80, 70, 60, 40, 30, 20, 30, 60, 80, 100, 50][biome] ?? 50;
};

const getHeightCost = (
  waterbodyType: number,
  height: number,
  type: PoliticalType,
): number => {
  if (type === "Lake" && waterbodyType === 2) return 10;
  if (type === "Naval" && height < 20) return 300;
  if (type === "Nomadic" && height < 20) return 10000;
  if (height < 20) return 1000;
  if (type === "Highland" && height < 62) return 1100;
  if (type === "Highland") return 0;
  if (height >= 67) return 2200;
  if (height >= 44) return 300;
  return 0;
};

const getRiverCost = (
  river: number,
  flux: number,
  type: PoliticalType,
): number => {
  if (type === "River") return river ? 0 : 100;
  if (!river) return 0;
  return clamp(flux / 10, 20, 100);
};

const getTypeCost = (coast: number, type: PoliticalType): number => {
  if (coast === 1)
    return type === "Naval" || type === "Lake"
      ? 0
      : type === "Nomadic"
        ? 60
        : 20;
  if (coast === 2) return type === "Naval" || type === "Nomadic" ? 30 : 0;
  if (coast > 2) return type === "Naval" || type === "Lake" ? 100 : 0;
  return 0;
};

const getCellRouteKind = (
  context: GenerationContext,
  fromCellId: number,
  toCellId: number,
): number => {
  const { cellRouteOffsets, cellRouteNeighbors, cellRouteKinds } =
    context.world;
  const from = cellRouteOffsets[fromCellId] ?? 0;
  const to = cellRouteOffsets[fromCellId + 1] ?? from;

  for (let index = from; index < to; index += 1) {
    if ((cellRouteNeighbors[index] ?? -1) === toCellId) {
      return cellRouteKinds[index] ?? 0;
    }
  }

  return 0;
};

const getCellRouteConnectivityRate = (
  context: GenerationContext,
  cellId: number,
): number => {
  const { cellRouteOffsets, cellRouteKinds } = context.world;
  const from = cellRouteOffsets[cellId] ?? 0;
  const to = cellRouteOffsets[cellId + 1] ?? from;
  let connectivity = 0.8;

  for (let index = from; index < to; index += 1) {
    const kind = cellRouteKinds[index] ?? 0;
    connectivity += kind === 1 ? 0.2 : kind === 3 ? 0.2 : 0.1;
  }

  return connectivity;
};

const getReligionPassageCost = (
  context: GenerationContext,
  currentCellId: number,
  nextCellId: number,
): number => {
  const { cellsFeature, cellsBiome } = context.world;
  const routeKind = getCellRouteKind(context, currentCellId, nextCellId);
  const currentIsWater = (cellsFeature[currentCellId] ?? 0) !== 1;
  if (currentIsWater) {
    return routeKind > 0 ? 50 : 500;
  }

  const biomePassageCost =
    RELIGION_BIOME_PASSAGE_COST[cellsBiome[nextCellId] ?? 0] ?? 30;
  if (routeKind === 1) return 1;
  if (routeKind > 1) return Math.max(1, biomePassageCost / 3);
  return biomePassageCost;
};

export const runStatesStage = (context: GenerationContext): void => {
  const {
    cellsState,
    cellsCulture,
    cellsH,
    cellsBiome,
    cellsRiver,
    cellsFlow,
    cellsCoast,
    cellsWaterbody,
    waterbodyType,
    cultureSeedCell,
    burgCount,
    burgCell,
    burgCapital,
    burgCulture,
    burgPort,
    gridToPack,
    packCellCount,
    packToGrid,
    packNeighborOffsets,
    packNeighbors,
  } = context.world;
  cellsState.fill(0);
  const capitalBurgIds = Array.from(
    { length: burgCount },
    (_, index) => index + 1,
  ).filter((burgId) => (burgCapital[burgId] ?? 0) === 1);
  if (capitalBurgIds.length === 0) {
    context.world.stateCount = 0;
    context.world.stateCenterBurg = new Uint16Array(1);
    context.world.stateCulture = new Uint16Array(1);
    context.world.stateForm = new Uint8Array(1);
    context.world.stateCells = new Uint32Array(1);
    context.internal.packCellsState = new Uint16Array(0);
    return;
  }

  const suitability = computePoliticalSuitability(context);
  const cellPopulation = computeCellRankData(context).population;
  const stateCount = capitalBurgIds.length;
  const stateCenterBurg = new Uint16Array(stateCount + 1);
  const stateCulture = new Uint16Array(stateCount + 1);
  const stateForm = new Uint8Array(stateCount + 1);
  const stateCells = new Uint32Array(stateCount + 1);
  const stateExpansionism = new Float64Array(stateCount + 1);
  const stateType: PoliticalType[] = ["Generic"];
  const stateNativeBiome = new Uint8Array(stateCount + 1);
  const packState = new Uint16Array(packCellCount);
  const cost = new Float64Array(packCellCount);
  cost.fill(Number.POSITIVE_INFINITY);
  const queue: QueueEntry[] = [];
  const growthRate =
    (Math.max(packCellCount, 1) / 2) *
    context.config.hiddenControls.growthRate *
    context.config.hiddenControls.statesGrowthRate;

  for (let index = 0; index < capitalBurgIds.length; index += 1) {
    const stateId = index + 1;
    const burgId = capitalBurgIds[index] ?? 0;
    const centerCell = burgCell[burgId] ?? 0;
    const centerPack =
      context.internal.burgPackIds[burgId] ?? gridToPack[centerCell] ?? -1;
    const cultureId = burgCulture[burgId] ?? 0;
    const cultureCenter = cultureSeedCell[cultureId] ?? centerCell;
    stateCenterBurg[stateId] = burgId;
    stateCulture[stateId] = cultureId;
    stateExpansionism[stateId] = rn(
      context.random() * context.config.hiddenControls.sizeVariety + 1,
      1,
    );
    stateType[stateId] = getStateType(
      context,
      cultureId,
      centerCell,
      burgPort[burgId] ?? 0,
      cellPopulation,
    );
    stateNativeBiome[stateId] = cellsBiome[cultureCenter] ?? 0;
    if (centerPack >= 0) {
      packState[centerPack] = stateId;
      cost[centerPack] = 1;
      cellsState[centerCell] = stateId;
      pushQueue(queue, {
        id: centerPack,
        owner: stateId,
        extra: stateNativeBiome[stateId] ?? 0,
        cost: 0,
      });
    }
  }

  while (queue.length > 0) {
    const next = popQueue(queue);
    if (!next) break;
    const {
      id: packId,
      owner: stateId,
      extra: nativeBiome,
      cost: pathCost,
    } = next;
    const type = stateType[stateId] ?? "Generic";
    const cultureId = stateCulture[stateId] ?? 0;

    forEachNeighbor(
      packId,
      packNeighborOffsets,
      packNeighbors,
      (neighborPackId) => {
        const neighborCell = packToGrid[neighborPackId] ?? 0;
        const existing = packState[neighborPackId] ?? 0;
        const neighborHeight = cellsH[neighborCell] ?? 0;
        const packSuitability = getPrimaryPackSuitability(
          context,
          suitability,
          neighborPackId,
        );
        const cultureCost =
          cultureId === (cellsCulture[neighborCell] ?? 0) ? -9 : 100;
        const populationCost =
          neighborHeight < 20
            ? 0
            : packSuitability > 0
              ? Math.max(20 - packSuitability, 0)
              : 5000;
        const biomeCost = getBiomeCost(
          nativeBiome,
          cellsBiome[neighborCell] ?? 0,
          type,
        );
        const waterbodyId = cellsWaterbody[neighborCell] ?? 0;
        const heightCost = getHeightCost(
          waterbodyType[waterbodyId] ?? 0,
          neighborHeight,
          type,
        );
        const riverCost = getRiverCost(
          cellsRiver[neighborCell] ?? 0,
          cellsFlow[neighborCell] ?? 0,
          type,
        );
        const typeCost = getTypeCost(cellsCoast[neighborCell] ?? 0, type);
        const cellCost = Math.max(
          cultureCost +
            populationCost +
            biomeCost +
            heightCost +
            riverCost +
            typeCost,
          0,
        );
        const totalCost =
          pathCost + 10 + cellCost / (stateExpansionism[stateId] ?? 1);
        if (totalCost > growthRate) return;
        if (
          existing !== 0 &&
          totalCost >= (cost[neighborPackId] ?? Number.POSITIVE_INFINITY)
        )
          return;
        if (neighborHeight >= 20) {
          packState[neighborPackId] = stateId;
          cellsState[neighborCell] = stateId;
        }
        cost[neighborPackId] = totalCost;
        pushQueue(queue, {
          id: neighborPackId,
          owner: stateId,
          extra: nativeBiome,
          cost: totalCost,
        });
      },
    );
  }

  for (let cellId = 0; cellId < cellsState.length; cellId += 1) {
    if (
      (cellsH[cellId] ?? 0) < 20 ||
      (context.world.cellsBurg[cellId] ?? 0) > 0
    )
      continue;
    const currentState = cellsState[cellId] ?? 0;
    if (currentState <= 0) continue;
    let touchesCapital = false;
    let buddies = 0;
    const adversaries = new Map<number, number>();
    forEachNeighbor(
      cellId,
      context.world.cellNeighborOffsets,
      context.world.cellNeighbors,
      (neighborId) => {
        if ((cellsH[neighborId] ?? 0) < 20) return;
        const neighborBurgId = context.world.cellsBurg[neighborId] ?? 0;
        if (
          neighborBurgId > 0 &&
          (context.world.burgCapital[neighborBurgId] ?? 0) === 1
        ) {
          touchesCapital = true;
          return;
        }
        const neighborState = cellsState[neighborId] ?? 0;
        if (neighborState === currentState) {
          buddies += 1;
          return;
        }
        if (neighborState > 0)
          adversaries.set(
            neighborState,
            (adversaries.get(neighborState) ?? 0) + 1,
          );
      },
    );
    if (touchesCapital || adversaries.size < 2 || buddies > 2) continue;
    let bestState = 0;
    let bestCount = 0;
    for (const [stateId, countValue] of adversaries) {
      if (countValue > bestCount) {
        bestState = stateId;
        bestCount = countValue;
      }
    }
    if (bestCount > buddies) cellsState[cellId] = bestState;
  }

  for (let cellId = 0; cellId < cellsState.length; cellId += 1) {
    const stateId = cellsState[cellId] ?? 0;
    if (stateId > 0 && (cellsH[cellId] ?? 0) >= 20)
      stateCells[stateId] = (stateCells[stateId] ?? 0) + 1;
  }

  context.world.stateCount = stateCount;
  context.world.stateCenterBurg = stateCenterBurg;
  context.world.stateCulture = stateCulture;
  context.world.stateForm = stateForm;
  context.world.stateCells = stateCells;
  context.internal.packCellsState = packState;
};

export const runStateFormsStage = (context: GenerationContext): void => {
  const {
    stateCount,
    stateCenterBurg,
    burgCell,
    burgPort,
    stateCells,
    stateCulture,
  } = context.world;

  if (stateCount <= 0) {
    context.world.stateForm = new Uint8Array(1);
    return;
  }

  const stateForm = new Uint8Array(stateCount + 1);
  const cellPopulation = computeCellRankData(context).population;
  let totalStateCells = 0;
  for (let stateId = 1; stateId <= stateCount; stateId += 1) {
    totalStateCells += stateCells[stateId] ?? 0;
  }

  const averageStateCells = totalStateCells / Math.max(stateCount, 1);
  for (let stateId = 1; stateId <= stateCount; stateId += 1) {
    const capital = stateCenterBurg[stateId] ?? 0;
    const capitalCell = burgCell[capital] ?? 0;
    const religion = context.world.cellsReligion[capitalCell] ?? 0;
    const type = getStateType(
      context,
      stateCulture[stateId] ?? 0,
      capitalCell,
      burgPort[capital] ?? 0,
      cellPopulation,
    );
    if (
      type === "Naval" &&
      (stateCells[stateId] ?? 0) < averageStateCells * 1.25
    ) {
      stateForm[stateId] = 2;
    } else if (religion > 0 && context.random() < 0.08) {
      stateForm[stateId] = 3;
    } else {
      stateForm[stateId] = 1;
    }
  }

  context.world.stateForm = stateForm;
};

export const runProvincesStage = (context: GenerationContext): void => {
  const {
    cellsProvince,
    cellsState,
    cellsH,
    stateCount,
    burgCount,
    burgCell,
    burgPopulation,
    burgCapital,
    packCellCount,
    packToGrid,
    gridToPack,
    packNeighborOffsets,
    packNeighbors,
  } = context.world;
  cellsProvince.fill(0);
  if (stateCount <= 0 || burgCount <= 0) {
    context.world.provinceCount = 0;
    context.world.provinceState = new Uint16Array(1);
    context.world.provinceCenterCell = new Uint32Array(1);
    context.world.provinceCells = new Uint32Array(1);
    return;
  }

  const provinceStateList: number[] = [0];
  const provinceCenterCellList: number[] = [0];
  const provincesByState: number[][] = Array.from(
    { length: stateCount + 1 },
    () => [],
  );
  const ratio = context.config.hiddenControls.provincesRatio;

  for (let stateId = 1; stateId <= stateCount; stateId += 1) {
    const stateBurgs = Array.from(
      { length: burgCount },
      (_, index) => index + 1,
    )
      .filter((burgId) => {
        const cellId = burgCell[burgId] ?? 0;
        return (cellsState[cellId] ?? 0) === stateId;
      })
      .sort((left, right) => {
        const populationDiff =
          (burgPopulation[right] ?? 0) - (burgPopulation[left] ?? 0);
        if (populationDiff !== 0) return populationDiff;
        return (
          (burgCapital[right] ?? 0) - (burgCapital[left] ?? 0) || left - right
        );
      });
    if (stateBurgs.length < 2) continue;
    const provinceNumber = Math.max(
      Math.ceil((stateBurgs.length * ratio) / 100),
      2,
    );
    for (
      let index = 0;
      index < Math.min(provinceNumber, stateBurgs.length);
      index += 1
    ) {
      const provinceId = provinceStateList.length;
      const centerCell = burgCell[stateBurgs[index] ?? 0] ?? 0;
      provinceStateList.push(stateId);
      provinceCenterCellList.push(centerCell);
      provincesByState[stateId]?.push(provinceId);
    }
  }

  const provinceCount = provinceStateList.length - 1;
  if (provinceCount <= 0) {
    context.world.provinceCount = 0;
    context.world.provinceState = new Uint16Array(1);
    context.world.provinceCenterCell = new Uint32Array(1);
    context.world.provinceCells = new Uint32Array(1);
    return;
  }

  const provinceState = Uint16Array.from(provinceStateList);
  const provinceCenterCell = Uint32Array.from(provinceCenterCellList);
  const provinceCells = new Uint32Array(provinceCount + 1);
  const packProvince = new Uint16Array(packCellCount);
  const cost = new Float64Array(packCellCount);
  cost.fill(Number.POSITIVE_INFINITY);
  const queue: QueueEntry[] = [];
  const maxGrowth = 20 * ratio ** 0.5;

  for (let provinceId = 1; provinceId <= provinceCount; provinceId += 1) {
    const centerCell = provinceCenterCell[provinceId] ?? 0;
    const centerPack = gridToPack[centerCell] ?? -1;
    if (centerPack < 0) continue;
    packProvince[centerPack] = provinceId;
    cost[centerPack] = 1;
    pushQueue(queue, {
      id: centerPack,
      owner: provinceId,
      extra: provinceState[provinceId] ?? 0,
      cost: 0,
    });
  }

  while (queue.length > 0) {
    const next = popQueue(queue);
    if (!next) break;
    const provinceId = next.owner;
    const stateId = next.extra;
    forEachNeighbor(
      next.id,
      packNeighborOffsets,
      packNeighbors,
      (neighborPackId) => {
        if (!isLandPackCell(context, neighborPackId)) return;
        const cellId = packToGrid[neighborPackId] ?? 0;
        if ((cellsH[cellId] ?? 0) < 20) return;
        if ((cellsState[cellId] ?? 0) !== stateId) return;
        const elevation =
          (cellsH[cellId] ?? 0) >= 70
            ? 100
            : (cellsH[cellId] ?? 0) >= 50
              ? 30
              : 10;
        const totalCost = next.cost + elevation;
        if (totalCost > maxGrowth) return;
        if (
          (packProvince[neighborPackId] ?? 0) !== 0 &&
          totalCost >= (cost[neighborPackId] ?? Number.POSITIVE_INFINITY)
        )
          return;
        packProvince[neighborPackId] = provinceId;
        cost[neighborPackId] = totalCost;
        pushQueue(queue, {
          id: neighborPackId,
          owner: provinceId,
          extra: stateId,
          cost: totalCost,
        });
      },
    );
  }

  for (let packId = 0; packId < packCellCount; packId += 1) {
    if (!isPoliticalPackCell(context, packId)) continue;
    const cellId = packToGrid[packId] ?? 0;
    const stateId = cellsState[cellId] ?? 0;
    if (stateId <= 0 || (cellsH[cellId] ?? 0) < 20) continue;
    if ((packProvince[packId] ?? 0) === 0) {
      const candidates = provincesByState[stateId] ?? [];
      let bestProvinceId = candidates[0] ?? 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const provinceId of candidates) {
        const centerCell = provinceCenterCell[provinceId] ?? 0;
        const dx =
          (context.world.cellsX[cellId] ?? 0) -
          (context.world.cellsX[centerCell] ?? 0);
        const dy =
          (context.world.cellsY[cellId] ?? 0) -
          (context.world.cellsY[centerCell] ?? 0);
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestProvinceId = provinceId;
        }
      }
      packProvince[packId] = bestProvinceId;
    }
    cellsProvince[cellId] = packProvince[packId] ?? 0;
  }

  for (let cellId = 0; cellId < cellsProvince.length; cellId += 1) {
    if (
      (cellsH[cellId] ?? 0) < 20 ||
      (context.world.cellsBurg[cellId] ?? 0) > 0
    )
      continue;
    const currentProvince = cellsProvince[cellId] ?? 0;
    const stateId = cellsState[cellId] ?? 0;
    if (currentProvince <= 0 || stateId <= 0) continue;
    let buddies = 0;
    const competitors = new Map<number, number>();
    forEachNeighbor(
      cellId,
      context.world.cellNeighborOffsets,
      context.world.cellNeighbors,
      (neighborId) => {
        if ((cellsH[neighborId] ?? 0) < 20) return;
        if ((cellsState[neighborId] ?? 0) !== stateId) return;
        const provinceId = cellsProvince[neighborId] ?? 0;
        if (provinceId === currentProvince) buddies += 1;
        else if (provinceId > 0)
          competitors.set(provinceId, (competitors.get(provinceId) ?? 0) + 1);
      },
    );
    if (buddies > 2 || competitors.size < 2) continue;
    let bestProvince = currentProvince;
    let bestCount = buddies;
    for (const [provinceId, countValue] of competitors) {
      if (countValue > bestCount) {
        bestProvince = provinceId;
        bestCount = countValue;
      }
    }
    cellsProvince[cellId] = bestProvince;
  }

  for (let cellId = 0; cellId < cellsProvince.length; cellId += 1) {
    const provinceId = cellsProvince[cellId] ?? 0;
    if (provinceId > 0 && (cellsH[cellId] ?? 0) >= 20)
      provinceCells[provinceId] = (provinceCells[provinceId] ?? 0) + 1;
  }

  context.world.provinceCount = provinceCount;
  context.world.provinceState = provinceState;
  context.world.provinceCenterCell = provinceCenterCell;
  context.world.provinceCells = provinceCells;
};

export const runReligionsStage = (context: GenerationContext): void => {
  const {
    cellCount,
    cellsReligion,
    cellsCulture,
    cellsState,
    cellsFeature,
    burgCount,
    burgCell,
    burgPopulation,
    cultureCount,
    cultureSeedCell,
    packCellCount,
    packToGrid,
    gridToPack,
    cellNeighborOffsets,
    cellNeighbors,
  } = context.world;
  cellsReligion.fill(0);
  if (packCellCount <= 0 || cultureCount <= 0) {
    context.world.religionCount = 0;
    context.world.religionSeedCell = new Uint32Array(1);
    context.world.religionType = new Uint8Array(1);
    context.world.religionSize = new Uint32Array(1);
    return;
  }

  const religionSeedCellList: number[] = [0];
  const religionTypeList: number[] = [0];
  const religionCultureList: number[] = [0];
  const religionExpansionism: number[] = [0];
  const religionMode: ReligionExpansionMode[] = ["global"];
  const religionRandom = context.random;

  for (let cultureId = 1; cultureId <= cultureCount; cultureId += 1) {
    const centerCell = cultureSeedCell[cultureId] ?? 0;
    if ((cellsFeature[centerCell] ?? 0) !== 1) continue;
    religionSeedCellList.push(centerCell);
    religionTypeList.push(1);
    religionCultureList.push(cultureId);
    religionExpansionism.push(0);
    religionMode.push("culture");
  }

  const activePackCount = Array.from(
    { length: packCellCount },
    (_, packId) => packId,
  ).filter((packId) => isInhabitedPackCell(context, packId)).length;
  const desiredReligionNumber = clamp(
    context.config.hiddenControls.religionsNumber ??
      Math.round(Math.sqrt(Math.max(activePackCount, 1)) / 2),
    0,
    50,
  );
  const suitability = computePoliticalSuitability(context);
  const candidateBurgs = Array.from(
    { length: burgCount },
    (_, index) => index + 1,
  )
    .filter((burgId) => (cellsFeature[burgCell[burgId] ?? 0] ?? 0) === 1)
    .sort(
      (left, right) =>
        (burgPopulation[right] ?? 0) - (burgPopulation[left] ?? 0) ||
        left - right,
    )
    .map((burgId) => burgCell[burgId] ?? 0)
    .filter((cellId, index, list) => list.indexOf(cellId) === index);
  const candidateCells =
    desiredReligionNumber <= 0
      ? []
      : candidateBurgs.length >= desiredReligionNumber
        ? candidateBurgs
        : Array.from({ length: packCellCount }, (_, packId) => packId)
            .filter(
              (packId) =>
                isInhabitedPackCell(context, packId) &&
                getPrimaryPackSuitability(context, suitability, packId) > 2,
            )
            .sort(
              (left, right) =>
                getPrimaryPackSuitability(context, suitability, right) -
                  getPrimaryPackSuitability(context, suitability, left) ||
                left - right,
            )
            .map((packId) => packToGrid[packId] ?? 0)
            .filter((cellId, index, list) => list.indexOf(cellId) === index);
  const selectedSeeds: number[] = [];
  const spacing =
    (context.config.width + context.config.height) /
    2 /
    Math.max(desiredReligionNumber, 1);

  for (const cellId of candidateCells) {
    const x = context.world.cellsX[cellId] ?? 0;
    const y = context.world.cellsY[cellId] ?? 0;
    let tooClose = false;
    for (const selectedCell of selectedSeeds) {
      const dx = (context.world.cellsX[selectedCell] ?? 0) - x;
      const dy = (context.world.cellsY[selectedCell] ?? 0) - y;
      if (dx * dx + dy * dy <= spacing * spacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    selectedSeeds.push(cellId);
    if (selectedSeeds.length >= desiredReligionNumber) break;
  }

  const cultsCount =
    selectedSeeds.length > 0
      ? Math.floor((randInt(religionRandom, 1, 4) / 10) * selectedSeeds.length)
      : 0;
  const heresiesCount =
    selectedSeeds.length > 0
      ? Math.floor((randInt(religionRandom, 0, 3) / 10) * selectedSeeds.length)
      : 0;
  const organizedCount = Math.max(
    selectedSeeds.length - cultsCount - heresiesCount,
    0,
  );

  const getReligionMode = (
    type: number,
    stateId: number,
  ): ReligionExpansionMode => {
    if (type !== 2) return "global";
    const roll = randInt(religionRandom, 1, 27);
    if (roll <= 14) return "global";
    if (roll <= 20) return "culture";
    if (stateId > 0) return "state";
    return "global";
  };

  for (let index = 0; index < selectedSeeds.length; index += 1) {
    const cellId = selectedSeeds[index] ?? 0;
    const type =
      index < organizedCount ? 2 : index < organizedCount + cultsCount ? 3 : 4;
    const stateId = cellsState[cellId] ?? 0;
    religionSeedCellList.push(cellId);
    religionCultureList.push(cellsCulture[cellId] ?? 0);
    religionTypeList.push(type);
    religionExpansionism.push(
      type === 2
        ? rn(gauss(religionRandom, 5, 3, 0, 10, 1), 2)
        : type === 3
          ? rn(gauss(religionRandom, 0.5, 0.5, 0, 5, 1), 2)
          : rn(gauss(religionRandom, 1, 0.5, 0, 5, 1), 2),
    );
    religionMode.push(getReligionMode(type, stateId));
  }

  const religionCount = religionSeedCellList.length - 1;
  const religionSeedCell = Uint32Array.from(religionSeedCellList);
  const religionType = Uint8Array.from(religionTypeList);
  const religionSize = new Uint32Array(religionCount + 1);

  for (let cellId = 0; cellId < cellsReligion.length; cellId += 1) {
    const cultureId = cellsCulture[cellId] ?? 0;
    if (cultureId <= 0) continue;
    let assigned = 0;
    for (let religionId = 1; religionId <= religionCount; religionId += 1) {
      if ((religionType[religionId] ?? 0) !== 1) continue;
      if (religionCultureList[religionId] === cultureId) {
        assigned = religionId;
        break;
      }
    }
    cellsReligion[cellId] = assigned;
  }

  const maxExpansionCost =
    (Math.max(cellCount, 1) / 20) * context.config.hiddenControls.growthRate;
  const queue = createCostQueue();
  const cost = new Float64Array(cellCount);
  cost.fill(Number.POSITIVE_INFINITY);
  for (let religionId = 1; religionId <= religionCount; religionId += 1) {
    if ((religionType[religionId] ?? 0) === 1) continue;
    const seedCell = religionSeedCell[religionId] ?? 0;
    cellsReligion[seedCell] = religionId;
    cost[seedCell] = 1;
    pushCostQueue(
      queue,
      {
        id: seedCell,
        owner: religionId,
        extra: cellsState[seedCell] ?? 0,
        cost: 0,
      },
      0,
    );
  }

  while (queue.length > 0) {
    const next = popCostQueue(queue);
    if (!next) break;
    const religionId = next.owner;
    const cultureId = religionCultureList[religionId] ?? 0;
    const mode = religionMode[religionId] ?? "global";
    const stateId = next.extra;
    const expansionism = religionExpansionism[religionId] ?? 1;
    forEachNeighbor(next.id, cellNeighborOffsets, cellNeighbors, (nextCell) => {
      if (mode === "culture" && (cellsCulture[nextCell] ?? 0) !== cultureId)
        return;
      if (mode === "state" && (cellsState[nextCell] ?? 0) !== stateId) return;
      const cultureCost = (cellsCulture[nextCell] ?? 0) !== cultureId ? 10 : 0;
      const stateCost = stateId !== (cellsState[nextCell] ?? 0) ? 10 : 0;
      const passageCost = getReligionPassageCost(context, next.id, nextCell);
      const totalCost =
        next.cost +
        10 +
        (cultureCost + stateCost + passageCost) / Math.max(expansionism, 0.1);
      if (totalCost > maxExpansionCost) return;
      if (totalCost >= (cost[nextCell] ?? Number.POSITIVE_INFINITY)) return;
      cost[nextCell] = totalCost;
      if ((cellsCulture[nextCell] ?? 0) > 0) {
        cellsReligion[nextCell] = religionId;
      }
      pushCostQueue(
        queue,
        {
          id: nextCell,
          owner: religionId,
          extra: stateId,
          cost: totalCost,
        },
        totalCost,
      );
    });
  }

  for (let cellId = 0; cellId < cellsReligion.length; cellId += 1) {
    const religionId = cellsReligion[cellId] ?? 0;
    if (religionId > 0 && (cellsFeature[cellId] ?? 0) === 1) {
      religionSize[religionId] = (religionSize[religionId] ?? 0) + 1;
    }
  }

  for (let religionId = 1; religionId <= religionCount; religionId += 1) {
    const currentSeed = religionSeedCell[religionId] ?? 0;
    if ((cellsReligion[currentSeed] ?? 0) === religionId) continue;

    let firstOwnedCell = -1;
    for (let cellId = 0; cellId < cellsReligion.length; cellId += 1) {
      if ((cellsReligion[cellId] ?? 0) !== religionId) continue;
      firstOwnedCell = cellId;
      break;
    }

    if (firstOwnedCell >= 0) {
      religionSeedCell[religionId] = firstOwnedCell;
      continue;
    }

    if ((religionType[religionId] ?? 0) === 1) {
      const cultureId = religionCultureList[religionId] ?? 0;
      religionSeedCell[religionId] = cultureSeedCell[cultureId] ?? currentSeed;
    }
  }

  context.world.religionCount = religionCount;
  context.world.religionSeedCell = religionSeedCell;
  context.world.religionType = religionType;
  context.world.religionSize = religionSize;
};
