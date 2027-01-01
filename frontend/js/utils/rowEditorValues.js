export function getRowEditorValueState(value) {
  if (value === null || value === undefined) {
    return "null";
  }

  return String(value) === "" ? "empty" : "value";
}

export function getRowEditorValueStateLabel(state, compact = false) {
  if (state === "null") {
    return "NULL";
  }

  if (state === "empty") {
    return compact ? "Empty string" : "EMPTY STRING";
  }

  return compact ? "" : "VALUE";
}

export function buildRowEditorSubmittedValues(formData, fieldMetadata = {}) {
  const fieldNames = new Set();

  for (const key of formData.keys()) {
    if (key.startsWith("field:")) {
      fieldNames.add(key.slice("field:".length));
    } else if (key.startsWith("field-null:")) {
      // Disabled inputs are omitted by FormData. The checked box carries the column name.
      fieldNames.add(key.slice("field-null:".length));
    }
  }

  return Object.fromEntries(
    [...fieldNames].map((fieldName) => {
      if (formData.has(`field-null:${fieldName}`)) {
        return [fieldName, null];
      }

      const valueKey = `field:${fieldName}`;
      const value = String(formData.get(valueKey) ?? "");
      const metadata = fieldMetadata[fieldName] ?? {};
      const keepInitialNull =
        metadata.initialState === "null" && metadata.dirty !== true && value === "";

      return [fieldName, keepInitialNull ? null : value];
    })
  );
}
