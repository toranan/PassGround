#!/usr/bin/env node
// 기존 호출은 기출 파일 목록 검증용으로 남겨 둔다. 공개 배포는 stage-public-files.mjs에서 준비한다.
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";

const CONTENT_TYPES = { ".pdf": "application/pdf", ".hwp": "application/x-hwp" };
const KIND_PATTERN = /^(문제|정답|해설|문제및정답)(?:\(([^)]+)\))?$/;

// "2026_한국항공대학교_자연_영어수학_문제.pdf" → { year: 2026, school, subject: "자연 영어수학", kind: "문제" }
export function parsePastExamFilename(filename) {
  const ext = extname(filename).toLowerCase();
  const parts = basename(filename, extname(filename)).split("_");
  if (parts.length < 4 || !/^\d{4}$/.test(parts[0]) || !CONTENT_TYPES[ext]) return null;
  const kind = parts.at(-1);
  if (!KIND_PATTERN.test(kind)) return null;
  return { year: Number(parts[0]), school: parts[1], subject: parts.slice(2, -1).join(" "), kind, ext };
}

export async function collectPastExams(root) {
  const items = [];
  for (const school of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory())) {
    for (const name of await readdir(join(root, school.name))) {
      const parsed = parsePastExamFilename(name);
      if (!parsed) continue;
      const localPath = join(root, school.name, name);
      const buffer = await readFile(localPath);
      const hash = createHash("sha256").update(buffer).digest("hex");
      items.push({
        ...parsed,
        filename: name,
        localPath,
        size: (await stat(localPath)).size,
        // Storage 키는 한글을 피하고 내용 해시로 만든다. 같은 파일을 다시 올려도 키가 같다.
        path: `${parsed.year}/${hash.slice(0, 20)}${parsed.ext}`,
      });
    }
  }
  return items.sort((a, b) => a.school.localeCompare(b.school, "ko") || b.year - a.year || a.subject.localeCompare(b.subject, "ko"));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--commit")) {
    throw new Error("공개 파일은 stage-public-files.mjs로 준비해 정적 호스트에 올려 주세요.");
  }
  const root = args.find((arg) => !arg.startsWith("--")) ?? "/Users/anseung-won/Desktop/편입학pdf모음/기출문제";
  const items = await collectPastExams(root);
  const schools = new Set(items.map((item) => item.school));
  console.log(`${schools.size}개 학교, ${items.length}개 파일, ${(items.reduce((sum, item) => sum + item.size, 0) / 1048576).toFixed(1)}MB`);
  console.log("목록 확인 완료. 공개 배포 묶음은 stage-public-files.mjs로 만듭니다.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
