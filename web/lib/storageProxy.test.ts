import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Node's native TypeScript test runner requires the explicit extension.
import { isBlockedFileFetcher, rewriteStorageUrls, storageFileKind, storageProxyPath, toStorageProxyUrl } from "./storageProxy.ts";
// @ts-expect-error Node's native TypeScript test runner requires the explicit extension.
import { getPublicFileOrigin, isolatedPublicFileUrl } from "./publicFileOrigin.ts";

const supabase = "https://abc.supabase.co";
const site = "https://pass-ground.vercel.app";
const pdf = `${supabase}/storage/v1/object/public/attachments/posts/1796970182535-nths1d55.pdf`;

test("격리된 공개 파일은 허용한 경로에서만 별도 정적 사이트로 보내고 다운로드 파일명을 보존한다", () => {
  const origin = getPublicFileOrigin("https://example.pages.dev/", supabase)!;
  assert.equal(isolatedPublicFileUrl(origin, "past-exams", "2025/1.pdf", "문제.pdf"),
    "https://example.pages.dev/past-exams/download/2025/1.pdf/%EB%AC%B8%EC%A0%9C.pdf");
  assert.equal(isolatedPublicFileUrl(origin, "attachments", "verification/private.png"), null);
  assert.equal(isolatedPublicFileUrl(origin, "attachments", "posts/../verification/private.png"), null);
  assert.throws(() => getPublicFileOrigin("https://abc.supabase.co.", supabase));
  assert.throws(() => getPublicFileOrigin("http://example.pages.dev", supabase));
});

test("공지 첨부 PDF 주소를 합격판 /files/ 주소로 바꾼다", () => {
  assert.equal(toStorageProxyUrl(pdf, supabase, site), `${site}/files/attachments/posts/1796970182535-nths1d55.pdf`);
});

test("기출 내려받기 주소는 download 이름(한글)을 유지한다", () => {
  const url = `${supabase}/storage/v1/object/public/past-exams/2024/4dc4d708.pdf?download=${encodeURIComponent("2024 중앙대 영어.pdf")}`;
  assert.equal(
    toStorageProxyUrl(url, supabase, site),
    `${site}/files/past-exams/2024/4dc4d708.pdf?download=${encodeURIComponent("2024 중앙대 영어.pdf")}`,
  );
});

test("다른 버킷·인증 서류·외부 링크·다른 Supabase 프로젝트는 그대로 둔다", () => {
  for (const url of [
    `${supabase}/storage/v1/object/public/attachments/verification/1-id.jpg`,
    `${supabase}/storage/v1/object/public/attachments/knowledge/transfer/1-a.pdf`,
    `${supabase}/storage/v1/object/public/avatars/posts/1.png`,
    "https://other.supabase.co/storage/v1/object/public/attachments/posts/1.pdf",
    "https://ipsi.cnu.ac.kr/notice.pdf",
  ]) {
    assert.equal(toStorageProxyUrl(url, supabase, site), url, url);
  }
});

test("본문 속 마크다운 링크와 이미지의 주소만 바꾼다", () => {
  const image = `${supabase}/storage/v1/object/public/attachments/posts/2-a.png`;
  const body = `■ 주요 일정\n\n🔗 [관련 링크](https://ipsi.cnu.ac.kr/x)\n📎 [2027 요강.pdf](${pdf})\n![사진](${image})`;
  assert.equal(
    rewriteStorageUrls(body, supabase, site),
    `■ 주요 일정\n\n🔗 [관련 링크](https://ipsi.cnu.ac.kr/x)\n📎 [2027 요강.pdf](${site}/files/attachments/posts/1796970182535-nths1d55.pdf)\n![사진](${site}/files/attachments/posts/2-a.png)`,
  );
  assert.equal(rewriteStorageUrls("주소 없음", supabase, site), "주소 없음");
});

test("내보낼 수 있는 경로·형식만 허용한다", () => {
  assert.deepEqual(storageFileKind("attachments", "posts/1-a.pdf"), { contentType: "application/pdf", inline: true });
  assert.equal(storageFileKind("past-exams", "2024/a.hwp")?.inline, false);
  assert.equal(storageFileKind("attachments", "posts/1-a.svg"), null);
  assert.equal(storageFileKind("attachments", "posts/1-a.html"), null);
  assert.equal(storageFileKind("attachments", "verification/1-a.jpg"), null);
  assert.equal(storageFileKind("attachments", "posts/../verification/1-a.jpg"), null);
  assert.equal(storageFileKind("past-exams", "index.json"), null);
  assert.equal(storageFileKind("avatars", "posts/1.png"), null);
  assert.equal(storageProxyPath("past-exams", "2024/a b.pdf", "기출.pdf"), `/files/past-exams/2024/a%20b.pdf?download=${encodeURIComponent("기출.pdf")}`);
});

test("AI 수집기·스크립트·빈 UA는 막고 사람 브라우저와 앱은 통과시킨다", () => {
  for (const ua of [
    "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
    "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
    "Mozilla/5.0 (compatible; PerplexityBot/1.0)",
    "curl/8.14.1",
    "python-requests/2.34.2",
    "Python-urllib/3.12",
    "",
    null,
  ]) {
    assert.equal(isBlockedFileFetcher(ua), true, String(ua));
  }
  for (const ua of [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0.1 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 15; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0 Mobile Safari/537.36",
  ]) {
    assert.equal(isBlockedFileFetcher(ua), false, ua);
  }
});
