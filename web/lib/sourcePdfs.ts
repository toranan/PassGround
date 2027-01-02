import published from "@/data/public-pdf-hashes.json";
import { noticePdfUrl } from "@/lib/noticePdf";
import { storageProxyPath } from "@/lib/storageProxy";

// Resolve only cited hashes. Never associate two documents by file size.
const existing = new Map(Object.entries(published));

export async function loadSourcePdfPaths(hashes: string[]): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  await Promise.all([...new Set(hashes)].map(async sha => {
    if (!/^[a-f0-9]{64}$/.test(sha)) return;
    const path = existing.get(sha);
    if (path) {
      paths.set(sha, path);
      return;
    }
    const url = noticePdfUrl(sha);
    const response = await fetch(url, {
      method: "HEAD", redirect: "error", signal: AbortSignal.timeout(3000),
    }).catch(() => null);
    if (response?.ok && response.headers.get("content-type") === "application/pdf") paths.set(sha, url);
  }));
  return paths;
}

export function sourcePdfUrl(path: string): string {
  return path.startsWith("posts/") ? storageProxyPath("attachments", path) : path;
}
