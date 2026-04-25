import { Buffer } from "buffer/";
import { deserializeWorld } from "fmg-lib";
import type { GenerationConfig, HeightTemplate, WorldGraphV1 } from "fmg-lib";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import {
  type CameraState,
  DEFAULT_STYLE,
  type LayerVisibilityState,
  type PRESET_VISIBILITY,
  type RenderCell,
  type RenderableWorld,
  type StylePreset,
  clampZoom,
} from "../adapter";
import { CanvasMapRenderer, estimateRenderWorkload } from "../renderer";
import { buildFeaturePathFromVertexChain } from "../renderer/feature-path";
import { buildParityStyledSvgData } from "../renderer/parity-svg";
import type { WorkerRequest, WorkerResponse } from "../workers/protocol";
import {
  type ControllerState,
  DEFAULT_GENERATION_CONFIG,
  createController,
} from "./controller";
import {
  PHYSICAL_CORE_STYLE,
  PHYSICAL_CORE_VISIBILITY,
  type ReviewMode,
  isLockedReviewMode,
  isRenderParityReviewMode,
  readReviewMaskLayer,
  readReviewMode,
  readTerrainGeometryMode,
} from "./review-mode";
import { loadUiSession, saveUiSession } from "./session";
import {
  SUPPORTED_WORLD_SCHEMA_VERSION,
  createWorldDownloadName,
  formatWorldLoadError,
  getSerializedWorldSchemaVersion,
} from "./world-transfer";

if (!("Buffer" in globalThis)) {
  (globalThis as typeof globalThis & { Buffer?: typeof Buffer }).Buffer =
    Buffer;
}

type AppHeightTemplate = HeightTemplate | "inland-sea";

type ParityWorldLoader = (serializedWorld: string) => boolean;

type WindowWithParityLoader = Window & {
  __fmgLoadParityWorld?: ParityWorldLoader | undefined;
  __fmgParityLoadError?: string | undefined;
};

type GenerationDraft = {
  seed: string;
  width: number;
  height: number;
  cells: number;
  culturesCount: number;
  statesCount: number | null;
  townsCount: number | null;
  sizeVariety: number;
  growthRate: number;
  religionsNumber: number | null;
  precipitation: number;
  mapSize: number;
  latitude: number;
  longitude: number;
  heightTemplate: AppHeightTemplate;
};

type GenerationPreset = Readonly<{
  id: string;
  label: string;
  description: string;
  values: Partial<GenerationDraft>;
}>;

type VisibilityKey = keyof LayerVisibilityState;

type StyleKey = keyof StylePreset;

type StatusTone = "idle" | "working" | "success" | "error";

type RequestKind = "generate" | "serialize" | "deserialize";

const GENERATION_PRESETS: readonly GenerationPreset[] = [
  {
    id: "default",
    label: "Balanced",
    description: "Reliable baseline for map previews.",
    values: {
      width: 900,
      height: 600,
      cells: 6000,
      culturesCount: 10,
      heightTemplate: "continents",
    },
  },
  {
    id: "archipelago",
    label: "Archipelago",
    description: "Island-heavy layout with extra detail.",
    values: {
      width: 960,
      height: 640,
      cells: 7200,
      culturesCount: 12,
      heightTemplate: "archipelago",
    },
  },
  {
    id: "continental",
    label: "Continents",
    description: "Large landmasses with room for states.",
    values: {
      width: 1200,
      height: 800,
      cells: 9000,
      culturesCount: 14,
      heightTemplate: "continents",
    },
  },
  {
    id: "inland-sea",
    label: "Inland Sea",
    description: "Central sea suited for route overlays.",
    values: {
      width: 1080,
      height: 720,
      cells: 7500,
      culturesCount: 11,
      heightTemplate: "inland-sea" as HeightTemplate,
    },
  },
] as const;

const VISIBILITY_FIELDS: readonly Readonly<{
  key: VisibilityKey;
  label: string;
}>[] = [
  { key: "physical", label: "Terrain" },
  { key: "biomes", label: "Biomes" },
  { key: "rivers", label: "Rivers" },
  { key: "cultures", label: "Cultures" },
  { key: "settlements", label: "Settlements" },
  { key: "states", label: "States" },
  { key: "routes", label: "Routes" },
  { key: "provinces", label: "Provinces" },
  { key: "religions", label: "Religions" },
  { key: "military", label: "Military" },
  { key: "markers", label: "Markers" },
  { key: "zones", label: "Zones" },
  { key: "labels", label: "Labels" },
] as const;

const STYLE_FIELDS: readonly Readonly<{
  key: StyleKey;
  label: string;
}>[] = [
  { key: "oceanColor", label: "Ocean" },
  { key: "landColorLow", label: "Lowland" },
  { key: "landColorHigh", label: "Highland" },
  { key: "riverColor", label: "Rivers" },
  { key: "stateLineColor", label: "State lines" },
  { key: "provinceLineColor", label: "Province lines" },
  { key: "burgColor", label: "Settlements" },
  { key: "militaryColor", label: "Military" },
  { key: "markerColor", label: "Markers" },
  { key: "zoneColor", label: "Zones" },
] as const;

const toGenerationDraft = (config: GenerationConfig): GenerationDraft => ({
  seed: config.seed,
  width: config.width,
  height: config.height,
  cells: config.cells,
  culturesCount: config.culturesCount ?? 10,
  statesCount: config.statesCount ?? null,
  townsCount: config.townsCount ?? null,
  sizeVariety: config.hiddenControls?.sizeVariety ?? 2,
  growthRate: config.hiddenControls?.growthRate ?? 1,
  religionsNumber: config.hiddenControls?.religionsNumber ?? null,
  precipitation: config.climate?.precipitation ?? 100,
  mapSize: config.climate?.mapSize ?? 100,
  latitude: config.climate?.latitude ?? 50,
  longitude: config.climate?.longitude ?? 50,
  heightTemplate: config.heightTemplate ?? "continents",
});

