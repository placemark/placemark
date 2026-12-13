import type { Geometry, Position } from "types";

/**
 * Thrown for WKB geometry types that GeoJSON cannot represent,
 * like CircularString or CompoundCurve.
 */
export class UnsupportedWKBError extends Error {
  constructor(public readonly wkbType: number) {
    super(`Unsupported WKB geometry type ${wkbType}`);
  }
}

class Reader {
  private view: DataView;
  private offset = 0;
  private littleEndian = true;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  readByteOrder() {
    this.littleEndian = this.view.getUint8(this.offset) === 1;
    this.offset += 1;
  }

  readUint32() {
    const value = this.view.getUint32(this.offset, this.littleEndian);
    this.offset += 4;
    return value;
  }

  readDouble() {
    const value = this.view.getFloat64(this.offset, this.littleEndian);
    this.offset += 8;
    return value;
  }
}

interface Dimensions {
  hasZ: boolean;
  hasM: boolean;
}

/**
 * Split a WKB type code into its base type and dimensions.
 * Handles ISO codes (1001 = Point Z, 2001 = Point M, 3001 = Point ZM)
 * and the EWKB flags (0x80000000 = Z, 0x40000000 = M,
 * 0x20000000 = an SRID follows).
 */
function parseType(
  raw: number,
): { type: number; hasSrid: boolean } & Dimensions {
  const hasSrid = (raw & 0x20000000) !== 0;
  let hasZ = (raw & 0x80000000) !== 0;
  let hasM = (raw & 0x40000000) !== 0;
  let code = raw & 0x0fffffff;
  const iso = Math.floor(code / 1000);
  code = code % 1000;
  if (iso === 1 || iso === 3) hasZ = true;
  if (iso === 2 || iso === 3) hasM = true;
  return { type: code, hasZ, hasM, hasSrid };
}

/**
 * Read one position. Z is kept, M is dropped because
 * GeoJSON has no place for it.
 */
function readPosition(reader: Reader, { hasZ, hasM }: Dimensions): Position {
  const x = reader.readDouble();
  const y = reader.readDouble();
  const z = hasZ ? reader.readDouble() : undefined;
  if (hasM) reader.readDouble();
  return z === undefined ? [x, y] : [x, y, z];
}

function readPositions(reader: Reader, dims: Dimensions): Position[] {
  const count = reader.readUint32();
  const positions: Position[] = [];
  for (let i = 0; i < count; i++) {
    positions.push(readPosition(reader, dims));
  }
  return positions;
}

function readRings(reader: Reader, dims: Dimensions): Position[][] {
  const count = reader.readUint32();
  const rings: Position[][] = [];
  for (let i = 0; i < count; i++) {
    rings.push(readPositions(reader, dims));
  }
  return rings;
}

function readGeometry(reader: Reader): Geometry {
  reader.readByteOrder();
  const { type, hasSrid, ...dims } = parseType(reader.readUint32());
  if (hasSrid) reader.readUint32();

  switch (type) {
    case 1: {
      const position = readPosition(reader, dims);
      // An empty point is encoded as NaN coordinates.
      return {
        type: "Point",
        coordinates: Number.isNaN(position[0]) ? [] : position,
      };
    }
    case 2:
      return { type: "LineString", coordinates: readPositions(reader, dims) };
    case 3:
      return { type: "Polygon", coordinates: readRings(reader, dims) };
    case 4:
    case 5:
    case 6:
    case 7: {
      const count = reader.readUint32();
      const parts: Geometry[] = [];
      for (let i = 0; i < count; i++) {
        parts.push(readGeometry(reader));
      }
      switch (type) {
        case 4:
          return {
            type: "MultiPoint",
            coordinates: parts
              .map((part) => (part.type === "Point" ? part.coordinates : []))
              .filter((coordinates) => coordinates.length > 0),
          };
        case 5:
          return {
            type: "MultiLineString",
            coordinates: parts.map((part) =>
              part.type === "LineString" ? part.coordinates : [],
            ),
          };
        case 6:
          return {
            type: "MultiPolygon",
            coordinates: parts.map((part) =>
              part.type === "Polygon" ? part.coordinates : [],
            ),
          };
        default:
          return { type: "GeometryCollection", geometries: parts };
      }
    }
    default:
      throw new UnsupportedWKBError(type);
  }
}

/**
 * Parse Well-Known Binary into a GeoJSON geometry.
 * Supports the seven simple feature types in 2D, Z, M and ZM.
 */
export function wkbToGeometry(bytes: Uint8Array): Geometry {
  return readGeometry(new Reader(bytes));
}
