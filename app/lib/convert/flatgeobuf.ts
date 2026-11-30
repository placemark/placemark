import type { ConvertError } from "app/lib/errors";
import { EitherAsync } from "purify-ts/EitherAsync";
import type {
  FeatureCollection,
  Geometry,
  IFeature,
  IFeatureCollection,
} from "types";
import type { ExportOptions, ExportResult, FileType, ImportOptions } from ".";
import { type ConvertResult, okResult } from "./utils";

/**
 * The FlatGeobuf format doesn’t support null geometries.
 * This removes them.
 *
 * This also serializes any complex properties, and gives every feature
 * every property key: flatgeobuf takes its columns from the first
 * feature alone and drops the keys it lacks.
 */
export function adjustForFgb(
  geojson: FeatureCollection,
): IFeatureCollection<Geometry> {
  const features: IFeature<Geometry>[] = [];

  for (const feature of geojson.features) {
    if (!feature.geometry) {
      // FlatGeobuf cannot encode features without
      // a geometry member.
      continue;
    }

    features.push({
      ...(feature as IFeature<Geometry>),
      properties: feature.properties
        ? Object.fromEntries(
            Object.entries(feature.properties).map(([key, value]) => {
              if (typeof value === "object" && value !== null) {
                return [key, JSON.stringify(value)];
              }
              return [key, value];
            }),
          )
        : null,
    });
  }

  const keys = new Set(
    features.flatMap((f) => Object.keys(f.properties ?? {})),
  );
  if (keys.size > 0) {
    for (const feature of features) {
      const properties = feature.properties ?? {};
      feature.properties = Object.fromEntries(
        [...keys].map((key) => [key, properties[key] ?? null]),
      );
    }
  }

  return {
    type: "FeatureCollection",
    features,
  };
}

class CFlatGeobuf implements FileType {
  id = "flatgeobuf" as const;
  label = "FlatGeobuf";
  extensions = [".fgb"];
  filenames = [] as string[];
  mimes = [] as string[];
  forwardBinary(file: Uint8Array, _options: ImportOptions) {
    return EitherAsync<ConvertError, ConvertResult>(
      async function forwardFlatGeobuf() {
        const flatgeobuf = await import("flatgeobuf/geojson");
        // TODO: use Array.fromAsync in a year or two, when it's widely
        // available.
        const features = [];
        const iterator = flatgeobuf.deserialize(file);
        for await (const feature of iterator) {
          features.push(feature);
        }
        return okResult({
          type: "FeatureCollection",
          features,
        });
      },
    );
  }
  back({ geojson }: { geojson: FeatureCollection }, _options: ExportOptions) {
    return EitherAsync<ConvertError, ExportResult>(
      async function backFlatGeobuf() {
        const flatgeobuf = await import("flatgeobuf/geojson");
        const res = flatgeobuf.serialize(adjustForFgb(geojson));
        return {
          blob: new Blob([res as Uint8Array<ArrayBuffer>]),
          name: "features.fgb",
        };
      },
    );
  }
}

const FlatGeobuf = new CFlatGeobuf();

export { FlatGeobuf };
