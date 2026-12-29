// Storage 파일을 Supabase 공개 주소 대신 합격판 주소(/files/<버킷>/<경로>)로 내보낸다.
// 2026-12 Supabase 무료 플랜 Cached Egress가 한도의 2배를 넘었는데, Storage 전송의 72%가
// ChatGPT-User가 공지 첨부 PDF를 직접 받아 간 것이었다. 그래서 파일은 Vercel CDN이 캐시하게 하고
// (Supabase는 캐시가 빌 때만 나간다) AI 수집기·스크립트는 proxy.ts에서 캐시보다 먼저 막는다.
// node --test로 바로 돌리도록 다른 모듈을 import하지 않는다.

export const PROXIED_BUCKETS = ["attachments", "past-exams"] as const;
export type ProxiedBucket = (typeof PROXIED_BUCKETS)[number];

export type StorageFileKind = { contentType: string; inline: boolean };

// 업로드에서 허용하는 형식만 내보낸다. 내용 형식은 저장된 값 대신 확장자로 정해서,
// 우리 도메인에서 HTML·SVG처럼 스크립트가 도는 파일이 열리지 않게 한다.
const FILE_KINDS: Record<string, StorageFileKind> = {
  pdf: { contentType: "application/pdf", inline: true },
  png: { contentType: "image/png", inline: true },
  jpg: { contentType: "image/jpeg", inline: true },
  jpeg: { contentType: "image/jpeg", inline: true },
  gif: { contentType: "image/gif", inline: true },
  webp: { contentType: "image/webp", inline: true },
  txt: { contentType: "text/plain; charset=utf-8", inline: false },
  hwp: { contentType: "application/x-hwp", inline: false },
  hwpx: { contentType: "application/octet-stream", inline: false },
  zip: { contentType: "application/zip", inline: false },
  doc: { contentType: "application/msword", inline: false },
  docx: { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", inline: false },
  xls: { contentType: "application/vnd.ms-excel", inline: false },
  xlsx: { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", inline: false },
  ppt: { contentType: "application/vnd.ms-powerpoint", inline: false },
  pptx: { contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", inline: false },
};

// attachments는 게시글 첨부(posts/)만 내보낸다. 인증 서류(verification/)와 지식 PDF(knowledge/)는 제외.
const ALLOWED_PREFIX: Record<ProxiedBucket, RegExp> = {
  attachments: /^posts\//,
  "past-exams": /^\d{4}\//,
};

function isProxiedBucket(bucket: string): bucket is ProxiedBucket {
  return (PROXIED_BUCKETS as readonly string[]).includes(bucket);
}

export function storageFileKind(bucket: string, path: string): StorageFileKind | null {
  if (!isProxiedBucket(bucket) || !ALLOWED_PREFIX[bucket].test(path)) return null;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." ||
    [...segment].some((character) => character.charCodeAt(0) < 32 || character === "\\"))) return null;
  const ext = segments[segments.length - 1].split(".").pop()?.toLowerCase() ?? "";
  return FILE_KINDS[ext] ?? null;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

// 같은 도메인에서 쓰는 상대 주소. download가 있으면 그 이름으로 내려받게 한다.
export function storageProxyPath(bucket: ProxiedBucket, path: string, download?: string): string {
  const query = download ? `?download=${encodeURIComponent(download)}` : "";
  return `/files/${bucket}/${encodePath(path)}${query}`;
}

// 앱·공지 본문처럼 다른 곳에서 여는 절대 주소.
export function storageProxyUrl(siteUrl: string, bucket: ProxiedBucket, path: string, download?: string): string {
  return `${siteUrl.replace(/\/+$/, "")}${storageProxyPath(bucket, path, download)}`;
}

// Supabase 공개 주소면 합격판 주소로 바꾸고, 아니면(다른 버킷·외부 링크) 그대로 둔다.
export function toStorageProxyUrl(url: string, supabaseUrl: string, siteUrl: string): string {
  let parsed: URL;
  let supabaseOrigin: string;
  try {
    parsed = new URL(url);
    supabaseOrigin = new URL(supabaseUrl).origin;
  } catch {
    return url;
  }
  const match = parsed.pathname.match(/^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
  if (parsed.origin !== supabaseOrigin || !match) return url;
  const bucket = match[1];
  let path: string;
  try {
    const segments = match[2].split("/").map(decodeURIComponent);
    if (segments.some((segment) => segment.includes("/"))) return url;
    path = segments.join("/");
  } catch {
    return url;
  }
  if (!isProxiedBucket(bucket) || !storageFileKind(bucket, path)) return url;
  return storageProxyUrl(siteUrl, bucket, path, parsed.searchParams.get("download") ?? undefined);
}

// 본문 속 Supabase 공개 주소를 모두 바꾼다. 마크다운 링크의 닫는 괄호·공백·따옴표에서 주소가 끝난다.
export function rewriteStorageUrls(text: string, supabaseUrl: string, siteUrl: string): string {
  let origin: string;
  try {
    origin = new URL(supabaseUrl).origin;
  } catch {
    return text;
  }
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}/storage/v1/object/public/[^\\s)\\]"'<>]+`, "g");
  return text.replace(pattern, (url) => toStorageProxyUrl(url, supabaseUrl, siteUrl));
}

// AI 답변용 수집기와 스크립트 도구. 검색엔진은 robots.txt의 Disallow: /files/로 거른다.
const BLOCKED_FETCHERS = [
  /ChatGPT-User|GPTBot|OAI-SearchBot/i,
  /ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai/i,
  /PerplexityBot|Perplexity-User/i,
  /Bytespider|CCBot|Amazonbot|meta-externalagent|meta-externalfetcher|Applebot-Extended|cohere-ai|Diffbot|YouBot|DuckAssistBot|MistralAI-User/i,
  /^(curl|Wget|python-requests|Python-urllib|python-httpx|aiohttp|Go-http-client|Scrapy|axios|node-fetch|okhttp|libwww-perl|Java)\b/i,
];

export function isBlockedFileFetcher(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? "").trim();
  if (!ua) return true;
  return BLOCKED_FETCHERS.some((pattern) => pattern.test(ua));
}
