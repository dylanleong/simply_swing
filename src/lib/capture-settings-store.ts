import { File, Paths } from 'expo-file-system';

import { parseSettings, type CaptureSettings } from './capture-settings';
import { writeTextSafely } from './safe-write';

const settingsFile = () => new File(Paths.document, 'capture-settings.json');

export function loadCaptureSettings(): CaptureSettings {
  const file = settingsFile();
  try {
    return parseSettings(file.exists ? file.textSync() : null);
  } catch {
    return parseSettings(null);
  }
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
