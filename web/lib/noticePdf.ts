import { createHmac } from "node:crypto";

export function noticePdfUrl(sha: string) {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid PDF id");
  return `https://passground-notices.seungwon6218.workers.dev/pdf/${sha}.pdf`;
}

export function signNoticePdf(sha: string, size: number, secret: string) {
  const signedUrl = noticePdfUrl(sha);
  if (!Number.isSafeInteger(size) || size < 5 || size > 15*1024*1024 || secret.length < 32) {
    throw new Error("Invalid PDF upload settings");
  }
  const expires = Math.floor(Date.now()/1000)+600;
  const mac = createHmac("sha256",secret).update([sha,size,expires].join(".")).digest("hex");
  return { signedUrl, token: [expires,size,mac].join(".") };
}
