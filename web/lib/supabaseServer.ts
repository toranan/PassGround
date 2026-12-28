import { createClient } from "@supabase/supabase-js";
import { supabaseFetch } from "@/lib/supabaseFetch";

export function getSupabaseServer() {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error("SUPABASE_URL or SUPABASE_ANON_KEY is missing.");
  }

  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: { fetch: supabaseFetch },
  });
}
