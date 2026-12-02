import data from "./material-theme-data.js";

const asset = name => "mods/transfer-files/material-icons/" + name + ".svg";

function lookup(map, key) {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

export function materialIcon(parent, filename, directory, expanded, light) {
  const name = filename.toLowerCase();
  const qualified = parent.toLowerCase() + "/" + name;
  const match = (kind, key) =>
    (light && lookup(data.light[kind], key)) || lookup(data.base[kind], key);
  if (directory) {
    const kind = expanded ? "folderNamesExpanded" : "folderNames";
    return asset(match(kind, qualified) || match(kind, name) || (expanded ? "folder-open" : "folder"));
  }
  let icon = match("fileNames", qualified) || match("fileNames", name);
  let language = lookup(data.languages.fileNames, name);
  // Try compound suffixes (test.ts, d.ts) before their last extension.
  for (let dot = name.indexOf("."); !icon && dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const suffix = name.slice(dot + 1);
    icon = match("fileExtensions", suffix);
    language ??= lookup(data.languages.fileExtensions, suffix);
  }
  return asset(icon || (language && match("languageIds", language)) || "file");
}
