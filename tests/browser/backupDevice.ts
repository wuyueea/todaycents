import {
  createCachedBackupStore,
  deviceFileWriter as writer,
  type CachedFileInfo,
} from '../../src/backup/device';

export { AUTO_BEFORE_CACHE_LIMIT } from '../../src/backup/device';

// The backup workflow uses its real serialization, validation and retention.
// Only the device cache is replaced, and only in scenarios that opt in.
const mode = () => sessionStorage.getItem('todaycents-e2e-copy-mode');
const files = new Map<string, { file: CachedFileInfo; contents: string }>();

export const cachedBackups = createCachedBackupStore({
  isNativePlatform: async () => mode() !== null,
  listFiles: async () => [...files.values()].map(({ file }) => file),
  async writeFile(fileName, contents) {
    if (mode() === 'fail') throw new Error('合成测试：缓存副本写入失败。');
    const base = fileName.replace(/\.ledger$/, '');
    let name = fileName;
    for (let index = 2; files.has(name); index += 1) name = `${base} (${index}).ledger`;
    const uri = `file:///test-cache/${name}`;
    files.set(name, { file: {
      name, uri, type: 'file', size: new TextEncoder().encode(contents).length, mtime: Date.now(),
    }, contents });
    return { fileName: name, uri };
  },
  async readFile(name) {
    const entry = files.get(name);
    if (!entry) throw new Error('合成测试：找不到缓存文件。');
    return entry.contents;
  },
  deleteFile: async name => { files.delete(name); },
  share: async () => 'shared',
});

export const deviceFileWriter: typeof writer = {
  ...writer,
  async writeCopy(name, contents) {
    if (mode() === null) return writer.writeCopy(name, contents);
    return { kind: 'cache', ...await cachedBackups.write(name, contents) };
  },
};
