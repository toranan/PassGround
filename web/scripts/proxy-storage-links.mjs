// 게시글·공지 본문에 박힌 Supabase Storage 공개 주소를 합격판 /files/ 주소로 바꾼다(한 번만 돌리면 된다).
// 배경: lib/storageProxy.ts. 기본은 dry-run이고 --commit을 붙여야 DB를 고친다. 다시 돌려도 안전하다.
//
//   node --env-file=.env.local ./scripts/proxy-storage-links.mjs --site https://pass-ground.vercel.app [--commit]
//
// --site는 운영 사이트 주소다(로컬 .env에는 NEXT_PUBLIC_SITE_URL이 없어 기본값이 운영과 다르다).
import { createClient } from "@supabase/supabase-js";
import { rewriteStorageUrls } from "../lib/storageProxy.ts";

const args = process.argv.slice(2);
const commit = args.includes("--commit");
const siteIndex = args.indexOf("--site");
const site = siteIndex >= 0 ? String(args[siteIndex + 1] || "").replace(/\/+$/, "") : "";
if (!/^https:\/\/[^/]+$/.test(site)) {
  console.error("--site https://<운영 도메인> 을 지정하세요.");
  process.exit(1);
}

const supabaseUrl = String(process.env.SUPABASE_URL || "").trim();
const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
if (!supabaseUrl || !serviceKey) {
  console.error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY가 없습니다.");
  process.exit(1);
}

// 바꾼 주소가 실제로 열리는지 먼저 하나 확인한다(새 코드가 배포되기 전이면 멈춘다).
async function assertProxyDeployed(sampleUrl) {
  const response = await fetch(sampleUrl, { method: "HEAD", headers: { "User-Agent": "Mozilla/5.0 (Macintosh) hapgyeokpan-link-check" } });
  if (!response.ok) {
    console.error(`${sampleUrl} 이 ${response.status}입니다. /files/ 라우트를 먼저 배포하세요.`);
    process.exit(1);
  }
}

const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: posts, error } = await admin
  .from("posts")
  .select("id,title,content")
  .ilike("content", "%/storage/v1/object/public/%")
  .order("created_at", { ascending: true })
  .limit(2000);
if (error) throw new Error(`게시글 조회 실패: ${error.message}`);

const changes = [];
for (const post of posts ?? []) {
  const next = rewriteStorageUrls(post.content, supabaseUrl, site);
  if (next !== post.content) changes.push({ ...post, next, count: (post.content.match(/\/storage\/v1\/object\/public\//g) ?? []).length });
}

console.log(`Supabase 주소가 있는 글 ${posts?.length ?? 0}개 중 바꿀 글 ${changes.length}개 (주소 ${changes.reduce((sum, row) => sum + row.count, 0)}개)`);
for (const row of changes.slice(0, 5)) {
  const after = row.next.match(new RegExp(`${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/files/[^\\s)]+`))?.[0];
  console.log(`- ${row.title} → ${after}`);
}
if (changes.length > 5) console.log(`  … 외 ${changes.length - 5}개`);

if (!commit) {
  console.log("DRY RUN: DB를 바꾸지 않았습니다. --commit으로 실제 반영합니다.");
  process.exit(0);
}

const sample = changes[0]?.next.match(new RegExp(`${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/files/[^\\s)]+`))?.[0];
if (sample) await assertProxyDeployed(sample);

let updated = 0;
for (const row of changes) {
  // 그사이 글이 수정됐으면 덮어쓰지 않는다.
  const { data, error: updateError } = await admin.from("posts").update({ content: row.next }).eq("id", row.id).eq("content", row.content).select("id");
  if (updateError) {
    console.error(`실패: ${row.title} (${updateError.message})`);
    continue;
  }
  if (!data?.length) {
    console.error(`건너뜀(그사이 수정됨): ${row.title}`);
    continue;
  }
  updated += 1;
}
console.log(`완료: ${updated}/${changes.length}개 글의 첨부 주소를 바꿨습니다.`);
