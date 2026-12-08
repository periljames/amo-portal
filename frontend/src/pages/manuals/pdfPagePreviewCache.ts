import { getOrCreateDeviceStorageKey } from "../../services/deviceStorageKey";

// Disposable, encrypted previews only. The source PDF remains authoritative.
const DB = "amo-pdf-page-previews-v1";
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_PAGES = 200;
const MAX_AGE = 30 * 86400000;
let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("pages", { keyPath: "id" });
      request.result.createObjectStore("keys", { keyPath: "id" });
      request.result.createObjectStore("metadata", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}
type Preview = { id: string; iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer; at: number };
export async function readPagePreview(id: string): Promise<Blob | null> {
  try {
    const db = await open();
    const value = await new Promise<Preview | undefined>((resolve, reject) => {
      const tx = db.transaction("pages", "readonly");
      const req = tx.objectStore("pages").get(id);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    });
    if (!value || Date.now() - value.at > MAX_AGE) return null;
    const key = await getOrCreateDeviceStorageKey(db, "keys", "preview-key");
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: value.iv, additionalData: new TextEncoder().encode(id) }, key, value.bytes);
    return new Blob([bytes], { type: "image/webp" });
  } catch { return null; }
}
export async function savePagePreview(id: string, canvas: HTMLCanvasElement): Promise<void> {
  try {
    // Bound capture cost; retain source proportions, then repaint at display quality.
    const copy = document.createElement("canvas");
    const scale = Math.min(1, 1100 / canvas.width);
    copy.width = Math.max(1, Math.round(canvas.width * scale));
    copy.height = Math.max(1, Math.round(canvas.height * scale));
    copy.getContext("2d")?.drawImage(canvas, 0, 0, copy.width, copy.height);
    const blob = await new Promise<Blob | null>(resolve => copy.toBlob(resolve, "image/webp", 0.85));
    if (!blob) return;
    const db = await open();
    const key = await getOrCreateDeviceStorageKey(db, "keys", "preview-key");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) }, key, await blob.arrayBuffer());
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["pages", "metadata"], "readwrite");
      const store = tx.objectStore("pages");
      store.put({ id, iv, bytes, at: Date.now() });
      const metadata = tx.objectStore("metadata");
      metadata.put({ id, size: bytes.byteLength, at: Date.now() });
      const req = metadata.getAll();
      req.onsuccess = () => {
        const rows = (req.result as Array<{id: string; size: number; at: number}>).sort((a, b) => b.at - a.at);
        let size = 0;
        rows.forEach((row, index) => {
          size += row.size;
          if (index >= MAX_PAGES || size > MAX_BYTES || Date.now() - row.at > MAX_AGE) { store.delete(row.id); metadata.delete(row.id); }
        });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } catch { /* Storage pressure must never interrupt reading. */ }
}
