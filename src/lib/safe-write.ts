import { File } from 'expo-file-system';

/** Where [writeTextSafely] puts the new contents before moving them over [file]. */
export const replacementOf = (file: File) => new File(file.parentDirectory, `${file.name}.tmp`);

/**
 * Replaces [file]'s contents without ever leaving it half-written: writes a sibling `.tmp`, then moves
 * it over the original. expo-file-system's `write` is not atomic, so a full disk mid-write would
 * otherwise truncate the file (notes, settings) and the old contents would be lost. Throws on failure;
 * the original is then unchanged. One gap remains: the move deletes the original before renaming, so if
 * the app dies between the two only the `.tmp` is left. Read with [readTextSafely], which falls back to it.
 */
export function writeTextSafely(file: File, text: string): void {
  const tmp = replacementOf(file);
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

/** Whether [file] or, failing that, its replacement left by an interrupted [writeTextSafely] exists. */
export function existsSafely(file: File): boolean {
  try {
    return file.exists || replacementOf(file).exists;
  } catch {
    return false;
  }
}

/** [file]'s text, or its replacement's when an interrupted [writeTextSafely] left only that; null if neither. */
export function readTextSafely(file: File): string | null {
  try {
    if (file.exists) return file.textSync();
    const tmp = replacementOf(file);
    return tmp.exists ? tmp.textSync() : null;
  } catch {
    return null;
  }
}

/** [readTextSafely], off the JS thread. */
export async function readTextSafelyAsync(file: File): Promise<string | null> {
  try {
    if (file.exists) return await file.text();
    const tmp = replacementOf(file);
    return tmp.exists ? await tmp.text() : null;
  } catch {
    return null;
  }
}
