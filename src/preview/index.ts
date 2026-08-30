/**
 * Design-only Slint preview.
 *
 * This intentionally creates the UI without wiring storage, scanning, audio,
 * or application callbacks. Production behavior lives in the Rust binary.
 */
import { loadFile } from "slint-ui";
import path from "node:path";
import { fileURLToPath } from "node:url";

type PreviewModule = {
  MainWindow: new () => { run(): Promise<void> };
};

const previewDirectory = path.dirname(fileURLToPath(import.meta.url));
const uiPath = path.resolve(previewDirectory, "..", "ui", "main.slint");
const ui = (await loadFile(uiPath, { style: "fluent-dark" })) as unknown as PreviewModule;
const window = new ui.MainWindow();
await window.run();
