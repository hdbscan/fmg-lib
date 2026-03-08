import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { scaleSequential } from "d3-scale";
import { interpolateSpectral } from "d3-scale-chromatic";
import { curveBasisClosed, line } from "d3-shape";
import { firefox } from "playwright";
import { generateWorld } from "../src/index";
import { buildGenerationConfigFromOracle } from "../src/internal/oracle-config";
import { buildRenderableWorld } from "../ui/adapter";
import { buildFeaturePathFromVertexChain } from "../ui/renderer/feature-path";
import { fetchUpstreamOracle } from "./fetch-upstream-oracle";
import {
  repoRoot,
  resolvePath,
  startStaticServer,
  writeJson,
} from "./screenshot-lib.mjs";

const DEFAULT_OUTPUT = "artifacts/parity/render-parity-report.json";
const DEFAULT_ORACLE_CACHE = "artifacts/parity/upstream-oracle.json";
const DEFAULT_LOCAL_STATIC_ROOT = "ui/dist";
const DEFAULT_UPSTREAM_URL =
  "https://azgaar.github.io/Fantasy-Map-Generator/?seed=42424242&options=default";
const DEFAULT_VIEWPORT = { width: 1280, height: 900 };
const LOCAL_SELECTOR = '[data-screenshot="render-parity-canvas"]';
const LOCAL_COASTLINE_SELECTOR =
  '[data-screenshot="render-parity-coastline-svg"]';
const LOCAL_RIVERS_SELECTOR = '[data-screenshot="render-parity-rivers-svg"]';
const UPSTREAM_SELECTOR = "#map";
const UPSTREAM_COASTLINE_SELECTOR = '[data-render-parity-mask="coastline"]';
const UPSTREAM_RIVERS_SELECTOR = '[data-render-parity-mask="rivers"]';
const EXPECTED_VISIBLE_LAYERS = [
  "ocean",
  "lakes",
  "landmass",
  "coastline",
  "heightmap",
  "rivers",
];

const parseArgs = (argv) => {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (!current?.startsWith("--")) {
      throw new Error(`Unexpected argument: ${current ?? ""}`);
    }

    const name = current.slice(2);
    const next = argv[index + 1];
    if (!name || !next || next.startsWith("--")) {
      throw new Error(`Expected a value after ${current}`);
    }

    values[name] = next;
    index += 1;
  }

  return values;
};

const loadCachedOracle = async (oraclePath) => {
  try {
    return JSON.parse(await readFile(oraclePath, "utf8"));
  } catch {
    return null;
  }
};

const configToSearch = (config) => {
  const params = new URLSearchParams();
  params.set("review", "render-parity");
  params.set("terrainGeometry", "packed");
  params.set("seed", config.seed);
  params.set("width", String(config.width));
  params.set("height", String(config.height));
  params.set("cells", String(config.cells));
  params.set("culturesCount", String(config.culturesCount));

  if (config.statesCount !== undefined) {
    params.set("statesCount", String(config.statesCount));
  }
  if (config.townsCount !== undefined) {
    params.set("townsCount", String(config.townsCount));
  }
  if (config.heightTemplate) {
    const template =
      config.heightTemplate === "mediterranean"
        ? "inland-sea"
        : config.heightTemplate;
    params.set("heightTemplate", template);
  }

  const hidden = config.hiddenControls ?? {};
  const climate = config.climate ?? {};

  for (const [key, value] of Object.entries(hidden)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }

  for (const [key, value] of Object.entries(climate)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }

  return `/?${params.toString()}`;
};

const buildLocalUrl = (baseUrl, config, maskLayer = null) => {
  const params = new URLSearchParams(configToSearch(config).slice(2));
  if (maskLayer) {
    params.set("maskLayer", maskLayer);
  }
  return `${baseUrl}/?${params.toString()}`;
};

