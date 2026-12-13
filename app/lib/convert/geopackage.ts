import type { Folder, Root } from "@tmcw/togeojson";
import { WGS84_SEMI_MAJOR_AXIS } from "app/lib/constants";
import { ConvertError } from "app/lib/errors";
import { pluralize } from "app/lib/utils";
import type proj4 from "proj4";
import { EitherAsync } from "purify-ts/EitherAsync";
import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import type { Feature, Geometry, Position } from "types";
import type { FileType, ImportOptions } from ".";
import { wkbToGeometry } from "./local/wkb";
import type { ConvertResult } from "./utils";

type Proj4 = typeof proj4;
type Transform = (position: Position) => Position;

interface LayerInfo {
  table: string;
  name: string;
  dataType: string;
  geometryColumn: string | null;
  srsId: number | null;
  definition: string | null;
}

interface Layer {
  name: string;
  features: Feature[];
}

/**
 * QGIS and GDAL keep layer styles in this table, and register
 * it in gpkg_contents as an attributes table.
 */
const STYLES_TABLE = "layer_styles";

/**
 * GeoPackage geometry blobs start with a small header
 * before the WKB: "GP", version, flags, srs_id and an
 * optional envelope.
 * http://www.geopackage.org/spec/#gpb_format
 */
const ENVELOPE_BYTES = [0, 32, 48, 48, 64];

function readGeometryBlob(blob: Uint8Array): Geometry | null {
  if (blob[0] !== 0x47 || blob[1] !== 0x50) {
    throw new Error("Geometry is not a GeoPackage geometry blob");
  }
  const flags = blob[3];
  const isEmpty = (flags & 0b10000) !== 0;
  const isExtended = (flags & 0b100000) !== 0;
  if (isEmpty) return null;
  if (isExtended) throw new Error("Extended geometries are not supported");
  const envelope = ENVELOPE_BYTES[(flags >> 1) & 0b111] ?? 0;
  const geometry = wkbToGeometry(blob.subarray(8 + envelope));
  // An empty point is not valid GeoJSON.
  if (geometry.type === "Point" && geometry.coordinates.length === 0) {
    return null;
  }
  return geometry;
}

function mapPositions(geometry: Geometry, fn: Transform): Geometry {
  switch (geometry.type) {
    case "Point":
      return {
        ...geometry,
        coordinates:
          geometry.coordinates.length > 0 ? fn(geometry.coordinates) : [],
      };
    case "MultiPoint":
    case "LineString":
      return { ...geometry, coordinates: geometry.coordinates.map(fn) };
    case "MultiLineString":
    case "Polygon":
      return {
        ...geometry,
        coordinates: geometry.coordinates.map((ring) => ring.map(fn)),
      };
    case "MultiPolygon":
      return {
        ...geometry,
        coordinates: geometry.coordinates.map((polygon) =>
          polygon.map((ring) => ring.map(fn)),
        ),
      };
    case "GeometryCollection":
      return {
        ...geometry,
        geometries: geometry.geometries.map((g) => mapPositions(g, fn)),
      };
  }
}

/**
 * proj4 reports datum type 5 when it knows no shift to WGS84.
 * That is fine for datums on the WGS84 or GRS80 ellipsoid,
 * like ETRS89, but others, like DHDN, end up off by up to a
 * few hundred meters.
 */
const PJD_NODATUM = 5;

/**
 * Build a transform to WGS84 from the CRS definition stored
 * in the GeoPackage itself, so no lookup on epsg.io is needed.
 */
function getTransform(
  proj4: Proj4,
  layer: LayerInfo,
):
  | { type: "none" }
  | { type: "transform"; transform: Transform; shifted: boolean }
  | { type: "unreadable" } {
  // 4326 is WGS84 and 0 is "undefined geographic":
  // both are already longitude, latitude.
  if (layer.srsId === null || layer.srsId === 4326 || layer.srsId === 0) {
    return { type: "none" };
  }
  if (!layer.definition || layer.definition === "undefined") {
    return { type: "unreadable" };
  }
  try {
    const name = `GPKG:${layer.srsId}`;
    proj4.defs(name, layer.definition);
    const def = proj4.defs(name);
    // GeoPackage always stores x as easting or longitude,
    // whatever axis order the CRS declares.
    if (def) def.axis = "enu";
    const source = new proj4.Proj(name);
    const converter = proj4(source, proj4.WGS84);
    return {
      type: "transform",
      transform: ([x, y, ...rest]) => [...converter.forward([x, y]), ...rest],
      shifted:
        source.datum?.datum_type === PJD_NODATUM &&
        source.a !== WGS84_SEMI_MAJOR_AXIS,
    };
  } catch {
    return { type: "unreadable" };
  }
}

