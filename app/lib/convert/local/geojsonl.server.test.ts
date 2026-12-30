import { twoPoints } from "test/helpers";
import { describe, expect, it } from "vitest";
import { GeoJSONLToGeoJSON, GeoJSONToGeoJSONL } from "./geojsonl";

describe("GeoJSONLToGeoJSON", () => {
  it("reads record separators, CRLF and literal pipes without losing features", () => {
    const [a, b] = twoPoints.features;
    const first = { ...a, properties: { label: "A|B" } };
    const input = `\u001e${JSON.stringify(first)}\r\n\u001e${JSON.stringify(b)}\n`;
    expect(GeoJSONLToGeoJSON(input)).toEqualRight({
      ...twoPoints,
      features: [first, b],
    });
  });

  it("keeps pipes inside properties of ordinary newline-delimited JSON", () => {
    const feature = { ...twoPoints.features[0], properties: { label: "A|B" } };
    expect(GeoJSONLToGeoJSON(JSON.stringify(feature))).toEqualRight({
      ...twoPoints,
      features: [feature],
    });
  });

  it("is symmetric", () => {
    expect(GeoJSONLToGeoJSON(GeoJSONToGeoJSONL(twoPoints))).toEqualRight(
      twoPoints,
    );
  });

  it("can handle mixed types", () => {
    expect(
      GeoJSONLToGeoJSON(
        [
          JSON.stringify(twoPoints),
          JSON.stringify(twoPoints.features[0]),
          JSON.stringify(twoPoints.features[0].geometry),
        ].join("\n"),
      ),
    ).toMatchInlineSnapshot(`
      {
        "features": [
          {
            "geometry": {
              "coordinates": [
                0,
                1,
              ],
              "type": "Point",
            },
            "properties": {
              "a": 1,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                2,
                3,
              ],
              "type": "Point",
            },
            "properties": {
              "b": 1,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                0,
                1,
              ],
              "type": "Point",
            },
            "properties": {
              "a": 1,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                0,
                1,
              ],
              "type": "Point",
            },
            "properties": {},
            "type": "Feature",
          },
        ],
        "type": "FeatureCollection",
      }
    `);
  });
});