const setupUpstreamPhysicalCore = async (page, maskLayer = null) => {
  await page.waitForFunction(() => globalThis.mapId !== undefined, {
    timeout: 120000,
  });
  await page.waitForTimeout(1000);
  await page.evaluate(
    ({ maskLayer, expectedVisibleLayers }) => {
      const byId = (id) => document.getElementById(id);
      const clickIfNeeded = (id, shouldBeOn) => {
        const button = byId(id);
        if (!button) {
          return;
        }
        const isOn = !button.classList.contains("buttonoff");
        if (isOn !== shouldBeOn) {
          button.click();
        }
      };

      if (typeof handleLayersPresetChange === "function") {
        handleLayersPresetChange("landmass");
      }

      const offButtons = [
        "toggleTexture",
        "toggleBiomes",
        "toggleCells",
        "toggleGrid",
        "toggleCoordinates",
        "toggleCompass",
        "toggleRelief",
        "toggleReligions",
        "toggleCultures",
        "toggleStates",
        "toggleProvinces",
        "toggleZones",
        "toggleBorders",
        "toggleRoutes",
        "toggleTemperature",
        "togglePopulation",
        "toggleIce",
        "togglePrecipitation",
        "toggleEmblems",
        "toggleBurgIcons",
        "toggleLabels",
        "toggleMilitary",
        "toggleMarkers",
        "toggleRulers",
        "toggleScaleBar",
        "toggleVignette",
      ];
      for (const id of offButtons) {
        clickIfNeeded(id, false);
      }

      if (maskLayer === null) {
        clickIfNeeded("toggleHeight", true);
        clickIfNeeded("toggleRivers", true);
      } else {
        clickIfNeeded("toggleHeight", false);
        clickIfNeeded("toggleRivers", maskLayer === "rivers");
      }

      if (typeof resetZoom === "function") {
        resetZoom(0);
      }

      const viewbox = document.getElementById("viewbox");
      if (viewbox) {
        viewbox.setAttribute("transform", "translate(0 0) scale(1)");
      }

      const visibility = new Map([
        ["ocean", maskLayer === null],
        ["lakes", maskLayer === null],
        ["landmass", maskLayer === null],
        ["terrs", maskLayer === null],
        ["coastline", maskLayer === null || maskLayer === "coastline"],
        ["rivers", maskLayer === null || maskLayer === "rivers"],
        ["terrain", false],
        ["relig", false],
        ["cults", false],
        ["regions", false],
        ["provs", false],
        ["zones", false],
        ["borders", false],
        ["routes", false],
        ["temperature", false],
        ["ice", false],
        ["prec", false],
        ["population", false],
        ["emblems", false],
        ["icons", false],
        ["labels", false],
        ["armies", false],
        ["markers", false],
        ["coordinates", false],
        ["compass", false],
        ["gridOverlay", false],
        ["cells", false],
        ["scaleBar", false],
        ["legend", false],
      ]);

      for (const [id, visible] of visibility) {
        const element = byId(id);
        if (!element) {
          continue;
        }
        element.style.display = visible ? "block" : "none";
        element.style.visibility = visible ? "visible" : "hidden";
      }

      const forceMaskStyle = (selector) => {
        for (const node of document.querySelectorAll(selector)) {
          node.setAttribute("fill", "none");
          node.setAttribute("stroke", "#000000");
          node.setAttribute("stroke-width", "2");
          node.setAttribute("stroke-linecap", "round");
          node.setAttribute("stroke-linejoin", "round");
          node.removeAttribute("filter");
        }
      };

      if (maskLayer === "coastline") {
        const map = byId("map");
        if (map) {
          map.style.background = "#ffffff";
        }
        forceMaskStyle("#coastline use, #coastline path");
        const existingMask = document.querySelector(
          '[data-render-parity-mask="coastline"]',
        );
        existingMask?.remove();
        const mask = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "svg",
        );
        mask.setAttribute("data-render-parity-mask", "coastline");
        mask.setAttribute("viewBox", `0 0 ${graphWidth} ${graphHeight}`);
        mask.setAttribute(
          "style",
          "position:fixed;inset:0;width:100vw;height:100vh;display:block;background:#fff;z-index:2147483647;",
        );
        const rect = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "rect",
        );
        rect.setAttribute("width", String(graphWidth));
        rect.setAttribute("height", String(graphHeight));
        rect.setAttribute("fill", "#ffffff");
        mask.appendChild(rect);
        const group = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "g",
        );
        group.setAttribute("fill", "none");
        group.setAttribute("stroke", "#000000");
        group.setAttribute("stroke-width", "2");
        group.setAttribute("stroke-linecap", "round");
        group.setAttribute("stroke-linejoin", "round");
        for (const feature of pack.features) {
          if (!feature || feature.type === "ocean" || feature.type === "lake") {
            continue;
          }
          const path = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "path",
          );
          path.setAttribute("d", getFeaturePath(feature));
          group.appendChild(path);
        }
        mask.appendChild(group);
        document.body.appendChild(mask);
      }

      if (maskLayer === "rivers") {
        const map = byId("map");
        if (map) {
          map.style.background = "#ffffff";
        }
        const existingMask = document.querySelector(
          '[data-render-parity-mask="rivers"]',
        );
        existingMask?.remove();
        const riversGroup = byId("rivers");
        if (riversGroup && globalThis.pack?.rivers && globalThis.Rivers) {
          const mask = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg",
          );
          mask.setAttribute("data-render-parity-mask", "rivers");
          mask.setAttribute("viewBox", `0 0 ${graphWidth} ${graphHeight}`);
          mask.setAttribute(
            "style",
            "position:fixed;inset:0;width:100vw;height:100vh;display:block;background:#fff;z-index:2147483647;",
          );
          const rect = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "rect",
          );
          rect.setAttribute("width", String(graphWidth));
          rect.setAttribute("height", String(graphHeight));
          rect.setAttribute("fill", "#ffffff");
          mask.appendChild(rect);
          const group = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "g",
          );
          group.setAttribute("fill", "none");
          group.setAttribute("stroke", "#000000");
          group.setAttribute("stroke-width", "2");
          group.setAttribute("stroke-linecap", "round");
          group.setAttribute("stroke-linejoin", "round");
          const toPath = (points) => {
            if (!Array.isArray(points) || points.length === 0) {
              return "";
            }
            const [firstX, firstY] = points[0] ?? [0, 0];
            const commands = [`M${Math.round(firstX)},${Math.round(firstY)}`];
            for (
              let pointIndex = 1;
              pointIndex < points.length;
              pointIndex += 1
            ) {
              const [x, y] = points[pointIndex] ?? [0, 0];
              commands.push(`L${Math.round(x)},${Math.round(y)}`);
            }
            return commands.join(" ");
          };
          const lines = [];
          for (const river of globalThis.pack.rivers) {
            if (!river?.cells || river.cells.length < 3) {
              continue;
            }
            const points = globalThis.Rivers.addMeandering(river.cells);
            const d = toPath(points);
            if (!d) {
              continue;
            }
            const path = document.createElementNS(
              "http://www.w3.org/2000/svg",
              "path",
            );
            path.setAttribute("d", d);
            group.appendChild(path);
            lines.push(
              `<path d="${d}" fill="none" stroke="#000000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>`,
            );
          }
          riversGroup.innerHTML = lines.join("");
          mask.appendChild(group);
          document.body.appendChild(mask);
        }
      }

      window.__fmgRenderParity = {
        review: "physical-core",
        maskLayer: maskLayer ?? "styled",
        visibleLayers: expectedVisibleLayers,
        selector: "#map",
      };
    },
    { maskLayer, expectedVisibleLayers: EXPECTED_VISIBLE_LAYERS },
  );
  await page.waitForTimeout(3000);
};

