import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { buildTransferKnowledgeUnits, parseManifest } from "../scripts/ingest-transfer-manifest.mjs";
// @ts-expect-error Node's native TypeScript test runner requires the explicit extension.
import { asksPublishedGuideList, asksSchoolCoverage, asksWrittenOnly, englishTestMatches, isNonSchoolWord, ruleEnglishTest, trackMatches } from "./transferRuleFilters.ts";

type Unit = { unitType: string; university: string; metadata: Record<string, unknown>; category: string | null };

async function loadRules(): Promise<Unit[]> {
  const dir = new URL("../../docs/knowledge-extractions/", import.meta.url);
  const files = (await readdir(dir)).filter((name) => /^2027-.*\.verified\.json$/.test(name));
  const units: Omit<Unit, "category">[] = [];
  for (const name of files) {
    const path = new URL(name, dir);
    units.push(...buildTransferKnowledgeUnits(parseManifest(await readFile(path, "utf8"), path.pathname)));
  }
  return units.filter((unit) => unit.unitType === "selection_rule").map((unit) => ({ ...unit, category: null }));
}

test("토익 보는 자연계 전형은 공인영어 반영·자격 규칙만 고르고 미공개는 따로 둔다", async () => {
  const rules = await loadRules();
  const matched = rules.filter((row) => trackMatches(row, "natural") && englishTestMatches(row, "any", true));
  const confirmed = matched.filter((row) => ruleEnglishTest(row)?.role !== "undisclosed");
  const keys = confirmed.map((row) => `${row.university}:${row.metadata.ruleKey}`).sort();
  assert.deepEqual(keys, [
    "강원대학교:eco-landscape-design",
    "강원대학교:general-bachelor-default",
    "강원대학교:nursing-general",
    "강원대학교:pharmacy",
    "강원대학교:veterinary",
    "경북대학교:general-majors",
    "경북대학교:veterinary",
    "경상국립대학교:health-0",
    "경상국립대학교:health-1",
    "경상국립대학교:nointerview",
    "경상국립대학교:normal",
    "경상국립대학교:nursing",
    "경상국립대학교:software",
    "경희대학교:electronics-document-english-prior",
    "부산대학교:document20-interview20-colleges",
    "부산대학교:interview40-colleges",
    "상명대학교:english-score-only",
    "서울과학기술대학교:architecture",
    "서울과학기술대학교:engineering-math-6x",
    "서울과학기술대학교:lifelong-worker",
    "서울과학기술대학교:math-4x",
    "서울과학기술대학교:same-field-math-6x",
    "서울시립대학교:architecture",
    "서울시립대학교:humanities-landscape-sports",
    "서울시립대학교:natural-1-math",
    "서울시립대학교:natural-2-english-math",
    "연세대학교:ai-0",
    "연세대학교:ai-1",
    "연세대학교:ai-2",
    "연세대학교:ai-3",
    "연세대학교:ee",
    "연세대학교:medicine",
    "연세대학교:nursing",
    "연세대학교:pharmacy",
    "인천대학교:normal",
    "중앙대학교:document-language-gpa",
    "충남대학교:computer-ai",
    "충남대학교:food-science",
    "충남대학교:general-interview",
    "충남대학교:math-education",
    "충남대학교:pharmacy",
    "충남대학교:veterinary",
    "충북대학교:general-interview",
    "충북대학교:nursing",
    "충북대학교:practical",
    "한양대학교:general-bachelor-all-categories",
    "한양대학교:general-pharmacy",
    "한양대학교:outside-quota",
  ]);
  const undisclosed = new Set(matched.filter((row) => ruleEnglishTest(row)?.role === "undisclosed").map((row) => row.university));
  assert.ok(undisclosed.has("전남대학교") && undisclosed.has("숭실대학교"));
  assert.ok(!keys.some((key) => /충북대학교:(veterinary|pharmacy)/.test(key)), "TOEIC 불인정 전형 제외");
  assert.ok(!keys.some((key) => key.startsWith("숙명여자대학교") || key.startsWith("울산과학기술원")));
});

test("전적대·타대는 학교 이름으로 보지 않는다", () => {
  assert.equal(isNonSchoolWord("전적대"), true);
  assert.equal(isNonSchoolWord("타대"), true);
  assert.equal(isNonSchoolWord("건국대"), false);
});

test("수학 100%·전적대 성적 안 보는 질문은 필기 100% 전형을 찾는다", () => {
  assert.equal(asksWrittenOnly("수학 100%에 전적대 성적 안 보는 대학 추천좀"), true);
  assert.equal(asksWrittenOnly("필기 100프로 학교"), true);
  assert.equal(asksWrittenOnly("영어 100퍼 학교"), true);
  assert.equal(asksWrittenOnly("학점 안 보는 학교 있어?"), true);
  assert.equal(asksWrittenOnly("전적대 성적 반영 없는 곳"), true);
  assert.equal(asksWrittenOnly("수학만 보는 학교"), false);
});

test("학교 자료가 앱에 있는지 묻는 질문을 알아본다", () => {
  assert.equal(asksSchoolCoverage("왜 이 어플에 강원대학교는 없어?"), true);
  assert.equal(asksSchoolCoverage("강원대 자료 있어?"), true);
  assert.equal(asksSchoolCoverage("달력에 강원대 왜 안나와"), true);
  assert.equal(asksSchoolCoverage("강원대 수의학과 필기 과목 알려줘"), false);
  assert.equal(asksSchoolCoverage("강원대 면접 있어?"), false);
});

test("학교 없이 공개된 모집요강 목록을 묻는 질문만 목록 답으로 보낸다", () => {
  for (const question of [
    "지금 공개된 모집요강",
    "현재 공개된 2027학년도 편입학 모집요강 목록",
    "모집요강 나온 학교 어디야",
    "요강 뭐뭐 나왔어?",
    "어디어디 요강 나왔어",
    "앱에 있는 모집요강 다 알려줘",
    "확보한 모집요강 목록",
    "모집요강 몇 개 나왔어?",
  ]) {
    assert.equal(asksPublishedGuideList(question), true, question);
  }
  for (const question of [
    "공개된 모집요강 중에 토익 보는 곳",
    "수학만 보는 학교 요강 나온 곳",
    "모집요강 공개되면 알려줘",
    "편입 공부 어떻게 시작해?",
    "필기 없는 학교 알려줘",
  ]) {
    assert.equal(asksPublishedGuideList(question), false, question);
  }
});
