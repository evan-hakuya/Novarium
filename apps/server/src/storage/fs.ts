import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable, Writable } from "node:stream";
import type { ByteRange, StorageProvider } from "./types";

export function createFsStorage(root: string): StorageProvider {
  const base = resolve(root);
  const pathOf = (key: string) => {
    const path = resolve(base, key);
    if (path !== base && !path.startsWith(base + sep)) {
      throw new Error(`invalid storage key: ${key}`);
    }
    return path;
  };

  return {
    async put(key, data) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      if (data instanceof Uint8Array) {
        await writeFile(path, data);
        return;
      }
      await data.pipeTo(Writable.toWeb(createWriteStream(path)) as WritableStream<Uint8Array>);
    },
    async get(key, range?: ByteRange) {
      const path = pathOf(key);
      if (!(await exists(path))) return null;
      if (range && range.length === 0) return new ReadableStream({ start: (c) => c.close() });
      const stream = createReadStream(
        path,
        range ? { start: range.offset, end: range.offset + range.length - 1 } : undefined,
      );
      return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
    async exists(key) {
      return exists(pathOf(key));
    },
    async size(key) {
      try {
        const s = await stat(pathOf(key));
        return s.isFile() ? s.size : null;
      } catch {
        return null;
      }
    },
    async *list(prefix) {
      const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        const key = relative(base, path).split(sep).join("/");
        if (key.startsWith(prefix)) yield { key, size: (await stat(path)).size };
      }
    },
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
