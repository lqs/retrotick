import { addFile } from './file-store';
import { openDiscImage } from './disc-image';

const readEntries = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
  new Promise((resolve, reject) => reader.readEntries(resolve, reject));

/** Store a file on the desktop or in the folder `prefix`; a CD image becomes a folder with what is on the disc */
export async function storeFile(file: File, prefix = ''): Promise<void> {
  const files = /\.iso$/i.test(file.name) ? await openDiscImage(file) : null;
  if (!files) { await addFile(prefix + file.name, await file.arrayBuffer()); return; }
  const folder = `${prefix}${file.name.replace(/\.iso$/i, '')}/`;
  await addFile(folder, new ArrayBuffer(0));
  for await (const { path, data } of files) await addFile(folder + path, data ?? new ArrayBuffer(0));
}

async function storeEntry(entry: FileSystemEntry, prefix: string): Promise<void> {
  if (entry.isFile) {
    await storeFile(await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)), prefix);
  } else if (entry.isDirectory) {
    const folder = `${prefix}${entry.name}/`;
    await addFile(folder, new ArrayBuffer(0));
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // One call may return only some of the entries
    for (let batch = await readEntries(reader); batch.length; batch = await readEntries(reader)) {
      for (const child of batch) await storeEntry(child, folder);
    }
  }
}

/** Store all files and folders dropped on the desktop or a folder, whose path is `prefix` */
export async function storeDroppedItems(dataTransfer: DataTransfer, prefix = ''): Promise<void> {
  // The items are gone once the drop event was handled, so take them all before the first wait
  const dropped = [...dataTransfer.items ?? []].map(item => item.webkitGetAsEntry?.() ?? item.getAsFile());
  for (const item of dropped) {
    if (item instanceof File) await storeFile(item, prefix);
    else if (item) await storeEntry(item, prefix);
  }
}