function listLayers(db: Database): LayerInfo[] {
  // GeoPackage 1.2 can store the CRS as WKT2 only, in an
  // extra column. proj4 reads both.
  const hasWkt2 =
    db.exec(
      "SELECT 1 FROM pragma_table_info('gpkg_spatial_ref_sys') WHERE name = 'definition_12_063'",
    ).length > 0;
  const definition = hasWkt2
    ? "CASE WHEN s.definition IS NULL OR s.definition = 'undefined' THEN s.definition_12_063 ELSE s.definition END"
    : "s.definition";
  const [result] = db.exec(`
    SELECT c.table_name, c.identifier, c.data_type,
      g.column_name, g.srs_id, ${definition}
    FROM gpkg_contents c
    LEFT JOIN gpkg_geometry_columns g
      ON g.table_name = c.table_name COLLATE NOCASE
    LEFT JOIN gpkg_spatial_ref_sys s ON s.srs_id = g.srs_id
  `);
  if (!result) return [];
  return result.values.map(
    ([table, identifier, dataType, geometryColumn, srsId, definition]) => ({
      table: String(table),
      name: identifier ? String(identifier) : String(table),
      dataType: String(dataType),
      geometryColumn:
        geometryColumn === null ? null : String(geometryColumn).toLowerCase(),
      srsId: srsId === null ? null : Number(srsId),
      definition: definition === null ? null : String(definition),
    }),
  );
}

/**
 * The primary key column, which becomes the feature id,
 * and the columns declared as BOOLEAN, which SQLite stores as 0 and 1.
 */
function readColumns(db: Database, table: string) {
  const [result] = db.exec(
    "SELECT lower(name), pk, upper(type) FROM pragma_table_info(?)",
    [table],
  );
  let idColumn: string | null = null;
  const booleanColumns = new Set<string>();
  for (const [name, pk, type] of result?.values ?? []) {
    if (pk === 1) idColumn = String(name);
    if (type === "BOOLEAN") booleanColumns.add(String(name));
  }
  return { idColumn, booleanColumns };
}

