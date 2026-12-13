import { describe, expect, it } from "vitest";
import { UnsupportedWKBError, wkbToGeometry } from "./wkb";

/**
 * Build WKB by hand: a list of byte-order markers, uint32s and doubles.
 */
type Part =
  | readonly ["order", "le" | "be"]
  | readonly ["u32", number]
  | readonly ["f64", number];

function wkb(parts: readonly Part[]) {
  const size = parts.reduce(
    (sum, [kind]) => sum + (kind === "order" ? 1 : kind === "u32" ? 4 : 8),
    0,
  );
  const view = new DataView(new ArrayBuffer(size));
  let offset = 0;
  let le = true;
  for (const [kind, value] of parts) {
    if (kind === "order") {
      le = value === "le";
      view.setUint8(offset, le ? 1 : 0);
      offset += 1;
    } else if (kind === "u32") {
      view.setUint32(offset, value, le);
      offset += 4;
    } else {
      view.setFloat64(offset, value, le);
      offset += 8;
    }
  }
  return new Uint8Array(view.buffer);
}

describe("wkbToGeometry", () => {
  it("reads a little-endian point", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 1],
          ["f64", 13.4],
          ["f64", 52.5],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [13.4, 52.5] });
  });

  it("reads a big-endian point", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "be"],
          ["u32", 1],
          ["f64", 1],
          ["f64", 2],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2] });
  });

  it("reads an empty point", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 1],
          ["f64", Number.NaN],
          ["f64", Number.NaN],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [] });
  });

  it("keeps Z and drops M", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 3001],
          ["f64", 1],
          ["f64", 2],
          ["f64", 3],
          ["f64", 4],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2, 3] });
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 2001],
          ["f64", 1],
          ["f64", 2],
          ["f64", 4],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2] });
  });

  it("reads the EWKB Z flag", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 0x80000001],
          ["f64", 1],
          ["f64", 2],
          ["f64", 3],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2, 3] });
  });

  it("skips the SRID of EWKB", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 0x20000001],
          ["u32", 4326],
          ["f64", 1],
          ["f64", 2],
        ]),
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2] });
  });

  it("reads a polygon", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 3],
          ["u32", 1],
          ["u32", 4],
          ["f64", 0],
          ["f64", 0],
          ["f64", 1],
          ["f64", 0],
          ["f64", 1],
          ["f64", 1],
          ["f64", 0],
          ["f64", 0],
        ]),
      ),
    ).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
    });
  });

  it("reads a multilinestring", () => {
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 5],
          ["u32", 2],
          ["order", "le"],
          ["u32", 2],
          ["u32", 2],
          ["f64", 0],
          ["f64", 0],
          ["f64", 1],
          ["f64", 1],
          ["order", "be"],
          ["u32", 2],
          ["u32", 2],
          ["f64", 2],
          ["f64", 2],
          ["f64", 3],
          ["f64", 3],
        ]),
      ),
    ).toEqual({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [2, 2],
          [3, 3],
        ],
      ],
    });
  });

  it("reads a multipoint and a geometry collection", () => {
    const point = (x: number, y: number): Part[] => [
      ["order", "le"],
      ["u32", 1],
      ["f64", x],
      ["f64", y],
    ];
    expect(
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 4],
          ["u32", 2],
          ...point(1, 2),
          ...point(3, 4),
        ]),
      ),
    ).toEqual({
      type: "MultiPoint",
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    });
    expect(
      wkbToGeometry(
        wkb([["order", "le"], ["u32", 7], ["u32", 1], ...point(1, 2)]),
      ),
    ).toEqual({
      type: "GeometryCollection",
      geometries: [{ type: "Point", coordinates: [1, 2] }],
    });
  });

  it("rejects curve types", () => {
    expect(() =>
      wkbToGeometry(
        wkb([
          ["order", "le"],
          ["u32", 8],
          ["u32", 0],
        ]),
      ),
    ).toThrow(UnsupportedWKBError);
  });
});
