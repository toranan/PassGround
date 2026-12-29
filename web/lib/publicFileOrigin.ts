// @ts-expect-error Also used by standalone Node scripts with native TypeScript support.
import { storageFileKind } from "./storageProxy.ts";

// Keep an invalid isolation configuration from silently sending files through Supabase.
export function getPublicFileOrigin(
  setting = process.env.PUBLIC_FILES_ORIGIN,
  supabase = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  if (!setting?.trim()) return null;
  const origin = new URL(setting.trim());
  const hostname = origin.hostname.replace(/\.$/, "");
  const databaseHost = supabase ? new URL(supabase).hostname.replace(/\.$/, "") : null;
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search ||
      origin.hash || hostname === databaseHost ||
      /(^|\.)supabase\.(co|in|net)$/i.test(hostname)) {
    throw new Error("PUBLIC_FILES_ORIGIN must point to a separate HTTPS static host.");
  }
  return origin.href.replace(/\/+$/, "");
}

export function isolatedPublicFileUrl(origin: string, bucket: string, path: string, download?: string): string | null {
  if (!(bucket === "past-exams" && path === "index.json") && !storageFileKind(bucket, path)) return null;
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  if (bucket === "past-exams" && download && download !== "." && download !== ".." &&
      !download.includes("/") && !download.includes("\\")) {
    return `${origin}/${bucket}/download/${encodedPath}/${encodeURIComponent(download)}`;
  }
  return `${origin}/${bucket}/${encodedPath}`;
}
