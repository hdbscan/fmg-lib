declare module "delaunator" {
  export default class Delaunator<T = readonly [number, number]> {
    constructor(coords: Float64Array);
    triangles: Uint32Array;
    halfedges: Int32Array;
    static from<TPoint>(
      points: readonly TPoint[],
      getX?: (point: TPoint) => number,
      getY?: (point: TPoint) => number,
    ): Delaunator<TPoint>;
  }
}
