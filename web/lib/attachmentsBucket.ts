import type { getSupabaseAdmin } from "@/lib/supabaseAdmin";

// Uploads use service credentials or signed upload URLs. A private bucket is never reopened.
export async function ensureAttachmentsBucket(admin: ReturnType<typeof getSupabaseAdmin>): Promise<string | null> {
  const { error } = await admin.storage.getBucket("attachments");
  if (!error) return null;
  if (!/not found|does not exist/i.test(error.message)) return error.message;

  const { error: creation } = await admin.storage.createBucket("attachments", { public: false });
  return creation && !/already exists/i.test(creation.message) ? creation.message : null;
}
