/** The operations that save an import. Undo, the list of imports and the upload limit all ask here. */
export const IMPORTS = ["import_csv", "import_actual"];
export const IMPORT_PREVIEWS = ["preview_import", "preview_actual_import"];
export const isImport = (operation: string | null) => operation !== null && IMPORTS.includes(operation);
