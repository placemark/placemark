import { solveRootItems } from "app/components/panels/feature_editor/feature_editor_folder/math";
import { ConvertError } from "app/lib/errors";
import readAsText from "app/lib/read_as_text";
import { EitherAsync } from "purify-ts/EitherAsync";
import type { FeatureCollection, FeatureMap, FolderMap } from "types";
import type { ExportOptions, ExportResult, FileType, ImportOptions } from ".";
import { type ConvertResult, stringToBlob, toDom } from "./utils";

class CKML implements FileType {
  id = "kml" as const;
  label = "KML";
  extensions = [".kml"];
  docs = "formats/kml/";
  filenames = [] as string[];
  mimes = ["application/vnd.google-earth.kml+xml"];
  forwardBinary(file: Uint8Array, _options: ImportOptions) {
    return readAsText(file).chain((text) => {
      return KML.forwardString(text);
    });
  }
  forwardString(text: string) {
    return EitherAsync<ConvertError, ConvertResult>(
      async function forwardKML() {
        const toGeoJSON = await import("@tmcw/togeojson");
        const dom = await toDom(text);
        const root = toGeoJSON.kmlWithFolders(dom as unknown as Document);
        return {
          type: "root",
          notes: [],
          root,
        };
      },
    );
  }
  back(
    {
      geojson: _ignore,
      featureMap,
      folderMap,
    }: {
      geojson: FeatureCollection;
      featureMap: FeatureMap;
      folderMap: FolderMap;
    },
    _options: ExportOptions,
  ) {
    return EitherAsync<ConvertError, ExportResult>(async ({ throwE }) => {
      const { foldersToKML } = await import("@placemarkio/tokml");
      try {
        const root = solveRootItems(featureMap, folderMap);
        return {
          blob: stringToBlob(foldersToKML(root)),
          name: "features.kml",
        };
      } catch (_e) {
        return throwE(new ConvertError("Could not convert to KML"));
      }
    });
  }
}

export const KML = new CKML();
