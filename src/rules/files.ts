// Opening and saving files on the person's machine. Nothing here sends
// anything anywhere: a file is read in the page and written back to disk.

/** A file the browser can write back to (Chrome and Edge). */
export type Handle = {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
};

export type Picked = { file: File; handle?: Handle };

type PickerWindow = Window & {
  showOpenFilePicker?: (o: { multiple: boolean }) => Promise<Handle[]>;
  showSaveFilePicker?: (o: { suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<Handle>;
};
const w = () => window as PickerWindow;
const cancelled = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** True when the browser can save a file back where it came from. */
export const canWriteBack = () => typeof w().showOpenFilePicker === "function";

/** Ask for files. With write-back support each comes with a handle. */
export async function pickFiles(fallback: HTMLInputElement | null): Promise<Picked[]> {
  const open = w().showOpenFilePicker;
  if (!open) {
    fallback?.click();
    return [];
  }
  try {
    const handles = await open({ multiple: true });
    return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
  } catch (e) {
    if (cancelled(e)) return [];
    throw e;
  }
}

/** Files dropped on the page, with handles where the browser gives them. */
export async function droppedFiles(dt: DataTransfer): Promise<Picked[]> {
  type Item = DataTransferItem & { getAsFileSystemHandle?: () => Promise<(Handle & { kind: string }) | null> };
  // Every handle must be asked for before the first await, or the drop is gone.
  const waiting = [...dt.items].filter((i) => i.kind === "file").map((i) => {
    const item = i as Item;
    const file = i.getAsFile();
    return { file, handle: item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null) };
  });
  const out: Picked[] = [];
  for (const { file, handle } of waiting) {
    const h = await handle;
    if (h && h.kind === "file") out.push({ file: await h.getFile(), handle: h });
    else if (file && !h) out.push({ file });
  }
  return out;
}

export async function writeBack(handle: Handle, text: string): Promise<void> {
  const out = await handle.createWritable();
  await out.write(text);
  await out.close();
}

export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save a new file: where the person chooses when the browser can ask, else
 * as a download. Returns the handle, "downloaded", or null when cancelled. */
export async function saveNew(name: string, text: string): Promise<Handle | "downloaded" | null> {
  const save = w().showSaveFilePicker;
  if (!save) {
    download(name, text);
    return "downloaded";
  }
  try {
    const handle = await save({ suggestedName: name, types: [{ description: "JSON", accept: { "application/json": [".json"] } }] });
    await writeBack(handle, text);
    return handle;
  } catch (e) {
    if (cancelled(e)) return null;
    throw e;
  }
}
