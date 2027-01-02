import { getSiteUrl } from "@/lib/siteUrl";
import { rewriteStorageUrls, storageFileKind } from "@/lib/storageProxy";

// Old posts remain readable after the public buckets are closed, without a bulk DB rewrite.
export function preservePublicFileLinks(content: string): string {
  const base = getSiteUrl();
  const storage = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const rewritten = storage ? rewriteStorageUrls(content, storage, base) : content;
  return rewritten.replace(
    /https:\/\/(?:www\.)?(?:hapgyeokpan\.kr|pass-ground\.vercel\.app)(\/files\/(?:attachments|past-exams)\/)/g,
    (_match, path: string) => `${base}${path}`,
  );
}

export function verificationStoragePath(url: string, supabaseUrl: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== new URL(supabaseUrl).origin) return null;
    const matches = parsed.pathname.match(/^\/storage\/v1\/object\/(?:public|sign)\/attachments\/verification\/([^/]+)$/);
    if (!matches) return null;
    const filename = decodeURIComponent(matches[1]);
    if (!/^[\w.-]+\.(jpe?g|png|gif|webp)$/i.test(filename) || !storageFileKind("attachments", `posts/${filename}`)) return null;
    return `verification/${filename}`;
  } catch {
    return null;
  }
}