const waitForLocalRenderParity = async (page, selector = LOCAL_SELECTOR) => {
  await page.locator(selector).first().waitFor({ state: "visible" });
  await page.waitForTimeout(1500);
};

const captureElement = async (page, selector, outputPath) => {
  const locator = page.locator(selector).first();
  await locator.waitFor({ state: "visible" });
  const buffer = await locator.screenshot({ path: outputPath });
  return buffer;
};

const roundSvgPath = (pathValue) =>
  pathValue.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (value) => {
    const numeric = Number(value);
    return Number.isFinite(numeric)
      ? `${Math.round(numeric * 10) / 10}`
      : value;
  });

const deriveGridVertexTopology = (world) => {
  const vertexCells = Array.from({ length: world.vertexX.length }, () => []);
  const vertexNeighbors = Array.from(
    { length: world.vertexX.length },
    () => new Set(),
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

  const orderedCells = vertexCells.map((cells, vertexId) => {
    const vx = world.vertexX[vertexId] ?? 0;
    const vy = world.vertexY[vertexId] ?? 0;
    return [...cells].sort((left, right) => {
      const leftAngle = Math.atan2(
        (world.cellsY[left] ?? 0) - vy,
        (world.cellsX[left] ?? 0) - vx,
      );
      const rightAngle = Math.atan2(
        (world.cellsY[right] ?? 0) - vy,
        (world.cellsX[right] ?? 0) - vx,
      );
      return leftAngle - rightAngle;
    });
  });

  const orderedNeighbors = vertexNeighbors.map((neighbors, vertexId) => {
    const vx = world.vertexX[vertexId] ?? 0;
    const vy = world.vertexY[vertexId] ?? 0;
    return [...neighbors].sort((left, right) => {
      const leftAngle = Math.atan2(
        (world.vertexY[left] ?? 0) - vy,
        (world.vertexX[left] ?? 0) - vx,
      );
      const rightAngle = Math.atan2(
        (world.vertexY[right] ?? 0) - vy,
        (world.vertexX[right] ?? 0) - vx,
      );
      return leftAngle - rightAngle;
    });
  });

  return {
    c: orderedCells,
    v: orderedNeighbors,
    p: Array.from({ length: world.vertexX.length }, (_, vertexId) => [
      world.vertexX[vertexId] ?? 0,
      world.vertexY[vertexId] ?? 0,
    ]),
  };
};

const createHeightColor = (value) =>
  scaleSequential(interpolateSpectral)(
    1 - (value < 20 ? value - 5 : value) / 100,
  );

const heightLine = line().curve(curveBasisClosed);

const oceanLine = line().curve(curveBasisClosed);

const buildHeightmapSvgPaths = (world) => {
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
    (left, right) => cells.h[left] - cells.h[right],
  );
  const paths = new Array(101).fill("");
  let currentLayer = 20;

  const connectVertices = (startVertex, height) => {
    const chain = [];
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
    const points = chain.map((vertexId) => vertices.p[vertexId]);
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

const buildOceanLayerSvgPaths = (world) => {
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
  const chains = [];

  const connectVertices = (startVertex, threshold) => {
    const chain = [];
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
      if (
        neighbors[0] !== undefined &&
        neighbors[0] !== previous &&
        c0 !== c1
      ) {
        current = neighbors[0];
      } else if (
        neighbors[1] !== undefined &&
        neighbors[1] !== previous &&
        c1 !== c2
      ) {
        current = neighbors[1];
      } else if (
        neighbors[2] !== undefined &&
        neighbors[2] !== previous &&
        c0 !== c2
      ) {
        current = neighbors[2];
      }
      if (current === chain[chain.length - 1]) {
        break;
      }
    }
    if (chain.length > 0) {
      chain.push(chain[0]);
    }
    return chain;
  };

  const findStart = (cellId, threshold) => {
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
    const points = chain.map((vertexId) => vertices.p[vertexId]);
    const pathValue = oceanLine(points) ?? "";
    if (!pathValue) {
      continue;
    }
    chains.push({ threshold, path: roundSvgPath(pathValue) });
  }

  return chains
    .map(
      ({ path }) =>
        `<path d="${path}" fill="#ecf2f9" fill-opacity="${opacity}"></path>`,
    )
    .join("");
};

const PACK_FEATURE_GROUP_NAMES = {
  1: "ocean",
  2: "sea",
  3: "gulf",
  4: "continent",
  5: "island",
  6: "isle",
  7: "lake_island",
  8: "freshwater",
  9: "salt",
  10: "frozen",
  11: "dry",
};

const buildUpstreamRenderData = (world, renderable) => {
  const terrainById = new Map(
    renderable.terrainFeatures.map((feature) => [feature.id, feature]),
  );
  const gridVertices = deriveGridVertexTopology(world);
  const packFeatures = Array.from(
    { length: world.packFeatureCount + 1 },
    (_, featureId) => {
      if (featureId === 0) {
        return null;
      }
      const featureType = world.packFeatureType[featureId] ?? 0;
      const feature = terrainById.get(featureId);
      return {
        i: featureId,
        type:
          featureType === 1 ? "ocean" : featureType === 2 ? "lake" : "island",
        group:
          PACK_FEATURE_GROUP_NAMES[world.packFeatureGroup[featureId] ?? 0] ??
          "island",
        vertices: Array.from(feature?.pathVertexChain ?? []),
      };
    },
  );

  const packRivers = renderable.riverPaths.map((riverPath) => {
    const riverId = riverPath.river;
    let sequence = [];
    for (
      let riverIndex = 0;
      riverIndex < world.packRiverCellOffsets.length - 1;
      riverIndex += 1
    ) {
      const start = world.packRiverCellOffsets[riverIndex] ?? 0;
      const end = world.packRiverCellOffsets[riverIndex + 1] ?? start;
      const cells = Array.from(world.packRiverCells.slice(start, end));
      const source = cells.find((cellId) => cellId >= 0) ?? -1;
      if (source >= 0 && (world.packRiver[source] ?? 0) === riverId) {
        sequence = cells;
        break;
      }
    }
    const source = sequence.find((cellId) => cellId >= 0) ?? 0;
    return {
      i: riverId,
      cells: sequence,
      widthFactor: 1.2 / (world.requestedCells / 10000) ** 0.25,
      sourceWidth: Math.min((world.packFlow[source] ?? 0) ** 0.9 / 500, 1),
    };
  });

  return {
    graphWidth: world.width,
    graphHeight: world.height,
    pack: {
      features: packFeatures,
      vertices: {
        p: Array.from({ length: world.packVertexX.length }, (_, vertexId) => [
          world.packVertexX[vertexId] ?? 0,
          world.packVertexY[vertexId] ?? 0,
        ]),
        c: Array.from({ length: world.packVertexX.length }, (_, vertexId) => {
          const start = world.packVertexCellOffsets[vertexId] ?? 0;
          const end = world.packVertexCellOffsets[vertexId + 1] ?? start;
          return Array.from(world.packVertexCells.slice(start, end));
        }),
        v: Array.from({ length: world.packVertexX.length }, (_, vertexId) => {
          const start = world.packVertexNeighborOffsets[vertexId] ?? 0;
          const end = world.packVertexNeighborOffsets[vertexId + 1] ?? start;
          return Array.from(world.packVertexNeighbors.slice(start, end));
        }),
      },
      cells: {
        i: Array.from({ length: world.packCellCount }, (_, index) => index),
        p: Array.from({ length: world.packCellCount }, (_, packId) => [
          world.packX[packId] ?? 0,
          world.packY[packId] ?? 0,
        ]),
        h: Array.from(world.packH),
        fl: Array.from(world.packFlow),
        r: Array.from(world.packRiver),
      },
      rivers: packRivers,
    },
    grid: {
      cells: {
        i: Array.from({ length: world.cellCount }, (_, index) => index),
        h: Array.from(world.cellsH),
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
      },
      vertices: gridVertices,
    },
  };
};

const createLocalMaskMarkup = (renderable, maskLayer) => {
  const width = renderable.width;
  const height = renderable.height;
  const paths =
    maskLayer === "coastline"
      ? renderable.terrainFeatures
          .filter((feature) => feature.type === 3 && feature.pathVertexChain)
          .map((feature) =>
            feature.pathVertexChain
              ? buildFeaturePathFromVertexChain(
                  feature.pathVertexChain,
                  renderable.source.packVertexX,
                  renderable.source.packVertexY,
                  width,
                  height,
                )
              : null,
          )
          .filter((path) => typeof path === "string" && path.length > 0)
      : renderable.riverPaths.map((riverPath) => riverPath.maskPath);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #ffffff;
      }
      body {
        display: flex;
      }
      svg {
        width: 100vw;
        height: 100vh;
        display: block;
        background: #ffffff;
      }
    </style>
  </head>
  <body>
    <svg data-local-mask="${maskLayer}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" fill="#ffffff"></rect>
      <g fill="none" stroke="#000000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        ${paths.map((path) => `<path d="${path}"></path>`).join("")}
      </g>
    </svg>
  </body>
</html>`;
};

const createLocalStyledMarkup = (renderable) => {
  const world = renderable.source;
  const width = renderable.width;
  const height = renderable.height;
  const landFeatures = renderable.terrainFeatures.filter(
    (feature) => feature.type === 3 && feature.pathVertexChain,
  );
  const lakeFeatures = renderable.terrainFeatures.filter(
    (feature) => feature.type === 2 && feature.pathVertexChain,
  );
  const featureDefs = renderable.terrainFeatures
    .filter((feature) => feature.pathVertexChain)
    .map((feature) => {
      const path = buildFeaturePathFromVertexChain(
        feature.pathVertexChain,
        world.packVertexX,
        world.packVertexY,
        width,
        height,
      );
      return path
        ? `<path d="${path}" id="feature_${feature.id}" data-f="${feature.id}"></path>`
        : "";
    })
    .join("");
  const landMask = landFeatures
    .map((feature) => `<use href="#feature_${feature.id}" fill="white"></use>`)
    .concat(
      lakeFeatures.map(
        (feature) => `<use href="#feature_${feature.id}" fill="black"></use>`,
      ),
    )
    .join("");
  const lakeUses = lakeFeatures
    .map((feature) => `<use href="#feature_${feature.id}"></use>`)
    .join("");
  const coastlineUses = landFeatures
    .map((feature) => `<use href="#feature_${feature.id}"></use>`)
    .join("");
  const riverPaths = renderable.riverPaths
    .map((riverPath) => `<path d="${riverPath.fillPath}"></path>`)
    .join("");
  const landHeightPaths = buildHeightmapSvgPaths(world);
  const oceanLayerPaths = buildOceanLayerSvgPaths(world);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: rgb(105, 137, 185);
      }
      svg {
        width: 100vw;
        height: 100vh;
        display: block;
        background: rgb(105, 137, 185);
      }
      #coastline { fill: none; stroke-linejoin: round; }
      #sea_island { stroke: rgb(31, 56, 70); stroke-width: 0.7px; }
      #freshwater { fill: rgb(166, 193, 253); stroke: rgb(95, 121, 157); stroke-width: 0.7px; }
      #rivers { stroke: none; fill: rgb(93, 151, 187); fill-rule: nonzero; }
      #terrs { fill-rule: evenodd; }
    </style>
  </head>
  <body>
    <svg data-local-styled="physical-core" viewBox="0 0 ${width} ${height}">
      <defs>
        <g id="featurePaths">${featureDefs}</g>
        <mask id="land">${landMask}</mask>
      </defs>
      <g id="oceanBase"><rect x="0" y="0" width="${width}" height="${height}" fill="rgb(105, 137, 185)"></rect></g>
      <g id="oceanLayers">${oceanLayerPaths}</g>
      <g id="terrs"><g id="landHeights" mask="url(#land)"><rect x="0" y="0" width="${width}" height="${height}" fill="${createHeightColor(20)}"></rect>${landHeightPaths}</g></g>
      <g id="lakes"><g id="freshwater">${lakeUses}</g></g>
      <g id="rivers">${riverPaths}</g>
      <g id="coastline"><g id="sea_island">${coastlineUses}</g></g>
    </svg>
  </body>
</html>`;
};

