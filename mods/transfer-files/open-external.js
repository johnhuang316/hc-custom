// Files the panel hands to the system's default app (PDF, video, ...) instead of the text window.
import { appHome, exec } from "herdr";
import { openWithDefault, pythonCommand } from "./platform.js";
import { sshTarget } from "./ops.js";

const words = list => new Set(list.split(" "));
const EXTERNAL = words("pdf mp4 mov mkv avi webm m4v wmv mp3 wav flac m4a aac ogg png jpg jpeg gif bmp webp tiff tif ico heic doc docx xls xlsx ppt pptx odt ods odp zip 7z rar tar gz");
// Never launched from a click, whatever the file window offers.
const LAUNCHABLE = words("exe msi msp bat cmd ps1 psm1 vbs vbe wsf wsh hta com scr lnk url pif cpl reg jar app sh bash zsh command dll sys inf gadget dmg pkg apk appx msix msixbundle");

const leaf = path => path.split(/[\/]/).pop();
const extOf = path => { const name = leaf(path), dot = name.lastIndexOf("."); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""; };

export const isExternal = path => EXTERNAL.has(extOf(path));
// For a binary file of an unlisted type: openable unless it could run code (or has no extension to judge by).
export const canOpenExternally = path => { const ext = extOf(path); return ext !== "" && !LAUNCHABLE.has(ext); };

// FNV-1a: a stable folder name per remote path, so each file has its own cache folder.
const hashOf = text => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193); return (h >>> 0).toString(16).padStart(8, "0"); };
export const cacheFolder = (on, full) => `${appHome()}/cache/transfer-files/${on.replace(/[^\w.-]/g, "_")}/${hashOf(full)}`;

// Opens a file in the default app; a remote one is first fetched fresh into its cache folder.
// `report(text)` shows progress in the caller's status line.
export async function openExternal(full, on, report) {
  const name = leaf(full);
  if (!canOpenExternally(full)) throw new Error("不會直接執行這種檔案");
  let path = full;
  if (on) {
    report(`下載中 · ${name}`);
    const target = await sshTarget(on);
    const result = await exec(pythonCommand(), ["-I", appHome() + "/mods/transfer-files/transfer.py", "fetch", target, full, cacheFolder(on, full)], { timeout: 600000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "檔案傳輸失敗");
    path = JSON.parse(result.stdout).path;
  }
  report(`以預設程式開啟 · ${name}`);
  await openWithDefault(path);
}