const readConfigOverride = (): Partial<GenerationDraft> => {
  const params = new URLSearchParams(window.location.search);
  const next: Partial<GenerationDraft> = {};

  const seed = params.get("seed");
  if (seed) next.seed = seed;

  const width = params.get("width");
  if (width)
    next.width = coerceInteger(width, DEFAULT_GENERATION_CONFIG.width, 1);

  const height = params.get("height");
  if (height)
    next.height = coerceInteger(height, DEFAULT_GENERATION_CONFIG.height, 1);

  const cells = params.get("cells");
  if (cells)
    next.cells = coerceInteger(cells, DEFAULT_GENERATION_CONFIG.cells, 1);

  const cultures = params.get("culturesCount");
  if (cultures) {
    next.culturesCount = coerceInteger(
      cultures,
      DEFAULT_GENERATION_CONFIG.culturesCount ?? 10,
      1,
    );
  }

  const states = params.get("statesCount");
  if (states) next.statesCount = coerceInteger(states, 1, 1);

  const towns = params.get("townsCount");
  if (towns) next.townsCount = coerceInteger(towns, 0, 0);

  const sizeVariety = params.get("sizeVariety");
  if (sizeVariety) {
    next.sizeVariety = Math.max(0, Number.parseFloat(sizeVariety) || 0);
  }

  const growthRate = params.get("growthRate");
  if (growthRate) {
    next.growthRate = Math.max(0.1, Number.parseFloat(growthRate) || 1);
  }

  const religionsNumber = params.get("religionsNumber");
  if (religionsNumber) {
    next.religionsNumber = coerceInteger(religionsNumber, 0, 0);
  }

  const precipitation = params.get("precipitation");
  if (precipitation) next.precipitation = coerceInteger(precipitation, 100, 1);

  const mapSize = params.get("mapSize");
  if (mapSize) next.mapSize = coerceInteger(mapSize, 100, 1);

  const latitude = params.get("latitude");
  if (latitude) next.latitude = coerceInteger(latitude, 50, 0);

  const longitude = params.get("longitude");
  if (longitude) next.longitude = coerceInteger(longitude, 50, 0);

  const template = params.get("heightTemplate");
  if (
    template === "continents" ||
    template === "archipelago" ||
    template === "inland-sea"
  ) {
    next.heightTemplate = template as HeightTemplate;
  }

  return next;
};

const toLibraryHeightTemplate = (
  template: AppHeightTemplate,
): HeightTemplate => {
  return template === "inland-sea" ? "mediterranean" : template;
};

const createRequestId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const createWorldWorker = (): Worker | null => {
  if (typeof Worker === "undefined") {
    return null;
  }

  return new Worker(new URL("../workers/generate.worker.ts", import.meta.url), {
    type: "module",
  });
};

const coerceInteger = (
  value: string,
  fallback: number,
  minimum: number,
): number => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(minimum, parsed);
};

const formatCount = (value: number): string =>
  new Intl.NumberFormat("en-US").format(value);