function quote(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function readLayer(
  db: Database,
  layer: LayerInfo,
  transform: Transform | null,
  notes: string[],
): Feature[] {
  const { idColumn, booleanColumns } = readColumns(db, layer.table);
  const features: Feature[] = [];
  let unreadableGeometries = 0;
  const skippedColumns = new Set<string>();

  const statement = db.prepare(`SELECT * FROM ${quote(layer.table)}`);
  try {
    const columns = statement.getColumnNames();
    const keys = columns.map((column) => column.toLowerCase());
    while (statement.step()) {
      const row = statement.get();
      let geometry: Geometry | null = null;
      const properties: Feature["properties"] = {};
      let id: number | string | undefined;

      for (let i = 0; i < columns.length; i++) {
        const key = keys[i];
        const value: SqlValue = row[i];
        if (key === layer.geometryColumn) {
          if (value instanceof Uint8Array) {
            try {
              geometry = readGeometryBlob(value);
              if (geometry && transform) {
                geometry = mapPositions(geometry, transform);
              }
            } catch {
              geometry = null;
              unreadableGeometries++;
            }
          }
        } else if (key === idColumn && value !== null) {
          id = typeof value === "number" ? value : String(value);
        } else if (value instanceof Uint8Array) {
          skippedColumns.add(columns[i]);
        } else if (booleanColumns.has(key) && typeof value === "number") {
          properties[columns[i]] = value !== 0;
        } else {
          properties[columns[i]] = value;
        }
      }

      features.push({
        type: "Feature",
        ...(id === undefined ? {} : { id }),
        properties,
        geometry,
      });
    }
  } finally {
    statement.free();
  }

  if (unreadableGeometries > 0) {
    notes.push(
      `Layer "${layer.name}": ${pluralize("geometry", unreadableGeometries)} could not be read (curved, extended or broken), imported without geometry.`,
    );
  }
  if (skippedColumns.size > 0) {
    notes.push(
      `Layer "${layer.name}": binary columns were skipped (${[...skippedColumns].join(", ")}).`,
    );
  }
  return features;
}

/**
 * Read all feature and attribute tables of a GeoPackage.
 * Feature tables are reprojected to WGS84, attribute tables
 * become features without geometry. Anything that is skipped
 * is reported in notes.
 */
export function readGeoPackage(
  SQL: SqlJsStatic,
  proj4: Proj4,
  file: Uint8Array,
): { layers: Layer[]; notes: string[] } {
  const db = new SQL.Database(file);
  const notes: string[] = [];
  const layers: Layer[] = [];

  try {
    for (const layer of listLayers(db)) {
      if (layer.table.toLowerCase() === STYLES_TABLE) {
        notes.push("Layer styles (layer_styles) are not imported.");
        continue;
      }
      if (layer.dataType !== "features" && layer.dataType !== "attributes") {
        notes.push(
          `Skipped layer "${layer.name}": ${layer.dataType} layers are not supported.`,
        );
        continue;
      }

      const result = layer.geometryColumn
        ? getTransform(proj4, layer)
        : ({ type: "none" } as const);
      if (result.type === "unreadable") {
        notes.push(
          `Skipped layer "${layer.name}": its coordinate system (srs_id ${layer.srsId}) could not be read.`,
        );
        continue;
      }
      if (result.type === "transform" && result.shifted) {
        notes.push(
          `Layer "${layer.name}": no datum shift to WGS84 is known for srs_id ${layer.srsId}, so positions may be off by up to a few hundred meters.`,
        );
      }

      try {
        const features = readLayer(
          db,
          layer,
          result.type === "transform" ? result.transform : null,
          notes,
        );
        layers.push({ name: layer.name, features });
      } catch (e) {
        notes.push(
          `Skipped layer "${layer.name}": ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  } finally {
    db.close();
  }

  return { layers, notes };
}

/**
 * One layer becomes a plain feature collection. Several layers
 * become one folder each.
 */
export function layersToResult(
  layers: Layer[],
  notes: string[],
): ConvertResult {
  if (layers.length === 1) {
    return {
      type: "geojson",
      geojson: { type: "FeatureCollection", features: layers[0].features },
      notes,
    };
  }
  const root: Root = {
    type: "root",
    children: layers.map(
      (layer): Folder => ({
        type: "folder",
        meta: { name: layer.name },
        children: layer.features as Folder["children"],
      }),
    ),
  };
  return { type: "root", root, notes };
}

class CGeoPackage implements FileType {
  id = "geopackage" as const;
  label = "GeoPackage";
  extensions = [".gpkg"];
  docs = "formats/geopackage/";
  filenames = [] as string[];
  mimes = ["application/geopackage+sqlite3"];
  forwardBinary(file: Uint8Array, _options: ImportOptions) {
    return EitherAsync<ConvertError, ConvertResult>(
      async function forwardGeoPackage({ throwE }) {
        const [
          { default: initSqlJs },
          { default: wasmUrl },
          { default: proj4 },
        ] = await Promise.all([
          import("sql.js"),
          import("sql.js/dist/sql-wasm.wasm?url"),
          import("proj4"),
        ]);
        const SQL = await initSqlJs({ locateFile: () => wasmUrl });

        let read: ReturnType<typeof readGeoPackage>;
        try {
          read = readGeoPackage(SQL, proj4, file);
        } catch (e) {
          return throwE(
            new ConvertError(
              `Could not read GeoPackage: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
        }

        if (read.layers.length === 0) {
          return throwE(
            new ConvertError(
              ["This GeoPackage has no layers to import.", ...read.notes].join(
                " ",
              ),
            ),
          );
        }
        return layersToResult(read.layers, read.notes);
      },
    );
  }
}

const GeoPackage = new CGeoPackage();

export { GeoPackage };
