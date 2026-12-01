/**
 * The UI kept its per-device settings under `cockpit.*` keys before the product was called Vidar (ADR 0030).
 * On load, before any module reads a setting, each old key is copied to its `vidar.*` name when that name is
 * still empty, and the old engine id inside it becomes `vidar`. The old keys stay; nothing reads them again.
 * Imported first by `main.tsx`.
 */
const OLD = "cockpit.";
const NEW = "vidar.";

export function copyLegacySettings(storage: Storage): number {
  let copied = 0;
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(OLD)) keys.push(key);
  }
  for (const key of keys) {
    const target = NEW + key.slice(OLD.length);
    const value = storage.getItem(key);
    if (value === null || storage.getItem(target) !== null) continue;
    storage.setItem(target, value === "cockpit" ? "vidar" : value.replaceAll('"cockpit"', '"vidar"'));
    copied++;
  }
  return copied;
}

try {
  copyLegacySettings(localStorage);
} catch {
  // Storage may be unavailable (private mode, blocked site data): the UI starts with its defaults.
}
