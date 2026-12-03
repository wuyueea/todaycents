import { deviceFolder as browserFolder, type FolderAccess } from '../../src/storage/folder';

// Supply the Android-unset directory controls for visual capture only.
export const deviceFolder: FolderAccess = {
  ...browserFolder,
  async available() {
    return sessionStorage.getItem('todaycents-e2e-capture-storage') === 'true' ||
      await browserFolder.available();
  },
};