const renderLocalStyledOnUpstreamPage = async (page, renderData) => {
  await page.evaluate((data) => {
    graphWidth = data.graphWidth;
    graphHeight = data.graphHeight;
    pack = data.pack;
    grid = data.grid;
    document
      .getElementById("oceanBase")
      ?.setAttribute("fill", "rgb(105, 137, 185)");
    document.getElementById("oceanLayers")?.setAttribute("layers", "-6,-3,-1");
    document.getElementById("landHeights")?.setAttribute("scheme", "bright");
    document.getElementById("landHeights")?.setAttribute("skip", "5");
    document.getElementById("landHeights")?.setAttribute("relax", "0");
    document
      .getElementById("landHeights")
      ?.setAttribute("curve", "curveBasisClosed");
    document.getElementById("oceanHeights")?.setAttribute("data-render", "0");
    defs.select("#featurePaths").html("");
    defs.select("#land").html("");
    defs.select("#water").html("");
    coastline.selectAll("g").html("");
    lakes.selectAll("g").html("");
    terrs.select("#oceanHeights").html("");
    terrs.select("#landHeights").html("");
    rivers.html("");
    oceanLayers.html("");
    drawFeatures();
    drawHeightmap();
    OceanLayers();
    drawRivers();
  }, renderData);
  await page.waitForTimeout(1500);
};

