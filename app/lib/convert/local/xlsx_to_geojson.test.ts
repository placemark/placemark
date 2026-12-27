import { describe, expect, it } from "vitest";
import { utils, write } from "xlsx";
import { DEFAULT_IMPORT_OPTIONS } from "..";
import { xlsxToGeoJSON } from "./xlsx_to_geojson";

function workbook(rows: Record<string, unknown>[]) {
  const doc = utils.book_new();
  utils.book_append_sheet(doc, utils.json_to_sheet(rows), "Sheet1");
  return new Uint8Array(write(doc, { type: "array", bookType: "xlsx" }));
}

describe("xlsxToGeoJSON", () => {
  it("handles longitude and latitude values", async () => {
    await expect(
      xlsxToGeoJSON(workbook([{ name: "A", lat: 1, lon: 2 }]), {
        ...DEFAULT_IMPORT_OPTIONS.csvOptions,
        kind: "lonlat",
        latitudeHeader: "lat",
        longitudeHeader: "lon",
        sheet: "Sheet1",
      }),
    ).resolves.toEqual({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "A" },
          geometry: { type: "Point", coordinates: [2, 1] },
        },
      ],
    });
  });

  it("handles h3 values", async () => {
    const { features } = await xlsxToGeoJSON(
      workbook([
        { name: "A", h3: "8928308280fffff" },
        { name: "Not a cell", h3: "x" },
      ]),
      {
        ...DEFAULT_IMPORT_OPTIONS.csvOptions,
        kind: "h3",
        h3Header: "h3",
        sheet: "Sheet1",
      },
    );

    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({
      name: "A",
      h3: "8928308280fffff",
    });
    expect(features[0].geometry).toMatchObject({ type: "Polygon" });
  });
});
