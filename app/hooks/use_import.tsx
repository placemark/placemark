import type { Folder, Root } from "@tmcw/togeojson";
import type { ImportOptions } from "app/lib/convert";
import {
  importToExportOptions,
  type RawProgressCb,
  stringToGeoJSON,
} from "app/lib/convert";
import type { ShapefileGroup } from "app/lib/convert/shapefile";
import { Shapefile } from "app/lib/convert/shapefile";
import type { ConvertResult } from "app/lib/convert/utils";
import { newFeatureId } from "app/lib/id";
import { usePersistence } from "app/lib/persistence/context";
import {
  fMoment,
  type Moment,
  type MomentInput,
} from "app/lib/persistence/moment";
import { pluralize, truncate } from "app/lib/utils";
import { lib } from "app/lib/worker";
import type { FileWithHandle } from "browser-fs-access";
import * as Comlink from "comlink";
import { transfer } from "comlink";
import { generateNKeysBetween } from "fractional-indexing";
import { useSetAtom } from "jotai";
import { useAtomCallback } from "jotai/utils";
import { useCallback } from "react";
import { cloudMapAtom, type Data, dataAtom, fileInfoAtom } from "state/jotai";
import type {
  Feature,
  FeatureCollection,
  IFolder,
  IWrappedFeature,
} from "types";

/**
 * Creates the _input_ to a transact() operation,
 * given some imported result.
 */
function resultToTransact({
  result,
  file,
  track,
  existingFolderId,
}: {
  result: ConvertResult;
  file: Pick<File, "name">;
  track: [
    string,
    {
      format: string;
    },
  ];
  existingFolderId?: string | undefined;
}): Partial<MomentInput> {
  const folderId = newFeatureId();

  /**
   * If someone's provided a folder to put this in,
   * don't generate a new one. Basically, this is for pasting
   * features into a folder.
   */
  const putFolders: MomentInput["putFolders"] = existingFolderId
    ? []
    : [
        {
          name: file?.name || "Imported file",
          visibility: true,
          id: folderId,
          expanded: true,
          locked: false,
          folderId: null,
        },
      ];

  switch (result.type) {
    case "geojson": {
      const { features } = result.geojson;
      const ats = generateNKeysBetween(null, null, features.length);
      return {
        note: `Imported ${file?.name ? file.name : "a file"}`,
        track: track,
        putFolders,
        putFeatures: result.geojson.features.map((feature, i) => {
          return {
            at: ats[i],
            folderId: existingFolderId || folderId,
            id: newFeatureId(),
            feature,
          };
        }),
      };
    }
    case "root": {
      // Formats with folders (KML, TopoJSON, GeoPackage) keep their
      // structure, nested in the folder of the file like any
      // other import, so it stays clear which file they came from.
      const flat = flattenRoot(
        result.root,
        [],
        [],
        existingFolderId || folderId,
      );
      return {
        ...flat,
        note: `Imported ${file?.name ? file.name : "a file"}`,
        track,
        putFolders: [...putFolders, ...flat.putFolders],
      };
    }
  }
}

export function flattenRoot(
  root: Root | Folder,
  features: IWrappedFeature[],
  folders: IFolder[],
  parentFolder: string | null,
): Pick<Moment, "note" | "putFolders" | "putFeatures"> {
  // TODO: find a start key here and use that as the start, not null.
  const ats = generateNKeysBetween(null, null, root.children.length);
  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i];
    switch (child.type) {
      case "Feature": {
        features.push({
          at: ats[i],
          folderId: parentFolder,
          id: newFeatureId(),
          feature: child,
        });
        break;
      }
      case "folder": {
        const id = newFeatureId();
        folders.push({
          at: ats[i],
          folderId: parentFolder,
          id,
          expanded: child.meta.visibility !== "0",
          locked: false,
          visibility: true,
          name: (child.meta.name as string) || "Folder",
        });
        flattenRoot(child, features, folders, id);
        break;
      }
    }
  }

  return {
    note: "Imported a file",
    putFolders: folders,
    putFeatures: features,
  };
}

export function useImportString() {
  const rep = usePersistence();
  const transact = rep.useTransact();

  return useCallback(
    /**
     * Convert a given file or string and add it to the
     * current map content.
     */
    async (
      text: string,
      options: ImportOptions,
      progress: RawProgressCb,
      name: string = "Imported text",
      existingFolderId?: string,
    ) => {
      return (await stringToGeoJSON(text, options, Comlink.proxy(progress)))
        .map(async (result) => {
          await transact(
            resultToTransact({
              result,
              file: { name },
              track: [
                "import-string",
                {
                  format: "geojson",
                },
              ],
              existingFolderId,
            }),
          );
          return result;
        })
        .mapLeft((e) => {
          // eslint-disable-next-line no-console
          console.error(e);
          return e;
        });
    },
    [transact],
  );
}

