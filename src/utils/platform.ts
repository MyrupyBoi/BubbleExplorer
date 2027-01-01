import { isElectronRenderer } from './bubbleApi';

/** True in the Windows app, where features that need the Windows shell are available. */
export const isWindowsApp =
  isElectronRenderer() && typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent);