const formatDuration = (value: number | null): string => {
  if (value == null) {
    return "-";
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ms`;
};

const invertCameraPoint = (
  camera: CameraState,
  x: number,
  y: number,
): Readonly<{ worldX: number; worldY: number }> => ({
  worldX: (x - camera.x) / camera.zoom,
  worldY: (y - camera.y) / camera.zoom,
});

const fitCameraToWorld = (
  width: number,
  height: number,
  renderable: RenderableWorld,
): CameraState => {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const horizontalPadding = Math.max(12, Math.round(safeWidth * 0.015));
  const verticalPadding = Math.max(12, Math.round(safeHeight * 0.015));
  const availableWidth = Math.max(160, safeWidth - horizontalPadding * 2);
  const availableHeight = Math.max(160, safeHeight - verticalPadding * 2);
  const focusWidth = Math.max(1, renderable.width);
  const focusHeight = Math.max(1, renderable.height);
  const zoom = clampZoom(
    Math.min(availableWidth / focusWidth, availableHeight / focusHeight),
  );

  return {
    zoom,
    x: (safeWidth - renderable.width * zoom) / 2,
    y: (safeHeight - renderable.height * zoom) / 2,
  };
};

const fitCameraToParityWorld = (renderable: RenderableWorld): CameraState => ({
  x: 0,
  y: 0,
  zoom: 1,
});

const roundMaskCoord = (value: number): number => Math.round(value * 100) / 100;

const summarizeCell = (world: WorldGraphV1, cell: RenderCell) => {
  const temperature = world.cellsTemp[cell.id] ?? 0;
  const moisture = world.cellsPrec[cell.id] ?? 0;
  const area = world.cellsArea[cell.id] ?? 0;
  return [
    ["Cell", String(cell.id)],
    ["Type", cell.feature === 1 ? "Land" : "Water"],
    ["Center", `${Math.round(cell.centerX)}, ${Math.round(cell.centerY)}`],
    ["Height", String(world.cellsH[cell.id] ?? 0)],
    ["Biome", String(cell.biome)],
    ["Culture", String(cell.culture)],
    ["State", String(cell.state)],
    ["Province", String(cell.province)],
    ["Religion", String(cell.religion)],
    ["Zone", String(cell.zone)],
    ["River", String(cell.river)],
    ["Burg", String(cell.burg)],
    ["Military", String(cell.military)],
    ["Temp", String(temperature)],
    ["Moisture", String(moisture)],
    ["Area", area.toFixed(1)],
  ] as const;
};

export const App = () => {
  const terrainGeometryMode = readTerrainGeometryMode(window.location.search);
  const reviewMode = readReviewMode(window.location.search);
  const reviewMaskLayer = readReviewMaskLayer(window.location.search);
  const renderParityMode = isRenderParityReviewMode(reviewMode);
  const controller = createController();
  const [state, setState] = createSignal<ControllerState>(
    controller.getState(),
  );
  const [draft, setDraft] = createSignal<GenerationDraft>(
    toGenerationDraft(DEFAULT_GENERATION_CONFIG),
  );
  const [selectedPresetId, setSelectedPresetId] = createSignal("default");
  const [statusText, setStatusText] = createSignal("Ready to generate a map.");
  const [statusTone, setStatusTone] = createSignal<StatusTone>("idle");
  const [errorText, setErrorText] = createSignal<string | null>(null);
  const [lastGenerateMs, setLastGenerateMs] = createSignal<number | null>(null);
  const [canvasSize, setCanvasSize] = createSignal({ width: 960, height: 720 });
  const [activeRequest, setActiveRequest] = createSignal<Readonly<{
    id: string;
    kind: RequestKind;
  }> | null>(null);
  const [pendingLoadName, setPendingLoadName] = createSignal<string | null>(
    null,
  );
  const [pendingLoadPayload, setPendingLoadPayload] = createSignal<
    string | null
  >(null);

  let viewportElement: HTMLDivElement | undefined;
  let canvasElement: HTMLCanvasElement | undefined;
  let fileInputElement: HTMLInputElement | undefined;
  let renderer: CanvasMapRenderer | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let renderFrame = 0;
  let worker: Worker | null = null;
  let restoredCamera: CameraState | null = null;
  let mounted = false;
  let dragPointerId: number | null = null;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartCamera: CameraState = state().camera;

  const isGenerating = createMemo(() => activeRequest()?.kind === "generate");
  const isSaving = createMemo(() => activeRequest()?.kind === "serialize");
  const isLoading = createMemo(() => activeRequest()?.kind === "deserialize");
  const hasWorld = createMemo(() => state().world !== null);
  const generateButtonLabel = createMemo(() =>
    hasWorld() ? "Re-generate world" : "Generate world",
  );

  const refreshState = (): ControllerState => {
    const nextState = controller.getState();
    setState(nextState);
    return nextState;
  };

  const queueRender = (): void => {
    if (renderFrame !== 0) {
      return;
    }

    renderFrame = window.requestAnimationFrame(() => {
      renderFrame = 0;
      const nextState = state();
      renderer?.render({
        hoverCellId: nextState.hoverCellId,
        selectedCellId: nextState.selectedCellId,
      });
    });
  };

  const syncRendererState = (nextState: ControllerState): void => {
    if (!renderer) {
      return;
    }

    renderer.setWorld(nextState.renderable);
    renderer.setVisibility(nextState.visibility);
    renderer.setStyle(nextState.style);
    renderer.setCamera(nextState.camera);
    queueRender();
  };

  const fitCamera = (): void => {
    const nextState = state();
    const renderable = nextState.renderable;
    if (!renderable) {
      return;
    }

    if (renderParityMode) {
      controller.setCamera(fitCameraToParityWorld(renderable));
    } else {
      const size = canvasSize();
      controller.setCamera(
        fitCameraToWorld(size.width, size.height, renderable),
      );
    }
    syncRendererState(refreshState());
  };

  const applyWorld = (
    world: WorldGraphV1,
    elapsedMs: number | null,
    fitView: boolean,
    successText?: string,
  ): void => {
    controller.setWorld(world);
    let nextState = refreshState();

    if (restoredCamera) {
      controller.setCamera(restoredCamera);
      restoredCamera = null;
      nextState = refreshState();
    } else if (fitView) {
      const renderable = nextState.renderable;
      if (renderable) {
        if (renderParityMode) {
          controller.setCamera(fitCameraToParityWorld(renderable));
        } else {
          const size = canvasSize();
          controller.setCamera(
            fitCameraToWorld(size.width, size.height, renderable),
          );
        }
        nextState = refreshState();
      }
    }

    setLastGenerateMs(elapsedMs);
    setStatusTone("success");
    setStatusText(
      successText ??
        `Rendered ${formatCount(world.cellCount)} cells at ${world.width}x${world.height}.`,
    );
    setErrorText(null);
    syncRendererState(nextState);
  };

  const clearActiveRequest = (requestId?: string): void => {
    const current = activeRequest();
    if (!current) {
      return;
    }

    if (requestId && current.id !== requestId) {
      return;
    }

    setActiveRequest(null);
  };

  const downloadSerializedWorld = (payload: string): void => {
    const world = state().world;
    if (!world) {
      return;
    }

    const fileName = createWorldDownloadName(world.seed);
    const blob = new Blob([payload], { type: "application/json" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
    setStatusTone("success");
    setStatusText(`Saved ${fileName}.`);
    setErrorText(null);
  };

  const postGenerateRequest = (config: GenerationConfig): void => {
    if (!worker) {
      try {
        controller.generate(config);
        applyWorld(controller.getState().world as WorldGraphV1, null, true);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatusTone("error");
        setStatusText("Generation failed.");
        setErrorText(message);
      }
      return;
    }

    const requestId = createRequestId();
    setActiveRequest({ id: requestId, kind: "generate" });
    setStatusTone("working");
    setStatusText(
      `Generating ${config.heightTemplate ?? "continents"} preset...`,
    );
    setErrorText(null);
    worker.postMessage({
      type: "generate",
      requestId,
      config,
    } satisfies WorkerRequest);
  };

  const requestSaveWorld = (): void => {
    const world = state().world;
    if (!world) {
      return;
    }

    if (!worker) {
      try {
        downloadSerializedWorld(controller.saveWorld());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatusTone("error");
        setStatusText("Save failed.");
        setErrorText(message);
      }
      return;
    }

    const requestId = createRequestId();
    setActiveRequest({ id: requestId, kind: "serialize" });
    setStatusTone("working");
    setStatusText("Preparing world download...");
    setErrorText(null);
    worker.postMessage({
      type: "serialize",
      requestId,
      world,
    } satisfies WorkerRequest);
  };

  const openLoadDialog = (): void => {
    fileInputElement?.click();
  };

  const requestLoadWorld = (payload: string, fileName: string): void => {
    const schemaVersion = getSerializedWorldSchemaVersion(payload);
    if (
      schemaVersion !== null &&
      schemaVersion !== SUPPORTED_WORLD_SCHEMA_VERSION
    ) {
      setStatusTone("error");
      setStatusText(`Could not load ${fileName}.`);
      setErrorText(formatWorldLoadError(payload, "unsupported schemaVersion"));
      return;
    }

    if (!worker) {
      try {
        controller.loadWorld(payload);
        applyWorld(
          controller.getState().world as WorldGraphV1,
          null,
          true,
          `Loaded ${fileName}.`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatusTone("error");
        setStatusText(`Could not load ${fileName}.`);
        setErrorText(formatWorldLoadError(payload, message));
      }
      return;
    }

    const requestId = createRequestId();
    setPendingLoadName(fileName);
    setPendingLoadPayload(payload);
    setActiveRequest({ id: requestId, kind: "deserialize" });
    setStatusTone("working");
    setStatusText(`Loading ${fileName}...`);
    setErrorText(null);
    worker.postMessage({
      type: "deserialize",
      requestId,
      payload,
    } satisfies WorkerRequest);
  };

  const handleLoadFile = async (file: File | undefined): Promise<void> => {
    if (!file) {
      return;
    }

    try {
      const payload = await file.text();
      requestLoadWorld(payload, file.name || "world.json");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusTone("error");
      setStatusText(`Could not read ${file.name || "world.json"}.`);
      setErrorText(message);
    }
  };

  const cancelGeneration = (): void => {
    const current = activeRequest();
    if (!worker || !current || current.kind !== "generate") {
      return;
    }

    setStatusTone("working");
    setStatusText(
      "Cancellation requested. The worker will stop after the current step.",
    );
    worker.postMessage({
      type: "cancel",
      requestId: current.id,
    } satisfies WorkerRequest);
  };

  const updateDraft = <K extends keyof GenerationDraft>(
    key: K,
    value: GenerationDraft[K],
  ): void => {
    setDraft((current: GenerationDraft) => ({ ...current, [key]: value }));
  };

  const runGeneration = (): void => {
    const current = draft();
    const config: GenerationConfig = {
      ...DEFAULT_GENERATION_CONFIG,
      seed: current.seed.trim() || DEFAULT_GENERATION_CONFIG.seed,
      width: current.width,
      height: current.height,
      cells: current.cells,
      culturesCount: current.culturesCount,
      ...(current.statesCount !== null
        ? { statesCount: current.statesCount }
        : {}),
      ...(current.townsCount !== null
        ? { townsCount: current.townsCount }
        : {}),
      hiddenControls: {
        sizeVariety: current.sizeVariety,
        growthRate: current.growthRate,
        ...(current.religionsNumber !== null
          ? { religionsNumber: current.religionsNumber }
          : {}),
      },
      climate: {
        precipitation: current.precipitation,
        mapSize: current.mapSize,
        latitude: current.latitude,
        longitude: current.longitude,
      },
      heightTemplate: toLibraryHeightTemplate(current.heightTemplate),
    };
    postGenerateRequest(config);
  };

  const applyGenerationPreset = (presetId: string): void => {
    const preset = GENERATION_PRESETS.find((item) => item.id === presetId);
    setSelectedPresetId(presetId);
    if (!preset) {
      return;
    }

    setDraft((current: GenerationDraft) => ({
      ...current,
      ...preset.values,
      seed: `${preset.id}-${Date.now().toString(36)}`,
    }));
    setStatusText(preset.description);
    setStatusTone("idle");
  };

  const setVisibilityLayer = (key: VisibilityKey, value: boolean): void => {
    controller.setVisibilityLayer(key, value);
    syncRendererState(refreshState());
  };

  const applyVisibilityPreset = (
    presetName: keyof typeof PRESET_VISIBILITY,
  ): void => {
    controller.applyPreset(presetName);
    syncRendererState(refreshState());
    setStatusTone("idle");
    setStatusText(`Applied ${presetName} visibility preset.`);
  };

  const setStyleValue = (key: StyleKey, value: string): void => {
    controller.setStyle({
      ...state().style,
      [key]: value,
    });
    syncRendererState(refreshState());
  };

  const updatePointerInspection = (
    clientX: number,
    clientY: number,
  ): number | null => {
    const canvas = canvasElement;
    if (!canvas) {
      return null;
    }

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    const canvasX = ((clientX - rect.left) / rect.width) * canvas.width;
    const canvasY = ((clientY - rect.top) / rect.height) * canvas.height;
    const worldPoint = invertCameraPoint(state().camera, canvasX, canvasY);
    const hoveredCellId = controller.inspectAt(
      worldPoint.worldX,
      worldPoint.worldY,
    );
    syncRendererState(refreshState());
    return hoveredCellId;
  };

  const inspectedCell = createMemo(() => {
    const nextState = state();
    const renderable = nextState.renderable;
    if (!renderable) {
      return null;
    }
    const cellId = nextState.selectedCellId ?? nextState.hoverCellId;
    return cellId == null ? null : (renderable.cells[cellId] ?? null);
  });

  const workload = createMemo(() => {
    const renderable = state().renderable;
    if (!renderable) {
      return null;
    }
    return estimateRenderWorkload(renderable, state().visibility);
  });

  const inspectorRows = createMemo(() => {
    const cell = inspectedCell();
    const world = state().world;
    if (!cell || !world) {
      return [] as ReadonlyArray<readonly [string, string]>;
    }
    return summarizeCell(world, cell);
  });

  const worldCellCountText = createMemo(() => {
    const count = state().world?.cellCount;
    return count == null ? "-" : formatCount(count);
  });
  const renderStateCountText = createMemo(() => {
    const count = state().renderable?.states.length;
    return count == null ? "-" : formatCount(count);
  });
  const renderBurgCountText = createMemo(() => {
    const count = state().renderable?.burgs.length;
    return count == null ? "-" : formatCount(count);
  });

  onMount(() => {
    mounted = true;

    (window as WindowWithParityLoader).__fmgLoadParityWorld = (
      serializedWorld: string,
    ): boolean => {
      try {
        const world = deserializeWorld(serializedWorld);
        (window as WindowWithParityLoader).__fmgParityLoadError = undefined;
        applyWorld(world, 0, true, "Loaded parity world.");
        return true;
      } catch (error) {
        (window as WindowWithParityLoader).__fmgParityLoadError = String(error);
        return false;
      }
    };

    try {
      worker = createWorldWorker();
    } catch {
      worker = null;
    }

    if (worker) {
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        const current = activeRequest();
        if (!current || message.requestId !== current.id) {
          return;
        }

        if (message.type === "status") {
          if (message.stage === "cancelled") {
            clearActiveRequest(message.requestId);
            setStatusTone("idle");
            setStatusText("Generation cancelled.");
            setErrorText(null);
            return;
          }

          if (message.stage === "running") {
            setStatusTone("working");
            if (current.kind === "serialize") {
              setStatusText("Saving world...");
              return;
            }
            if (current.kind === "deserialize") {
              setStatusText(`Loading ${pendingLoadName() ?? "world.json"}...`);
              return;
            }
          }
          setStatusText(message.message);
          return;
        }

        if (message.type === "generated") {
          clearActiveRequest(message.requestId);
          applyWorld(message.world, message.elapsedMs, true);
          return;
        }

        if (message.type === "serialized") {
          clearActiveRequest(message.requestId);
          downloadSerializedWorld(message.payload);
          return;
        }

        if (message.type === "deserialized") {
          const fileName = pendingLoadName() ?? "world.json";
          clearActiveRequest(message.requestId);
          setPendingLoadName(null);
          setPendingLoadPayload(null);
          applyWorld(
            message.world,
            message.elapsedMs,
            true,
            `Loaded ${fileName}.`,
          );
          return;
        }

        if (message.type === "error") {
          const kind = current.kind;
          clearActiveRequest(message.requestId);
          setStatusTone("error");
          if (kind === "deserialize") {
            const fileName = pendingLoadName() ?? "world.json";
            const payload = pendingLoadPayload() ?? "";
            setPendingLoadName(null);
            setPendingLoadPayload(null);
            setStatusText(`Could not load ${fileName}.`);
            setErrorText(formatWorldLoadError(payload, message.message));
            return;
          }

          setStatusText(
            kind === "serialize" ? "Save failed." : "Generation failed.",
          );
          setErrorText(message.message);
        }
      };
    }

    if (renderParityMode) {
      controller.setVisibility(PHYSICAL_CORE_VISIBILITY);
      controller.setStyle(PHYSICAL_CORE_STYLE);
      controller.selectCell(null);
      refreshState();
      setStatusText("Prepared render parity review mode.");
    }

    const session = isLockedReviewMode(reviewMode) ? null : loadUiSession();
    const configOverride = readConfigOverride();
    if (Object.keys(configOverride).length > 0) {
      setDraft((current: GenerationDraft) => ({
        ...current,
        ...configOverride,
      }));
    }
    if (session) {
      controller.setVisibility(session.visibility);
      controller.setStyle(session.style);
      controller.selectCell(session.selectedCellId);
      restoredCamera = session.camera;
      refreshState();
      setStatusText("Restored previous UI session.");
    }

    if (viewportElement) {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) {
          return;
        }

        const nextWidth = Math.max(320, Math.round(entry.contentRect.width));
        const nextHeight = Math.max(320, Math.round(entry.contentRect.height));
        setCanvasSize({ width: nextWidth, height: nextHeight });
        renderer?.resize(nextWidth, nextHeight);
        const renderable = state().renderable;
        if (isLockedReviewMode(reviewMode) && renderable) {
          controller.setCamera(
            renderParityMode
              ? fitCameraToParityWorld(renderable)
              : fitCameraToWorld(nextWidth, nextHeight, renderable),
          );
          syncRendererState(refreshState());
          return;
        }
        queueRender();
      });
      resizeObserver.observe(viewportElement);
    }

    window.setTimeout(() => {
      if (mounted && !state().world) {
        if (Object.keys(configOverride).length > 0) {
          const mergedDraft = {
            ...toGenerationDraft(DEFAULT_GENERATION_CONFIG),
            ...draft(),
            ...configOverride,
          };
          setDraft(mergedDraft);
          const config: GenerationConfig = {
            ...DEFAULT_GENERATION_CONFIG,
            seed: mergedDraft.seed.trim() || DEFAULT_GENERATION_CONFIG.seed,
            width: mergedDraft.width,
            height: mergedDraft.height,
            cells: mergedDraft.cells,
            culturesCount: mergedDraft.culturesCount,
            ...(mergedDraft.statesCount !== null
              ? { statesCount: mergedDraft.statesCount }
              : {}),
            ...(mergedDraft.townsCount !== null
              ? { townsCount: mergedDraft.townsCount }
              : {}),
            hiddenControls: {
              sizeVariety: mergedDraft.sizeVariety,
              growthRate: mergedDraft.growthRate,
              ...(mergedDraft.religionsNumber !== null
                ? { religionsNumber: mergedDraft.religionsNumber }
                : {}),
            },
            climate: {
              precipitation: mergedDraft.precipitation,
              mapSize: mergedDraft.mapSize,
              latitude: mergedDraft.latitude,
              longitude: mergedDraft.longitude,
            },
            heightTemplate: toLibraryHeightTemplate(mergedDraft.heightTemplate),
          };
          postGenerateRequest(config);
          return;
        }
        runGeneration();
      }
    }, 0);
  });

  onCleanup(() => {
    (window as WindowWithParityLoader).__fmgLoadParityWorld = undefined;
    mounted = false;
    if (renderFrame !== 0) {
      window.cancelAnimationFrame(renderFrame);
    }
    resizeObserver?.disconnect();
    worker?.terminate();
  });

  createEffect(() => {
    const canvas = canvasElement;
    if (!canvas || renderer) {
      return;
    }

    const nextState = state();
    const size = canvasSize();
    renderer = new CanvasMapRenderer(
      canvas,
      nextState.visibility,
      nextState.style,
      nextState.camera,
      terrainGeometryMode,
      reviewMaskLayer,
    );
    renderer.resize(size.width, size.height);
    syncRendererState(nextState);
  });

  createEffect(() => {
    if (!mounted) {
      return;
    }

    if (isLockedReviewMode(reviewMode)) {
      return;
    }

    const nextState = state();
    saveUiSession({
      camera: nextState.camera,
      visibility: nextState.visibility,
      style: nextState.style,
      selectedCellId: nextState.selectedCellId,
    });
  });

  createEffect(() => {
    const nextState = state();
    if (!renderer) {
      return;
    }
    syncRendererState(nextState);
  });

  createEffect(() => {
    const size = canvasSize();
    if (!renderer) {
      return;
    }
    renderer.resize(size.width, size.height);
    queueRender();
  });

  const nextStatusToneClass = () => `status-pill status-${statusTone()}`;

  const resetStyle = (): void => {
    controller.setStyle(DEFAULT_STYLE);
    syncRendererState(refreshState());
  };

  const clearSelection = (): void => {
    controller.selectCell(null);
    syncRendererState(refreshState());
  };

  if (renderParityMode) {
    return (
      <main
        class="render-parity-shell"
        data-screenshot="render-parity-map"
        data-render-review="physical-core"
        data-render-mask-layer={reviewMaskLayer ?? "styled"}
        data-render-visible-layers="ocean,lakes,landmass,coastline,heightmap,rivers"
      >
        <div class="render-parity-viewport" ref={viewportElement}>
          {(reviewMaskLayer === "coastline" || reviewMaskLayer === "rivers") &&
          state().renderable ? (
            <svg
              data-screenshot={
                reviewMaskLayer === "coastline"
                  ? "render-parity-coastline-svg"
                  : "render-parity-rivers-svg"
              }
              class="render-parity-svg"
              viewBox={`0 0 ${state().renderable?.width ?? 0} ${state().renderable?.height ?? 0}`}
              aria-label={
                reviewMaskLayer === "coastline"
                  ? "Render parity coastline mask"
                  : "Render parity rivers mask"
              }
            >
              <title>
                {reviewMaskLayer === "coastline"
                  ? "Render parity coastline mask"
                  : "Render parity rivers mask"}
              </title>
              <rect
                width={state().renderable?.width ?? 0}
                height={state().renderable?.height ?? 0}
                fill="#ffffff"
              />
              {reviewMaskLayer === "coastline" ? (
                <g
                  fill="none"
                  stroke="#000000"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  stroke-width="2"
                >
                  <For
                    each={(state().renderable?.terrainFeatures ?? []).filter(
                      (feature) =>
                        feature.type === 3 && feature.pathVertexChain,
                    )}
                  >
                    {(feature) => {
                      const renderable = state().renderable;
                      if (!renderable) {
                        return null;
                      }
                      const chain = feature.pathVertexChain;
                      if (!chain) {
                        return null;
                      }
                      const path = buildFeaturePathFromVertexChain(
                        chain,
                        renderable.source.packVertexX,
                        renderable.source.packVertexY,
                        renderable.width,
                        renderable.height,
                      );
                      return path ? <path d={path} /> : null;
                    }}
                  </For>
                </g>
              ) : (
                <g
                  fill="none"
                  stroke="#000000"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  stroke-width="2"
                >
                  {(() => {
                    const renderable = state().renderable;
                    return renderable ? (
                      <For each={renderable.riverPaths}>
                        {(riverPath) => <path d={riverPath.maskPath} />}
                      </For>
                    ) : null;
                  })()}
                </g>
              )}
            </svg>
          ) : null}
          {!reviewMaskLayer && state().renderable
            ? (() => {
                const renderable = state().renderable;
                const styled = renderable
                  ? buildParityStyledSvgData(renderable)
                  : null;
                return renderable ? (
                  <svg
                    data-screenshot="render-parity-styled-svg"
                    data-river-path-count={styled?.riverPaths.length ?? 0}
                    class="render-parity-svg"
                    viewBox={`0 0 ${renderable.width} ${renderable.height}`}
                    aria-label="Render parity styled map"
                  >
                    <title>Render parity styled map</title>
                    <defs>
                      <g id="featurePaths">
                        <For each={styled?.featureDefs ?? []}>
                          {(featureDef) => (
                            <path
                              d={featureDef.d}
                              id={`feature_${featureDef.id}`}
                              data-f={featureDef.id}
                            />
                          )}
                        </For>
                      </g>
                      <mask id="land">
                        <For each={styled?.landMaskUses ?? []}>
                          {(id) => <use href={`#feature_${id}`} fill="white" />}
                        </For>
                        <For each={styled?.lakeMaskUses ?? []}>
                          {(id) => <use href={`#feature_${id}`} fill="black" />}
                        </For>
                      </mask>
                    </defs>
                    <g id="oceanBase">
                      <rect
                        x="0"
                        y="0"
                        width={renderable.width}
                        height={renderable.height}
                        fill="rgb(105, 137, 185)"
                      />
                    </g>
                    <g id="oceanLayers">
                      <For each={styled?.oceanPaths ?? []}>
                        {(path) => (
                          <path
                            d={path.d}
                            fill={path.fill}
                            fill-opacity={path.opacity}
                          />
                        )}
                      </For>
                    </g>
                    <g id="terrs">
                      <g id="landHeights" mask="url(#land)">
                        <rect
                          x="0"
                          y="0"
                          width={renderable.width}
                          height={renderable.height}
                          fill="rgb(105, 189, 169)"
                        />
                        <For each={styled?.heightPaths ?? []}>
                          {(path) => <path d={path.d} fill={path.fill} />}
                        </For>
                      </g>
                    </g>
                    <g id="lakes">
                      <g
                        id="freshwater"
                        fill="rgb(166, 193, 253)"
                        stroke="rgb(95, 121, 157)"
                        stroke-width="0.7"
                      >
                        <For each={styled?.lakeUses ?? []}>
                          {(id) => <use href={`#feature_${id}`} />}
                        </For>
                      </g>
                    </g>
                    <g
                      id="rivers"
                      fill="rgb(93, 151, 187)"
                      stroke="none"
                      fill-rule="nonzero"
                    >
                      <For each={styled?.riverPaths ?? []}>
                        {(riverPath) => (
                          <path id={`river${riverPath.id}`} d={riverPath.d} />
                        )}
                      </For>
                    </g>
                    <g id="coastline" fill="none" stroke-linejoin="round">
                      <g
                        id="sea_island"
                        stroke="rgb(31, 56, 70)"
                        stroke-width="0.7"
                      >
                        <For each={styled?.coastlineUses ?? []}>
                          {(id) => <use href={`#feature_${id}`} />}
                        </For>
                      </g>
                    </g>
                  </svg>
                ) : null;
              })()
            : null}
          <canvas
            data-screenshot="render-parity-canvas"
            ref={canvasElement}
            aria-label="Render parity map"
          />
        </div>
      </main>
    );
  }

  return (
    <div class="layout">
      <aside class="panel sidebar">
        <div class="panel-scroll">
          <section class="section hero-section">
            <div class="eyebrow">FMG UI Renderer</div>
            <h1>Solid app shell</h1>
            <p class="lead">
              Generate a world, tune overlays, and inspect the data already
              exposed by the adapter and renderer scaffold.
            </p>
            <div class="hero-actions">
              <button
                class="primary"
                type="button"
                onClick={runGeneration}
                disabled={isGenerating() || isSaving() || isLoading()}
              >
                {generateButtonLabel()}
              </button>
              <button
                class="warn"
                type="button"
                onClick={cancelGeneration}
                disabled={!isGenerating()}
              >
                Cancel generate
              </button>
              <button
                type="button"
                onClick={fitCamera}
                disabled={!state().renderable}
              >
                Reset view
              </button>
            </div>
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>World file</h2>
              <span class="hint">Worker-backed save and load</span>
            </div>
            <div class="transfer-actions">
              <button
                type="button"
                onClick={requestSaveWorld}
                disabled={
                  !hasWorld() || isSaving() || isGenerating() || isLoading()
                }
              >
                Save world
              </button>
              <button
                type="button"
                onClick={openLoadDialog}
                disabled={isSaving() || isGenerating() || isLoading()}
              >
                Load world
              </button>
            </div>
            <p class="empty-state transfer-copy">
              Export the current world as serialized JSON, then load it back
              into the same renderer. Unsupported schema versions are blocked
              with a clear UI error.
            </p>
            <input
              data-ui-smoke="load-world-input"
              ref={fileInputElement}
              class="visually-hidden"
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                void handleLoadFile(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>Generation</h2>
              <span class="hint">Worker-backed when available</span>
            </div>
            <label>
              Preset
              <select
                value={selectedPresetId()}
                onInput={(event) =>
                  applyGenerationPreset(event.currentTarget.value)
                }
              >
                <For each={GENERATION_PRESETS}>
                  {(preset) => (
                    <option value={preset.id}>{preset.label}</option>
                  )}
                </For>
              </select>
            </label>
            <div class="row">
              <label>
                Seed
                <input
                  type="text"
                  value={draft().seed}
                  onInput={(event) =>
                    updateDraft("seed", event.currentTarget.value)
                  }
                />
              </label>
              <label>
                Terrain
                <select
                  value={draft().heightTemplate}
                  onInput={(event) =>
                    updateDraft(
                      "heightTemplate",
                      event.currentTarget.value as AppHeightTemplate,
                    )
                  }
                >
                  <option value="continents">Continents</option>
                  <option value="archipelago">Archipelago</option>
                  <option value="inland-sea">Inland sea</option>
                </select>
              </label>
            </div>
            <div class="row">
              <label>
                Width
                <input
                  type="number"
                  min="320"
                  step="20"
                  value={draft().width}
                  onInput={(event) =>
                    updateDraft(
                      "width",
                      coerceInteger(
                        event.currentTarget.value,
                        draft().width,
                        320,
                      ),
                    )
                  }
                />
              </label>
              <label>
                Height
                <input
                  type="number"
                  min="320"
                  step="20"
                  value={draft().height}
                  onInput={(event) =>
                    updateDraft(
                      "height",
                      coerceInteger(
                        event.currentTarget.value,
                        draft().height,
                        320,
                      ),
                    )
                  }
                />
              </label>
            </div>
            <div class="row">
              <label>
                Cells
                <input
                  type="number"
                  min="500"
                  step="250"
                  value={draft().cells}
                  onInput={(event) =>
                    updateDraft(
                      "cells",
                      coerceInteger(
                        event.currentTarget.value,
                        draft().cells,
                        500,
                      ),
                    )
                  }
                />
              </label>
              <label>
                Cultures
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={draft().culturesCount}
                  onInput={(event) =>
                    updateDraft(
                      "culturesCount",
                      coerceInteger(
                        event.currentTarget.value,
                        draft().culturesCount,
                        1,
                      ),
                    )
                  }
                />
              </label>
            </div>
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>Visibility</h2>
              <div class="mini-actions">
                <button
                  type="button"
                  onClick={() => applyVisibilityPreset("physical")}
                >
                  Physical
                </button>
                <button
                  type="button"
                  onClick={() => applyVisibilityPreset("political")}
                >
                  Political
                </button>
                <button
                  type="button"
                  onClick={() => applyVisibilityPreset("all")}
                >
                  All
                </button>
              </div>
            </div>
            <div class="checkbox-grid">
              <For each={VISIBILITY_FIELDS}>
                {(field) => (
                  <label>
                    <input
                      type="checkbox"
                      checked={state().visibility[field.key]}
                      onInput={(event) =>
                        setVisibilityLayer(
                          field.key,
                          event.currentTarget.checked,
                        )
                      }
                    />
                    <span>{field.label}</span>
                  </label>
                )}
              </For>
            </div>
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>Style</h2>
              <button type="button" onClick={resetStyle}>
                Reset colors
              </button>
            </div>
            <div class="color-grid">
              <For each={STYLE_FIELDS}>
                {(field) => (
                  <label>
                    {field.label}
                    <input
                      type="color"
                      value={state().style[field.key]}
                      onInput={(event) =>
                        setStyleValue(field.key, event.currentTarget.value)
                      }
                    />
                  </label>
                )}
              </For>
            </div>
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>Status</h2>
              <span class={nextStatusToneClass()}>{statusTone()}</span>
            </div>
            <p class="status-line" data-ui-smoke="status-line">
              {statusText()}
            </p>
            <Show when={errorText()}>
              {(message) => <div class="banner">{message()}</div>}
            </Show>
            <div class="metric-grid compact-grid">
              <div>
                <span class="metric-label">Cells</span>
                <strong data-ui-smoke="metric-cells">
                  {worldCellCountText()}
                </strong>
              </div>
              <div>
                <span class="metric-label">States</span>
                <strong>{renderStateCountText()}</strong>
              </div>
              <div>
                <span class="metric-label">Burgs</span>
                <strong>{renderBurgCountText()}</strong>
              </div>
              <div>
                <span class="metric-label">Last run</span>
                <strong>{formatDuration(lastGenerateMs())}</strong>
              </div>
            </div>
            <Show when={workload()}>
              {(metrics) => (
                <div class="metric-grid compact-grid top-gap">
                  <div>
                    <span class="metric-label">Polygons</span>
                    <strong>{formatCount(metrics().polygonDraws)}</strong>
                  </div>
                  <div>
                    <span class="metric-label">Edges</span>
                    <strong>{formatCount(metrics().edgeChecks)}</strong>
                  </div>
                  <div>
                    <span class="metric-label">Routes</span>
                    <strong>{formatCount(metrics().routeDraws)}</strong>
                  </div>
                  <div>
                    <span class="metric-label">Points</span>
                    <strong>{formatCount(metrics().pointDraws)}</strong>
                  </div>
                </div>
              )}
            </Show>
          </section>

          <section class="section">
            <div class="section-title-row">
              <h2>Inspector</h2>
              <span class="hint">Click to pin, hover to preview</span>
            </div>
            <Show
              when={inspectorRows().length > 0}
              fallback={
                <p class="empty-state">Generate a world and hover a cell.</p>
              }
            >
              <table class="inspector-table" data-ui-smoke="inspector-table">
                <tbody>
                  <For each={inspectorRows()}>
                    {(row) => (
                      <tr>
                        <th>{row[0]}</th>
                        <td>{row[1]}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </section>
        </div>
      </aside>

      <main
        class="panel viewport-shell"
        data-screenshot="ui-shell"
        data-screenshot-viewport="ui-shell-physical"
      >
        <div class="viewport-toolbar">
          <div>
            <strong>Canvas</strong>
            <span class="hint">Wheel to zoom, drag to pan</span>
          </div>
          <div class="mini-actions">
            <button type="button" onClick={clearSelection}>
              Clear selection
            </button>
            <button
              type="button"
              onClick={fitCamera}
              disabled={!state().renderable}
            >
              Fit world
            </button>
          </div>
        </div>
        <div
          class="viewport"
          ref={viewportElement}
          data-screenshot="ui-shell-viewport"
        >
          <canvas
            data-screenshot="ui-shell-canvas"
            ref={canvasElement}
            onPointerDown={(event) => {
              if (!canvasElement) {
                return;
              }
              dragPointerId = event.pointerId;
              dragMoved = false;
              dragStartX = event.clientX;
              dragStartY = event.clientY;
              dragStartCamera = state().camera;
              canvasElement.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (dragPointerId === event.pointerId) {
                const deltaX = event.clientX - dragStartX;
                const deltaY = event.clientY - dragStartY;
                dragMoved =
                  dragMoved || Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3;
                controller.setCamera({
                  ...dragStartCamera,
                  x: dragStartCamera.x + deltaX,
                  y: dragStartCamera.y + deltaY,
                });
                syncRendererState(refreshState());
                return;
              }
              updatePointerInspection(event.clientX, event.clientY);
            }}
            onPointerUp={(event) => {
              if (dragPointerId !== event.pointerId) {
                return;
              }
              if (!dragMoved) {
                const cellId = updatePointerInspection(
                  event.clientX,
                  event.clientY,
                );
                controller.selectCell(cellId);
                syncRendererState(refreshState());
              }
              if (canvasElement?.hasPointerCapture(event.pointerId)) {
                canvasElement.releasePointerCapture(event.pointerId);
              }
              dragPointerId = null;
            }}
            onPointerLeave={() => {
              if (dragPointerId != null) {
                return;
              }
              controller.inspectAt(-1, -1);
              syncRendererState(refreshState());
            }}
            onWheel={(event) => {
              event.preventDefault();
              const canvas = canvasElement;
              if (!canvas) {
                return;
              }
              const rect = canvas.getBoundingClientRect();
              const canvasX =
                ((event.clientX - rect.left) / rect.width) * canvas.width;
              const canvasY =
                ((event.clientY - rect.top) / rect.height) * canvas.height;
              const currentCamera = state().camera;
              const worldPoint = invertCameraPoint(
                currentCamera,
                canvasX,
                canvasY,
              );
              const zoomFactor = event.deltaY > 0 ? 0.9 : 1.1;
              const nextZoom = clampZoom(currentCamera.zoom * zoomFactor);
              controller.setCamera({
                zoom: nextZoom,
                x: canvasX - worldPoint.worldX * nextZoom,
                y: canvasY - worldPoint.worldY * nextZoom,
              });
              syncRendererState(refreshState());
            }}
          />
          <div class="viewport-overlay">
            <div class="overlay-chip" data-ui-smoke="hover-chip">
              {state().hoverCellId != null
                ? `Hover ${state().hoverCellId}`
                : "Hover none"}
            </div>
            <div class="overlay-chip" data-ui-smoke="selected-chip">
              {state().selectedCellId != null
                ? `Selected ${state().selectedCellId}`
                : "Selection none"}
            </div>
            <div class="overlay-chip">
              Zoom {state().camera.zoom.toFixed(2)}x
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