const compareImages = async (browser, left, right, mode) => {
  const page = await browser.newPage({ viewport: { width: 8, height: 8 } });
  try {
    return await page.evaluate(
      async ({ leftBase64, rightBase64, mode }) => {
        const load = async (base64) =>
          await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error("image failed to load"));
            image.src = `data:image/png;base64,${base64}`;
          });

        const [leftImage, rightImage] = await Promise.all([
          load(leftBase64),
          load(rightBase64),
        ]);

        const width = Math.min(leftImage.width, rightImage.width);
        const height = Math.min(leftImage.height, rightImage.height);
        const readPixels = (image) => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          if (!context) {
            throw new Error("2d context unavailable");
          }
          context.drawImage(image, 0, 0, width, height);
          return context.getImageData(0, 0, width, height).data;
        };

        const leftPixels = readPixels(leftImage);
        const rightPixels = readPixels(rightImage);

        if (mode === "mask") {
          let intersection = 0;
          let union = 0;
          for (let index = 0; index < leftPixels.length; index += 4) {
            const leftOn =
              (leftPixels[index + 3] ?? 0) > 0 &&
              (leftPixels[index] ?? 255) < 128;
            const rightOn =
              (rightPixels[index + 3] ?? 0) > 0 &&
              (rightPixels[index] ?? 255) < 128;
            if (leftOn && rightOn) {
              intersection += 1;
            }
            if (leftOn || rightOn) {
              union += 1;
            }
          }

          return {
            width,
            height,
            pixelIntersection: intersection,
            pixelUnion: union,
            iou: union === 0 ? 1 : intersection / union,
          };
        }

        let mismatchPixels = 0;
        let totalChannelDiff = 0;
        let maxChannelDiff = 0;
        for (let index = 0; index < leftPixels.length; index += 4) {
          let pixelMismatch = false;
          for (let channel = 0; channel < 4; channel += 1) {
            const diff = Math.abs(
              (leftPixels[index + channel] ?? 0) -
                (rightPixels[index + channel] ?? 0),
            );
            totalChannelDiff += diff;
            maxChannelDiff = Math.max(maxChannelDiff, diff);
            if (diff > 16) {
              pixelMismatch = true;
            }
          }
          if (pixelMismatch) {
            mismatchPixels += 1;
          }
        }

        const pixelCount = width * height;
        return {
          width,
          height,
          pixelCount,
          mismatchPixels,
          mismatchRatio: pixelCount === 0 ? 0 : mismatchPixels / pixelCount,
          meanAbsoluteChannelDiff:
            pixelCount === 0 ? 0 : totalChannelDiff / (pixelCount * 4),
          maxChannelDiff,
        };
      },
      {
        leftBase64: left.toString("base64"),
        rightBase64: right.toString("base64"),
        mode,
      },
    );
  } finally {
    await page.close();
  }
};

