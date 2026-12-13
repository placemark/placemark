import Fs from "node:fs";
import Path from "node:path";
import proj4 from "proj4";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { layersToResult, readGeoPackage } from "./geopackage";

/**
 * test/fixture_layers.gpkg was made with ogr2ogr. The expected
 * coordinates were checked with ogr2ogr -t_srs EPSG:4326.
 * - layer "wege" (identifier "Wege"): two lines in EPSG:25833
 * - layer "punkte": one point and one row without geometry in EPSG:4326
 * - a layer_styles table, registered in gpkg_contents as QGIS does
 */
const fixture = new Uint8Array(
  Fs.readFileSync(Path.join(__dirname, "../../../test/fixture_layers.gpkg")),
);

const DHDN_GK4 =
  'PROJCS["DHDN / 3-degree Gauss-Kruger zone 4",GEOGCS["DHDN",DATUM["Deutsches_Hauptdreiecksnetz",SPHEROID["Bessel 1841",6377397.155,299.1528128]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",12],PARAMETER["scale_factor",1],PARAMETER["false_easting",4500000],PARAMETER["false_northing",0],UNIT["metre",1],AXIS["Northing",NORTH],AXIS["Easting",EAST],AUTHORITY["EPSG","31468"]]';

let SQL: SqlJsStatic;

beforeAll(async () => {
  SQL = await initSqlJs();
});

/**
 * Return a copy of the fixture with some SQL applied.
 */
function changedFixture(sql: string) {
  const db = new SQL.Database(fixture);
  db.run(sql);
  const bytes = db.export();
  db.close();
  return bytes;
}

describe("GeoPackage", () => {
  it("reads all layers, reprojects to WGS84 and keeps fid as id", () => {
    const { layers, notes } = readGeoPackage(SQL, proj4, fixture);

    expect(layers.map((layer) => layer.name)).toEqual(["Wege", "punkte"]);

    const [wege, punkte] = layers;
    expect(wege.features).toHaveLength(2);
    expect(wege.features[0]).toMatchObject({
      id: 1,
      properties: { name: "Weg A", laenge_m: 120 },
      geometry: { type: "LineString" },
    });
    const [lon, lat] =
      wege.features[0].geometry?.type === "LineString"
        ? wege.features[0].geometry.coordinates[0]
        : [];
    expect(lon).toBeCloseTo(13.37881, 4);
    expect(lat).toBeCloseTo(52.519, 4);
    expect(wege.features[0].properties).not.toHaveProperty("fid");

    expect(punkte.features).toEqual([
      {
        type: "Feature",
        id: 1,
        properties: { name: "Punkt", aktiv: 1 },
        geometry: { type: "Point", coordinates: [13.4, 52.5] },
      },
      {
        type: "Feature",
        id: 2,
        properties: { name: "Ohne Geometrie", aktiv: 0 },
        geometry: null,
      },
    ]);

    expect(notes).toEqual(["Layer styles (layer_styles) are not imported."]);
  });

  it("imports a broken geometry as a feature without geometry", () => {
    const { layers, notes } = readGeoPackage(
      SQL,
      proj4,
      changedFixture("UPDATE wege SET geom = x'4750' WHERE fid = 2"),
    );
    expect(layers[0].features).toHaveLength(2);
    expect(layers[0].features[1].geometry).toBeNull();
    expect(notes).toContain(
      'Layer "Wege": 1 geometry could not be read (curved, extended or broken), imported without geometry.',
    );
  });

  it("reads BOOLEAN columns as booleans", () => {
    const { layers } = readGeoPackage(
      SQL,
      proj4,
      changedFixture(
        "ALTER TABLE punkte ADD COLUMN flag BOOLEAN; UPDATE punkte SET flag = fid = 1",
      ),
    );
    expect(layers[1].features.map((f) => f.properties?.flag)).toEqual([
      true,
      false,
    ]);
  });

  it("warns when no datum shift is known", () => {
    const { notes } = readGeoPackage(
      SQL,
      proj4,
      changedFixture(
        `UPDATE gpkg_spatial_ref_sys SET definition = '${DHDN_GK4}' WHERE srs_id = 25833`,
      ),
    );
    expect(notes).toContain(
      'Layer "Wege": no datum shift to WGS84 is known for srs_id 25833, so positions may be off by up to a few hundred meters.',
    );
  });

  it("skips a layer whose coordinate system cannot be read", () => {
    const { layers, notes } = readGeoPackage(
      SQL,
      proj4,
      changedFixture(
        "UPDATE gpkg_spatial_ref_sys SET definition = 'undefined' WHERE srs_id = 25833",
      ),
    );
    expect(layers.map((layer) => layer.name)).toEqual(["punkte"]);
    expect(notes).toContain(
      'Skipped layer "Wege": its coordinate system (srs_id 25833) could not be read.',
    );
  });

  it("puts several layers in one folder each", () => {
    const result = layersToResult(
      [
        { name: "a", features: [] },
        { name: "b", features: [] },
      ],
      [],
    );
    expect(result).toEqual({
      type: "root",
      notes: [],
      root: {
        type: "root",
        children: [
          { type: "folder", meta: { name: "a" }, children: [] },
          { type: "folder", meta: { name: "b" }, children: [] },
        ],
      },
    });
  });

  it("returns a single layer as a feature collection", () => {
    expect(layersToResult([{ name: "a", features: [] }], [])).toEqual({
      type: "geojson",
      geojson: { type: "FeatureCollection", features: [] },
      notes: [],
    });
  });
});