export function getTargetMap(
  { featureMap }: Pick<Data, "featureMap">,
  joinTargetHeader: string,
) {
  const targetMap = new Map<string, IWrappedFeature[]>();
  let sourceMissingFieldCount = 0;

  for (const wrappedFeature of featureMap.values()) {
    const value = wrappedFeature.feature.properties?.[joinTargetHeader];
    if (value !== undefined) {
      const valueStr = String(value);
      const oldTarget = targetMap.get(valueStr);
      if (oldTarget) {
        targetMap.set(valueStr, [wrappedFeature].concat(oldTarget));
      } else {
        targetMap.set(valueStr, [wrappedFeature]);
      }
    } else {
      sourceMissingFieldCount++;
    }
  }

  return { targetMap, sourceMissingFieldCount };
}

function momentForJoin(
  features: Feature[],
  targetMap: ReturnType<typeof getTargetMap>["targetMap"],
  joinSourceHeader: string,
  result: ConvertResult,
) {
  const moment: MomentInput = {
    ...fMoment("Joined data"),
    track: "import-data-join",
  };

  for (const feature of features) {
    const value = feature.properties?.[joinSourceHeader];
    if (value === undefined) continue;
    const target = targetMap.get(String(value));

    if (!target) {
      result.notes.push(
        `No feature on the map found for ${truncate(
          joinSourceHeader,
        )} = "${truncate(String(value))}"`,
      );
      continue;
    }

    for (const wrappedFeature of target) {
      /**
       * Merge the new properties into the existing map
       * feature and update it.
       */
      moment.putFeatures.push({
        ...wrappedFeature,
        feature: {
          ...wrappedFeature.feature,
          properties: {
            ...(wrappedFeature.feature.properties || {}),
            ...(feature.properties || {}),
          },
        },
      });
    }
  }
  return moment;
}

function useJoinFeatures() {
  return useAtomCallback(
    useCallback(
      (
        get,
        _set,
        {
          options,
          geojson,
          result,
        }: {
          options: ImportOptions;
          geojson: FeatureCollection;
          result: ConvertResult;
        },
      ) => {
        const { features } = geojson;
        const { joinTargetHeader, joinSourceHeader } = options.csvOptions;
        const data = get(dataAtom);

        const { targetMap, sourceMissingFieldCount } = getTargetMap(
          data,
          joinTargetHeader,
        );

        if (sourceMissingFieldCount > 0) {
          result.notes.push(
            `${pluralize(
              "feature",
              sourceMissingFieldCount,
            )} in existing map data missing the join column.`,
          );
        }

        return momentForJoin(features, targetMap, joinSourceHeader, result);
      },
      [],
    ),
  );
}

export function useImportFile() {
  const rep = usePersistence();
  const setFileInfo = useSetAtom(fileInfoAtom);
  const setCloudMap = useSetAtom(cloudMapAtom);
  const transact = rep.useTransact();
  const joinFeatures = useJoinFeatures();

  return useCallback(
    /**
     * Convert a given file or string and add it to the
     * current map content.
     */
    async (
      file: FileWithHandle,
      options: ImportOptions,
      progress: RawProgressCb,
    ) => {
      const bytes = new Uint8Array(await file.arrayBuffer());

      const either = (
        await lib.fileToGeoJSON(
          transfer(bytes, [bytes.buffer]),
          options,
          Comlink.proxy(progress),
        )
      ).bimap(
        (err) => {
          return err;
        },
        async (result) => {
          if (
            options.csvOptions.kind === "join" &&
            (options.type === "csv" || options.type === "xls") &&
            result.type === "geojson"
          ) {
            const { geojson } = result;
            const moment = joinFeatures({
              options,
              geojson,
              result,
            });
            await transact(moment);
            return result;
          } else {
            const exportOptions = importToExportOptions(options);
            if (file.handle && exportOptions) {
              setFileInfo({ handle: file.handle, options: exportOptions });
              setCloudMap(null);
            }
            const moment = resultToTransact({
              result,
              file,
              track: [
                "import",
                {
                  format: options.type,
                },
              ],
            });
            await transact(moment);
            return result;
          }
        },
      );

      return either;
    },
    [setFileInfo, setCloudMap, transact, joinFeatures],
  );
}

export function useImportShapefile() {
  const rep = usePersistence();
  const transact = rep.useTransact();

  return useCallback(
    /**
     * Convert a given file or string and add it to the
     * current map content.
     */
    async (file: ShapefileGroup, options: ImportOptions) => {
      const either = (await Shapefile.forwardLoose(file, options)).map(
        async (result) => {
          await transact(
            resultToTransact({
              result,
              file: file.files.shp,
              track: [
                "import",
                {
                  format: "shapefile",
                },
              ],
            }),
          );
          return result;
        },
      );

      return either;
    },
    [transact],
  );
}
