import type { LayerVisibilityState, StylePreset } from "../adapter";
import type { TerrainGeometryMode } from "../renderer";

export type ReviewMode = null | "terrain" | "render-parity";
export type ReviewMaskLayer = null | "coastline" | "rivers";

export const PHYSICAL_CORE_VISIBILITY: LayerVisibilityState = {
  physical: true,
  biomes: false,
  rivers: true,
  cultures: false,
  settlements: false,
  states: false,
  routes: false,
  provinces: false,
  religions: false,
  military: false,
  markers: false,
  zones: false,
  labels: false,
};

export const PHYSICAL_CORE_STYLE: StylePreset = {
  oceanColor: "rgb(105, 137, 185)",
  oceanLayerColor: "#ecf2f9",
  oceanLayerAlpha: 0.13,
  lakeColor: "rgb(166, 193, 253)",
  lakeStrokeColor: "rgb(95, 121, 157)",
  coastlineColor: "rgb(31, 56, 70)",
  coastlineWidth: 0.7,
  landColorLow: "rgb(105, 189, 169)",
  landColorMid: "rgb(143, 210, 164)",
  landColorHigh: "rgb(251, 248, 176)",
  landColorUpperMid: "rgb(240, 112, 74)",
  landColorPeak: "rgb(158, 1, 66)",
  riverColor: "rgb(93, 151, 187)",
  stateLineColor: "#c57b67",
  provinceLineColor: "#d8c89e",
  burgColor: "#24344f",
  militaryColor: "#8f2d56",
  markerColor: "#0f766e",
  zoneColor: "#f4a261",
};

export const readTerrainGeometryMode = (
  search: string,
): TerrainGeometryMode => {
  const params = new URLSearchParams(search);
  return params.get("terrainGeometry") === "packed" ? "packed" : "grid";
};

export const readReviewMode = (search: string): ReviewMode => {
  const params = new URLSearchParams(search);
  const value = params.get("review");
  return value === "terrain" || value === "render-parity" ? value : null;
};

export const readReviewMaskLayer = (search: string): ReviewMaskLayer => {
  const params = new URLSearchParams(search);
  const value = params.get("maskLayer");
  return value === "coastline" || value === "rivers" ? value : null;
};

export const isLockedReviewMode = (mode: ReviewMode): boolean => mode !== null;

export const isRenderParityReviewMode = (mode: ReviewMode): boolean =>
  mode === "render-parity";
