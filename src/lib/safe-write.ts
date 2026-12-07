import { File } from 'expo-file-system';

/**
 * Replaces [file]'s contents without ever leaving it half-written: writes a sibling `.tmp`, then moves
 * it over the original. expo-file-system's `write` is not atomic, so a full disk mid-write would
 * otherwise truncate the file (notes, settings) and the old contents would be lost. Throws on failure;
 * the original is then unchanged.
 */
export function writeTextSafely(file: File, text: string): void {
  const tmp = new File(file.parentDirectory, `${file.name}.tmp`);
  try {
    tmp.write(text);
    tmp.move(file, { overwrite: true });
  } catch (e) {
    try {
      if (tmp.exists) tmp.delete();
    } catch {
      // Best effort; a stray .tmp is harmless.
    }
    throw e;
  }
}