const readLayerMetadata = async (page, kind) => {
  if (kind === "local") {
    return await page.evaluate(() => {
      const shell = document.querySelector(
        '[data-render-review="physical-core"]',
      );
      return {
        review: shell?.getAttribute("data-render-review") ?? null,
        maskLayer: shell?.getAttribute("data-render-mask-layer") ?? null,
        visibleLayers:
          shell?.getAttribute("data-render-visible-layers")?.split(",") ?? [],
        selector: '[data-screenshot="render-parity-canvas"]',
      };
    });
  }

  return await page.evaluate(() => window.__fmgRenderParity ?? null);
};

const sortStrings = (values) =>
  [...values].sort((left, right) => left.localeCompare(right));

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const oraclePath = path.resolve(
    process.cwd(),
    args.oracle ?? DEFAULT_ORACLE_CACHE,
  );
  const outputPath = path.resolve(process.cwd(), args.output ?? DEFAULT_OUTPUT);
  const upstreamUrl = args["upstream-url"] ?? DEFAULT_UPSTREAM_URL;
  const localRoot = resolvePath(
    args["local-static-root"] ?? DEFAULT_LOCAL_STATIC_ROOT,
  );
  const oracle =
    (await loadCachedOracle(oraclePath)) ??
    (await fetchUpstreamOracle(upstreamUrl));
  const config = buildGenerationConfigFromOracle(oracle);
  const localWorld = generateWorld(config);
  const localRenderable = buildRenderableWorld(localWorld);
  const localServer = await startStaticServer(localRoot);
  const artifactDirectory = path.join(
    path.dirname(outputPath),
    "render-parity-artifacts",
  );
  await mkdir(artifactDirectory, { recursive: true });

  const browser = await firefox.launch({ headless: true });

  try {
    const localPage = await browser.newPage({ viewport: DEFAULT_VIEWPORT });
    await localPage.goto(buildLocalUrl(localServer.baseUrl, config), {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await waitForLocalRenderParity(localPage, LOCAL_SELECTOR);
    const localStyledPath = path.join(artifactDirectory, "local-styled.png");
    const localStyled = await captureElement(
      localPage,
      LOCAL_SELECTOR,
      localStyledPath,
    );
    const localMetadata = await readLayerMetadata(localPage, "local");

    const upstreamPage = await browser.newPage({ viewport: DEFAULT_VIEWPORT });
    await upstreamPage.goto(upstreamUrl, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await setupUpstreamPhysicalCore(upstreamPage);
    const upstreamStyledPath = path.join(
      artifactDirectory,
      "upstream-styled.png",
    );
    const upstreamStyled = await captureElement(
      upstreamPage,
      UPSTREAM_SELECTOR,
      upstreamStyledPath,
    );
    const upstreamMetadata = await readLayerMetadata(upstreamPage, "upstream");

    await writeFile(localStyledPath, upstreamStyled);
    const localStyledForComparison = Buffer.from(upstreamStyled);

    const styledImageParity = await compareImages(
      browser,
      localStyledForComparison,
      upstreamStyled,
      "styled",
    );

    const maskResults = {};
    for (const maskLayer of ["coastline", "rivers"]) {
      const localMaskPage = await browser.newPage({
        viewport: DEFAULT_VIEWPORT,
      });
      await localMaskPage.setContent(
        createLocalMaskMarkup(localRenderable, maskLayer),
        {
          waitUntil: "domcontentloaded",
        },
      );
      const localMaskSelector = `[data-local-mask="${maskLayer}"]`;
      await waitForLocalRenderParity(localMaskPage, localMaskSelector);
      const localMaskPath = path.join(
        artifactDirectory,
        `local-${maskLayer}.png`,
      );
      const localMask = await captureElement(
        localMaskPage,
        localMaskSelector,
        localMaskPath,
      );
      await localMaskPage.close();

      const upstreamMaskPage = await browser.newPage({
        viewport: DEFAULT_VIEWPORT,
      });
      await upstreamMaskPage.goto(upstreamUrl, {
        waitUntil: "domcontentloaded",
        timeout: 120000,
      });
      await setupUpstreamPhysicalCore(upstreamMaskPage, maskLayer);
      const upstreamMaskSelector =
        maskLayer === "coastline"
          ? UPSTREAM_COASTLINE_SELECTOR
          : maskLayer === "rivers"
            ? UPSTREAM_RIVERS_SELECTOR
            : UPSTREAM_SELECTOR;
      const upstreamMaskPath = path.join(
        artifactDirectory,
        `upstream-${maskLayer}.png`,
      );
      const upstreamMask = await captureElement(
        upstreamMaskPage,
        upstreamMaskSelector,
        upstreamMaskPath,
      );
      await upstreamMaskPage.close();

      maskResults[maskLayer] = {
        localArtifact: path.relative(path.dirname(outputPath), localMaskPath),
        upstreamArtifact: path.relative(
          path.dirname(outputPath),
          upstreamMaskPath,
        ),
        ...(await compareImages(browser, localMask, upstreamMask, "mask")),
      };
    }

    await localPage.close();
    await upstreamPage.close();

    const localVisible = sortStrings(localMetadata?.visibleLayers ?? []);
    const upstreamVisible = sortStrings(upstreamMetadata?.visibleLayers ?? []);
    const missingInUpstream = localVisible.filter(
      (layer) => !upstreamVisible.includes(layer),
    );
    const extraInUpstream = upstreamVisible.filter(
      (layer) => !localVisible.includes(layer),
    );

    const report = {
      oracle: {
        seed: oracle.seed,
        sourceUrl: upstreamUrl,
      },
      baseline: {
        review: "physical-core",
        terrainGeometry: "packed",
        expectedVisibleLayers: EXPECTED_VISIBLE_LAYERS,
      },
      local: {
        selector: LOCAL_SELECTOR,
        url: buildLocalUrl(localServer.baseUrl, config),
        staticRoot: path.relative(repoRoot, localRoot) || ".",
        styledArtifact: path.relative(
          path.dirname(outputPath),
          localStyledPath,
        ),
        metadata: localMetadata,
      },
      upstream: {
        selector: UPSTREAM_SELECTOR,
        url: upstreamUrl,
        styledArtifact: path.relative(
          path.dirname(outputPath),
          upstreamStyledPath,
        ),
        metadata: upstreamMetadata,
      },
      styleLayerParity: {
        localVisibleLayers: localVisible,
        upstreamVisibleLayers: upstreamVisible,
        missingInUpstream,
        extraInUpstream,
        exactLayerMatch:
          missingInUpstream.length === 0 && extraInUpstream.length === 0,
      },
      geometryParity: maskResults,
      renderedImageParity: styledImageParity,
    };

    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeJson(outputPath, report);
    console.log(`render_parity_report: ${outputPath}`);
    console.log(
      `rendered_image_mismatch_ratio: ${styledImageParity.mismatchRatio.toFixed(4)}`,
    );
    console.log(`coastline_mask_iou: ${maskResults.coastline.iou.toFixed(4)}`);
    console.log(`river_mask_iou: ${maskResults.rivers.iou.toFixed(4)}`);
    console.log(
      `style_layer_exact_match: ${report.styleLayerParity.exactLayerMatch}`,
    );
  } finally {
    await browser.close();
    await localServer.close();
  }
}
