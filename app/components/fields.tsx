import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";
import { FILE_TYPES, type FileType, findType } from "app/lib/convert";
import { ErrorMessage, Field, useField } from "formik";
import { styledSelect } from "./elements";
import { InlineError } from "./inline_error";

const DOCS_URL = "https://placemark.github.io/docs/";

interface SelectFileTypeProps {
  exportable?: boolean;
  textOnly?: boolean;
}

export function SelectFileTypeField({
  name,
  exportable = false,
  textOnly = false,
}: {
  name: string;
} & SelectFileTypeProps) {
  const applicableTypes = FILE_TYPES.filter((type) => {
    if (exportable && !("back" in type)) return false;
    if (textOnly) {
      return "forwardString" in type;
    }
    return true;
  });

  return (
    <Field
      as="select"
      name={name}
      aria-label="File format"
      className={`${styledSelect({ size: "md" })}w-full`}
    >
      {applicableTypes.map((type) =>
        [type.label].flat().map((label, i) => {
          return (
            <option key={`${type.id}-${i}`} value={type.id}>
              {label}
            </option>
          );
        }),
      )}
    </Field>
  );
}

export function SelectFileType({
  exportable = false,
  textOnly = false,
}: SelectFileTypeProps) {
  const name = "type";
  const [{ value }] = useField<FileType["id"]>(name);

  return (
    <>
      <label className="block pt-2 space-y-2">
        <div className="text-sm text-gray-700 dark:text-gray-300 flex items-center justify-between">
          File format
          <a
            target="_blank"
            className="focus:underline hover:underline"
            rel="noreferrer"
            href={DOCS_URL + findType(value).docs}
          >
            <QuestionMarkCircledIcon className="mr-1 inline-block" />
            Help
          </a>
        </div>
        <SelectFileTypeField
          name={name}
          exportable={exportable}
          textOnly={textOnly}
        />
      </label>
      <ErrorMessage name={name} component={InlineError} />
    </>
  );
}
