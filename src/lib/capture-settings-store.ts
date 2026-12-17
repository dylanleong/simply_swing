import { File, Paths } from 'expo-file-system';

import { parseSettings, type CaptureSettings } from './capture-settings';
import { readTextSafely, writeTextSafely } from './safe-write';

const settingsFile = () => new File(Paths.document, 'capture-settings.json');

export function loadCaptureSettings(): CaptureSettings {
  return parseSettings(readTextSafely(settingsFile()));
}

/** False if the settings couldn't be written (the previous file is then kept intact). */
export function saveCaptureSettings(settings: CaptureSettings): boolean {
  try {
    writeTextSafely(settingsFile(), JSON.stringify(settings));
    return true;
  } catch {
    // Preferences are a convenience; never let a write failure interrupt capture.
    return false;
  }
}
