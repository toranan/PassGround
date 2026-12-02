#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { chunkVerifiedSectionText } from "../lib/knowledgeDoc.ts";

const EMBEDDING_API_URL = "https://api.openai.com/v1/embeddings";
const EMBEDDING_DIMENSIONS = 1536;
const EMBEDDING_BATCH_SIZE = 64;
// embedding 80개를 한 번에 PostgREST로 보내면 요청 본문이 커져 연결이 끊길 수 있다.
// 문서가 archived인 동안 작은 멱등 배치로 모두 적재한 뒤 마지막에 active로 전환한다.
const DATABASE_UPSERT_BATCH_SIZE = 10;

export const isFinalDocument = (row) => ["최종 모집요강", "모집요강"].includes(row.document_type);
// 최종 모집요강이 아닌 문서(기본계획·주요사항·필기과목 안내 등)는 최종 요강 적재 시 정리 대상이다.
export const isPreliminaryDocument = (row) => !isFinalDocument(row);

// 본문 기본계획과 부속 문서(metadata.supplementOf)는 서로를 대체하지 않는다. 최종 요강은 모두 대체한다.
const documentRole = (metadata) => (metadata?.supplementOf ? "supplement" : "main");
export function selectSupersededDocuments(incoming, previousActive) {
  if (isFinalDocument({ document_type: incoming.documentType })) return previousActive;
  return previousActive.filter((row) => documentRole(row.metadata) === documentRole(incoming.metadata));
}

export function assertNoDocumentDowngrade(documentType, previousActive) {
  if (!isFinalDocument({ document_type: documentType }) && previousActive.some(isFinalDocument)) {
    fail("동일 대학·캠퍼스·학년도에 최종 모집요강이 활성화되어 있어 기본계획으로 되돌릴 수 없습니다.");
  }
}

function usage() {
  console.log(
    [
      "Usage:",
      "  npm run transfer:ingest -- <verified.json>",
      "  npm run transfer:ingest -- <verified.json> --pdf <source.pdf>",
      "  npm run transfer:ingest -- <verified.json> --pdf <source.pdf> --commit",
      "",
      "기본값은 검증만 수행하는 dry-run이다. --commit을 붙이면 구조화 테이블과",
      "검색용 transfer_knowledge_units를 하나의 manifest에서 멱등 적재한다.",
    ].join("\n")
  );
}

function fail(message) {
  throw new Error(message);
}

// 배치 하나가 일시적인 연결 끊김(fetch failed 등)으로 실패해도 적재 전체가 멈추지 않게 몇 번 다시 보낸다.
// upsert는 멱등이라 같은 배치를 다시 보내도 안전하다.
async function withRetry(label, run, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    const result = await run();
    if (!result.error || attempt >= attempts) return result;
    console.warn(`- ${label} 실패(${attempt}/${attempts}): ${result.error.message} → 다시 시도`);
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
}

function requireString(value, label) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) fail(`${label}이(가) 필요합니다.`);
  return normalized;
}

function requireInteger(value, label, min = Number.MIN_SAFE_INTEGER) {
  if (!Number.isInteger(value) || value < min) fail(`${label}이(가) 올바른 정수가 아닙니다.`);
  return value;
}

function optionalInteger(value, label, min = 0) {
  if (value === null || value === undefined) return null;
  return requireInteger(value, label, min);
}

function requireStringArray(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    fail(`${label}이(가) 문자열 배열이 아닙니다.`);
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

function optionalIso(value, label) {
  if (value === null || value === undefined || value === "") return null;
  const normalized = requireString(value, label);
  if (!Number.isFinite(Date.parse(normalized))) fail(`${label}의 날짜 형식이 올바르지 않습니다: ${normalized}`);
  return normalized;
}

function optionalDate(value, label) {
  if (value === null || value === undefined || value === "") return null;
  const normalized = requireString(value, label);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || !Number.isFinite(Date.parse(`${normalized}T00:00:00Z`))) {
    fail(`${label}의 날짜 형식은 YYYY-MM-DD여야 합니다: ${normalized}`);
  }
  return normalized;
}

const RULE_TRACKS = new Set(["인문", "자연", "예체능"]);
const ENGLISH_TEST_ROLES = new Set(["weighted", "eligibility", "weighted_and_eligibility", "none", "undisclosed"]);

// 계열·공인영어 필터 값은 채팅 목록 질의의 근거라 형식이 틀리면 적재하지 않는다.
function validateRuleFilters(rule) {
  const { tracks, englishTest } = rule.metadata;
  if (tracks !== undefined && (!Array.isArray(tracks) || !tracks.length || tracks.some((track) => !RULE_TRACKS.has(track)))) {
    fail(`selection rule ${rule.key}의 metadata.tracks는 인문·자연·예체능 중 하나 이상이어야 합니다.`);
  }
  if (englishTest === undefined) return;
  if (!englishTest || typeof englishTest !== "object" || !ENGLISH_TEST_ROLES.has(englishTest.role)) {
    fail(`selection rule ${rule.key}의 metadata.englishTest.role이 올바르지 않습니다.`);
  }
  for (const field of ["weight", "toeicMin"]) {
    if (englishTest[field] != null && !Number.isFinite(englishTest[field])) {
      fail(`selection rule ${rule.key}의 metadata.englishTest.${field}가 숫자가 아닙니다.`);
    }
  }
}

export function parseManifest(raw, filename) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`JSON 파싱 실패 (${filename}): ${error instanceof Error ? error.message : error}`);
  }

  if (!parsed || typeof parsed !== "object") fail("manifest 최상위는 객체여야 합니다.");
  if (parsed.schemaVersion !== 1) fail(`지원하지 않는 schemaVersion입니다: ${parsed.schemaVersion}`);

  const doc = parsed.document ?? {};
  const document = {
    examSlug: requireString(doc.examSlug, "document.examSlug"),
    university: requireString(doc.university, "document.university"),
    campus: requireString(doc.campus, "document.campus"),
    admissionYear: requireInteger(doc.admissionYear, "document.admissionYear", 2020),
    documentType: requireString(doc.documentType, "document.documentType"),
    title: requireString(doc.title, "document.title"),
    sourceFile: requireString(doc.sourceFile, "document.sourceFile"),
    sourceUrl: typeof doc.sourceUrl === "string" && doc.sourceUrl.trim() ? doc.sourceUrl.trim() : null,
    sha256: requireString(doc.sha256, "document.sha256").toLowerCase(),
    fileSizeBytes: optionalInteger(doc.fileSizeBytes, "document.fileSizeBytes", 1),
    pageCount: requireInteger(doc.pageCount, "document.pageCount", 1),
    reviewStatus: requireString(doc.reviewStatus, "document.reviewStatus"),
    lifecycleStatus: requireString(doc.lifecycleStatus, "document.lifecycleStatus"),
    verifiedAt: optionalIso(doc.verifiedAt, "document.verifiedAt"),
    metadata: doc.metadata && typeof doc.metadata === "object" && !Array.isArray(doc.metadata) ? doc.metadata : {},
  };

  if (document.examSlug !== "transfer") fail("transfer manifest의 examSlug는 transfer여야 합니다.");
  if (!/^[a-f0-9]{64}$/.test(document.sha256)) fail("document.sha256가 64자 16진수가 아닙니다.");
  if (document.reviewStatus !== "verified") fail("DB 적재는 reviewStatus=verified인 manifest만 허용합니다.");
  if (document.lifecycleStatus !== "active") fail("DB 적재 대상 manifest는 lifecycleStatus=active여야 합니다.");

  const sectionKeys = new Set();
  const sections = (Array.isArray(parsed.sections) ? parsed.sections : []).map((row, index) => {
    const key = requireString(row?.key, `sections[${index}].key`);
    if (sectionKeys.has(key)) fail(`중복 section key: ${key}`);
    sectionKeys.add(key);
    const pageStart = requireInteger(row.pageStart, `sections[${index}].pageStart`, 1);
    const pageEnd = requireInteger(row.pageEnd, `sections[${index}].pageEnd`, pageStart);
    if (pageEnd > document.pageCount) fail(`section ${key}의 pageEnd가 PDF 페이지 수보다 큽니다.`);
    return {
      key,
      heading: requireString(row.heading, `sections[${index}].heading`),
      content: requireString(row.content, `sections[${index}].content`),
      pageStart,
      pageEnd,
      metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {},
    };
  });
  if (!sections.length) fail("sections가 하나 이상 필요합니다.");

  const ruleKeys = new Set();
  const selectionRules = (Array.isArray(parsed.selectionRules) ? parsed.selectionRules : []).map((row, index) => {
    const key = requireString(row?.key, `selectionRules[${index}].key`);
    if (ruleKeys.has(key)) fail(`중복 selection rule key: ${key}`);
    ruleKeys.add(key);
    const scopeType = requireString(row.scopeType, `selectionRules[${index}].scopeType`);
    if (!["all", "category", "college", "major"].includes(scopeType)) fail(`잘못된 scopeType: ${scopeType}`);
    const sourcePages = Array.isArray(row.sourcePages)
      ? row.sourcePages.map((page, pageIndex) => requireInteger(page, `selectionRules[${index}].sourcePages[${pageIndex}]`, 1))
      : [];
    if (!sourcePages.length || sourcePages.some((page) => page > document.pageCount)) {
      fail(`selection rule ${key}의 sourcePages가 올바르지 않습니다.`);
    }
    return {
      key,
      scopeType,
      scopeValue: requireString(row.scopeValue, `selectionRules[${index}].scopeValue`),
      transferTypes: requireStringArray(row.transferTypes, `selectionRules[${index}].transferTypes`),
      writtenSubjects: requireStringArray(row.writtenSubjects ?? [], `selectionRules[${index}].writtenSubjects`),
      examMinutes: optionalInteger(row.examMinutes, `selectionRules[${index}].examMinutes`, 1),
      questionCount: optionalInteger(row.questionCount, `selectionRules[${index}].questionCount`, 1),
      examFormat: typeof row.examFormat === "string" ? row.examFormat.trim() : "",
      stage1WrittenWeight: row.stage1WrittenWeight ?? null,
      finalWrittenWeight: row.finalWrittenWeight ?? null,
      finalDocumentWeight: row.finalDocumentWeight ?? null,
      finalInterviewWeight: row.finalInterviewWeight ?? null,
      finalPracticalWeight: row.finalPracticalWeight ?? null,
      stage1SelectionMinMultiple: optionalInteger(
        row.stage1SelectionMinMultiple,
        `selectionRules[${index}].stage1SelectionMinMultiple`,
        1
      ),
      stage1SelectionMaxMultiple: optionalInteger(
        row.stage1SelectionMaxMultiple,
        `selectionRules[${index}].stage1SelectionMaxMultiple`,
        1
      ),
      englishToeicMin: optionalInteger(row.englishToeicMin, `selectionRules[${index}].englishToeicMin`, 0),
      englishTepsMin: optionalInteger(row.englishTepsMin, `selectionRules[${index}].englishTepsMin`, 0),
      englishToeflIbtMin: optionalInteger(
        row.englishToeflIbtMin,
        `selectionRules[${index}].englishToeflIbtMin`,
        0
      ),
      englishScoreValidFrom: optionalDate(
        row.englishScoreValidFrom,
        `selectionRules[${index}].englishScoreValidFrom`
      ),
      englishScoreValidThrough: optionalDate(
        row.englishScoreValidThrough,
        `selectionRules[${index}].englishScoreValidThrough`
      ),
      sourcePages,
      notes: typeof row.notes === "string" ? row.notes.trim() : "",
      metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {},
    };
  });
  if (!selectionRules.length) fail("selectionRules가 하나 이상 필요합니다.");
  for (const rule of selectionRules) validateRuleFilters(rule);

  const scheduleKeys = new Set();
  const scheduleEvents = (Array.isArray(parsed.scheduleEvents) ? parsed.scheduleEvents : []).map((row, index) => {
    const key = requireString(row?.key, `scheduleEvents[${index}].key`);
    if (scheduleKeys.has(key)) fail(`중복 schedule event key: ${key}`);
    scheduleKeys.add(key);
    const startsAt = optionalIso(row.startsAt, `scheduleEvents[${index}].startsAt`);
    const endsAt = optionalIso(row.endsAt, `scheduleEvents[${index}].endsAt`);
    const startsOn = optionalDate(row.startsOn, `scheduleEvents[${index}].startsOn`);
    const endsOn = optionalDate(row.endsOn, `scheduleEvents[${index}].endsOn`);
    if (startsAt && endsAt && Date.parse(endsAt) < Date.parse(startsAt)) fail(`schedule event ${key}의 종료가 시작보다 빠릅니다.`);
    if (startsOn && endsOn && endsOn < startsOn) fail(`schedule event ${key}의 종료일이 시작일보다 빠릅니다.`);
    return {
      key,
      audience: requireString(row.audience, `scheduleEvents[${index}].audience`),
      label: requireString(row.label, `scheduleEvents[${index}].label`),
      startsAt,
      endsAt,
      startsOn,
      endsOn,
      displayText: requireString(row.displayText, `scheduleEvents[${index}].displayText`),
      details: typeof row.details === "string" ? row.details.trim() : "",
      sourcePage: requireInteger(row.sourcePage, `scheduleEvents[${index}].sourcePage`, 1),
      metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {},
    };
  });

  const programKeys = new Set();
  const programs = (Array.isArray(parsed.programs) ? parsed.programs : []).map((row, index) => {
    const college = requireString(row?.college, `programs[${index}].college`);
    const major = requireString(row?.major, `programs[${index}].major`);
    const key = `${college}|${major}`;
    if (programKeys.has(key)) fail(`중복 program: ${key}`);
    programKeys.add(key);
    return {
      college,
      category: requireString(row.category, `programs[${index}].category`),
      major,
      general: requireInteger(row.general, `programs[${index}].general`, 0),
      bachelor: requireInteger(row.bachelor, `programs[${index}].bachelor`, 0),
      nursingNight: optionalInteger(row.nursingNight, `programs[${index}].nursingNight`, 0),
      sourcePage: requireInteger(row.sourcePage, `programs[${index}].sourcePage`, 1),
      metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {},
    };
  });
  const recruitmentQuotaStatus = document.metadata?.factAvailability?.recruitmentQuota;
  if (!programs.length && recruitmentQuotaStatus !== "deferred") {
    fail("programs가 하나 이상 필요합니다. 모집인원 미공개 기본계획은 document.metadata.factAvailability.recruitmentQuota=deferred를 지정하세요.");
  }

  const validation = parsed.validation ?? {};
  const actual = {
    programRows: programs.length,
    generalTotal: programs.reduce((sum, row) => sum + row.general, 0),
    bachelorTotal: programs.reduce((sum, row) => sum + row.bachelor, 0),
    nursingNightTotal: programs.reduce((sum, row) => sum + (row.nursingNight ?? 0), 0),
    selectionRuleRows: selectionRules.length,
    scheduleRows: scheduleEvents.length,
  };
  const expectedPairs = [
    ["expectedProgramRows", "programRows"],
    ["expectedGeneralTotal", "generalTotal"],
    ["expectedBachelorTotal", "bachelorTotal"],
    ["expectedNursingNightTotal", "nursingNightTotal"],
    ["expectedSelectionRuleRows", "selectionRuleRows"],
    ["expectedScheduleRows", "scheduleRows"],
  ];
  for (const [expectedKey, actualKey] of expectedPairs) {
    if (validation[expectedKey] !== actual[actualKey]) {
      fail(`검증 실패: ${expectedKey}=${validation[expectedKey]}, actual=${actual[actualKey]}`);
    }
  }

  return { document, sections, selectionRules, scheduleEvents, programs, validation, actual };
}

function pageLabel(start, end = start) {
  return start === end ? `${start}페이지` : `${start}~${end}페이지`;
}

function sourcePrefix(document, pages, heading) {
  // 최종 요강 제목은 보통 "2027학년도 OO대학교 …"로 시작하므로 학년도·학교명을 겹쳐 쓰지 않는다.
  const title = document.title.startsWith(`${document.admissionYear}학년도`)
    ? document.title
    : `${document.admissionYear}학년도 ${document.university} ${document.title}`;
  return `[출처: ${title} / PDF ${pages} / 섹션: ${heading}]`;
}

// 반영하지 않는 요소(0%)는 "면접 0%, 실기 0%"처럼 문장을 늘리기만 하므로 뺀다.
function formatWeight(label, value) {
  return value === null || value === undefined || Number(value) === 0 ? "" : `${label} ${Number(value).toFixed(Number(value) % 1 ? 2 : 0)}%`;
}

export function buildTransferKnowledgeUnits(manifest) {
  const { document } = manifest;
  const units = [];
  const base = {
    university: document.university,
    campus: document.campus,
    admissionYear: document.admissionYear,
  };

  for (const section of manifest.sections) {
    const prefix = sourcePrefix(document, pageLabel(section.pageStart, section.pageEnd), section.heading);
    const chunks = chunkVerifiedSectionText(`${prefix}\n${section.content}`);
    chunks.forEach((content, chunkIndex) => {
      units.push({
        ...base,
        unitKey: `section:${section.key}`,
        chunkIndex,
        unitType: "section",
        content,
        sourcePages: Array.from(
          { length: section.pageEnd - section.pageStart + 1 },
          (_, index) => section.pageStart + index
        ),
        metadata: { heading: section.heading, sectionKey: section.key, ...section.metadata },
      });
    });
  }

  for (const rule of manifest.selectionRules) {
    const prefix = sourcePrefix(document, rule.sourcePages.map((page) => `${page}페이지`).join(", "), "전형요소 및 반영비율");
    const subjects = rule.writtenSubjects.length
      ? rule.writtenSubjects.join("·")
      : rule.metadata.writtenSubjectsDisclosed === false ? "미공개(필기 실시)" : "없음";
    const finalWeights = [
      formatWeight("필기", rule.finalWrittenWeight),
      formatWeight("서류", rule.finalDocumentWeight),
      // 우선선발(건국대 70%, 중앙대 30%)처럼 자격시험 실적을 따로 반영하는 전형
      // 용인대 단증·KPGA 회원처럼 실적 이름이 정해져 있으면 그 이름으로 쓴다.
      formatWeight(rule.metadata.qualification ?? "자격실적", rule.metadata.finalQualificationWeight ?? null),
      formatWeight("면접", rule.finalInterviewWeight),
      formatWeight("실기", rule.finalPracticalWeight),
      formatWeight("전적대학", rule.metadata.finalPriorUniversityWeight ?? null),
      formatWeight("공인어학", rule.metadata.finalLanguageWeight ?? null),
      formatWeight("전공이수능력", rule.metadata.finalMajorCourseWeight ?? null),
    ].filter(Boolean);
    const body = [
      `${rule.scopeValue}에 적용되는 ${rule.transferTypes.join("·")}의 필기시험 과목은 ${subjects}이다.`,
      rule.examMinutes
        ? `필기시험 시간은 ${rule.examMinutes}분이고 ${rule.examFormat}이다.`
        : rule.examFormat && `${rule.examFormat.replace(/\.$/, "")}.`,
      rule.stage1WrittenWeight === null ? "" : `1단계는 필기시험 ${rule.stage1WrittenWeight}%를 반영한다.`,
      rule.stage1SelectionMinMultiple === null || rule.stage1SelectionMaxMultiple === null
        ? ""
        : `1단계 합격자는 최종선발인원의 ${rule.stage1SelectionMinMultiple === rule.stage1SelectionMaxMultiple ? rule.stage1SelectionMinMultiple : `${rule.stage1SelectionMinMultiple}~${rule.stage1SelectionMaxMultiple}`}배수를 선발한다.`,
      finalWeights.length ? `최종 단계는 ${finalWeights.join(", ")}를 반영한다.` : "",
      rule.englishToeicMin === null
        ? ""
        : `추가지원자격 공인영어 기준은 ${[["TOEIC", rule.englishToeicMin], ["TEPS", rule.englishTepsMin], ["TOEFL(iBT)", rule.englishToeflIbtMin]].filter(([, score]) => score !== null).map(([name, score]) => `${name} ${score}점`).join(", ")} 이상 중 하나다.${rule.englishScoreValidFrom && rule.englishScoreValidThrough ? ` 인정 응시기간은 ${rule.englishScoreValidFrom}부터 ${rule.englishScoreValidThrough}까지다.` : " 인정 응시기간은 문서의 공인영어 자격 안내를 확인해야 한다."}`,
      rule.notes,
    ].filter(Boolean).join(" ");
    units.push({
      ...base,
      unitKey: `rule:${rule.key}`,
      chunkIndex: 0,
      unitType: "selection_rule",
      scopeType: rule.scopeType,
      scopeValue: rule.scopeValue,
      transferTypes: rule.transferTypes,
      writtenSubjects: rule.writtenSubjects,
      examMinutes: rule.examMinutes,
      questionCount: rule.questionCount,
      examFormat: rule.examFormat || null,
      stage1WrittenWeight: rule.stage1WrittenWeight,
      finalWrittenWeight: rule.finalWrittenWeight,
      finalDocumentWeight: rule.finalDocumentWeight,
      finalInterviewWeight: rule.finalInterviewWeight,
      finalPracticalWeight: rule.finalPracticalWeight,
      stage1SelectionMinMultiple: rule.stage1SelectionMinMultiple,
      stage1SelectionMaxMultiple: rule.stage1SelectionMaxMultiple,
      englishToeicMin: rule.englishToeicMin,
      englishTepsMin: rule.englishTepsMin,
      englishToeflIbtMin: rule.englishToeflIbtMin,
      englishScoreValidFrom: rule.englishScoreValidFrom,
      englishScoreValidThrough: rule.englishScoreValidThrough,
      content: `${prefix}\n${body}`,
      sourcePages: rule.sourcePages,
      metadata: { ruleKey: rule.key, notes: rule.notes, ...rule.metadata },
    });
  }

  for (const event of manifest.scheduleEvents) {
    const prefix = sourcePrefix(document, `${event.sourcePage}페이지`, "편입학 전형일정");
    units.push({
      ...base,
      unitKey: `schedule:${event.key}`,
      chunkIndex: 0,
      unitType: "schedule",
      eventLabel: event.label,
      eventAudience: event.audience,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      startsOn: event.startsOn,
      endsOn: event.endsOn,
      content: `${prefix}\n${event.label}의 대상은 ${event.audience}이며 일정은 ${event.displayText}이다.${event.details ? ` ${event.details}` : ""}`,
      sourcePages: [event.sourcePage],
      metadata: { eventKey: event.key, displayText: event.displayText, details: event.details, ...event.metadata },
    });
  }

  for (const program of manifest.programs) {
    const prefix = sourcePrefix(document, `${program.sourcePage}페이지`, "모집인원");
    const nursing = program.nursingNight === null ? "간호학과(야) 해당 없음" : `간호학과(야) ${program.nursingNight}명`;
    // 캠퍼스가 여럿인 대학(전남대 광주·여수)은 문서 캠퍼스가 '전체'라 모집단위 행의 캠퍼스를 쓴다.
    const campus = program.metadata.campus ?? document.campus;
    const campusLabel = campus && campus !== "전체" ? `${campus}캠퍼스 ` : "";
    // 농어촌·의료인력 같은 특별전형 인원(가천대 간호학과 25명 등)이 일반·학사만 보고 빠지지 않게 같은 문장에 붙인다.
    const specialQuotas = Object.entries(program.metadata.specialQuotas ?? {}).filter(([, count]) => Number(count) > 0);
    const specialText = specialQuotas.length
      ? ` 특별전형 모집인원은 ${specialQuotas.map(([label, count]) => `${label} ${count}명`).join(", ")}이다.`
      : "";
    // 서울대처럼 일반편입을 아예 뽑지 않는 학교는 '일반편입 0명'(올해만 0명)과 구분한다.
    // 인하대처럼 일반편입을 단과대학 계열 단위로 뽑고 학과별로는 '최대 모집 가능 인원'만 있으면, 학과 문장에 계열 인원과 상한을 함께 적는다.
    const generalLabel = program.metadata.generalUnit;
    const generalUnit = generalLabel ? manifest.programs.find((row) => row.major.startsWith(`${generalLabel}(`)) : null;
    const generalMax = Number.isInteger(program.metadata.generalMax) ? `(이 모집단위 최대 ${program.metadata.generalMax}명)` : "";
    const generalText = document.metadata.generalTransferOffered === false
      ? "일반편입 미실시"
      : generalUnit && program.general === 0 && generalUnit.general > 0
        ? `일반편입은 ${generalLabel}로 ${generalUnit.general}명${generalMax}`
        : `일반편입 ${program.general}명`;
    // 경기대 글로벌어문학부처럼 일반편입만 전공별이고 학사·특별전형은 학부 단위로 함께 뽑으면, 전공 문장에 학부 인원을 적는다.
    const sharedLabel = program.metadata.bachelorAndSpecialUnit;
    const sharedUnit = sharedLabel ? manifest.programs.find((row) => row.major.startsWith(`${sharedLabel}(`)) : null;
    const sharedSpecial = Object.entries(sharedUnit?.metadata.specialQuotas ?? {}).filter(([, count]) => Number(count) > 0);
    // 이화여대처럼 계열 단위로 뽑되 모집단위별 상한이 있으면, 계열 인원을 학과 인원으로 오해하지 않게 상한을 함께 적는다.
    // 광운대 컴퓨터정보공학부처럼 상한이 두세 전공 합산이면 그 사실을 덧붙여 전공별 상한으로 읽히지 않게 한다.
    const sharedMax = program.metadata.bachelorMaxShared ? `, ${program.metadata.bachelorMaxShared}` : "";
    const bachelorMax = Number.isInteger(program.metadata.bachelorMax) ? `(이 모집단위 최대 ${program.metadata.bachelorMax}명${sharedMax})` : "";
    // 연세대처럼 단과대학 인원이 '8명 내외'·'1명 이내'로만 정해져 있으면 그 표현을 붙여 정확한 인원으로 읽히지 않게 한다.
    const qualifierOf = (row) => (row?.metadata.bachelorQualifier ? ` ${row.metadata.bachelorQualifier}` : "");
    const bachelorText = sharedUnit && program.bachelor === 0 && sharedUnit.bachelor > 0
      ? `학사편입은 ${sharedLabel}로 ${sharedUnit.bachelor}명${qualifierOf(sharedUnit)}${bachelorMax}`
      : `학사편입 ${program.bachelor}명${program.bachelor > 0 ? qualifierOf(program) : ""}`;
    const sharedSpecialText = sharedSpecial.length
      ? ` 특별전형은 ${sharedLabel}로 모집한다(${sharedSpecial.map(([label, count]) => `${label} ${count}명`).join(", ")}).`
      : "";
    // 고려대 경영대학·간호대학처럼 대학 단위로 뽑으면 대학명과 모집단위명이 같으므로 한 번만 쓴다.
    const unitName = program.college === program.major ? program.major : `${program.college} ${program.major}`;
    units.push({
      ...base,
      unitKey: `program:${program.college}:${program.major}`,
      chunkIndex: 0,
      unitType: "program",
      college: program.college,
      category: program.category,
      major: program.major,
      generalCount: program.general,
      bachelorCount: program.bachelor,
      nursingNightCount: program.nursingNight,
      content: `${prefix}\n${document.university} ${campusLabel}${unitName}(${program.category})의 모집인원은 ${generalText}, ${bachelorText}, ${nursing}이다.${specialText}${sharedSpecialText}`,
      sourcePages: [program.sourcePage],
      metadata: { ...program.metadata },
    });
  }

  return units;
}

async function verifySourcePdf(pdfFilename, document) {
  if (!pdfFilename) return null;
  const buffer = await readFile(pdfFilename);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (sha256 !== document.sha256) {
    fail(`PDF SHA-256 불일치: manifest=${document.sha256}, actual=${sha256}`);
  }
  if (document.fileSizeBytes !== null && buffer.length !== document.fileSizeBytes) {
    fail(`PDF 크기 불일치: manifest=${document.fileSizeBytes}, actual=${buffer.length}`);
  }
  return { sha256, size: buffer.length };
}

async function createEmbeddings(inputs) {
  const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
  const model = String(process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small").trim();
  if (!apiKey) fail("OPENAI_API_KEY가 설정되어 있지 않습니다.");

  const vectors = [];
  for (let start = 0; start < inputs.length; start += EMBEDDING_BATCH_SIZE) {
    const batch = inputs.slice(start, start + EMBEDDING_BATCH_SIZE);
    const response = await fetch(EMBEDDING_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        input: batch,
        ...(model.startsWith("text-embedding-3") ? { dimensions: EMBEDDING_DIMENSIONS } : {}),
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) fail(payload?.error?.message || `임베딩 생성 실패: HTTP ${response.status}`);
    const batchVectors = Array.isArray(payload?.data)
      ? payload.data.map((row) => (Array.isArray(row?.embedding) ? row.embedding : []))
      : [];
    if (batchVectors.length !== batch.length || batchVectors.some((vector) => vector.length !== EMBEDDING_DIMENSIONS)) {
      fail(`임베딩 차원 불일치: expected=${EMBEDDING_DIMENSIONS}, actual=${batchVectors[0]?.length ?? 0}`);
    }
    vectors.push(...batchVectors);
  }
  return { model, vectors };
}

function createSupabaseAdmin() {
  const url = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !serviceKey) fail("SUPABASE_URL과 SUPABASE_SERVICE_ROLE_KEY가 필요합니다.");
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

async function syncManifest(manifest, units, embeddingResult) {
  const admin = createSupabaseAdmin();
  const { document } = manifest;
  if (units.length !== embeddingResult.vectors.length) fail("지식 단위와 임베딩 수가 일치하지 않습니다.");

  const { data: existingDocument, error: existingError } = await admin
    .from("ai_source_documents")
    .select("id")
    .eq("sha256", document.sha256)
    .maybeSingle();
  if (existingError) fail(`ai_source_documents 조회 실패: ${existingError.message}`);

  const documentId = existingDocument?.id ?? randomUUID();
  const { data: previousActive, error: previousError } = await admin
    .from("ai_source_documents")
    .select("id,sha256,document_type,metadata")
    .eq("exam_slug", document.examSlug)
    .eq("university", document.university)
    .eq("campus", document.campus)
    .eq("admission_year", document.admissionYear)
    .eq("lifecycle_status", "active")
    .neq("id", documentId);
  if (previousError) fail(`이전 활성 문서 조회 실패: ${previousError.message}`);
  const incomingFinal = isFinalDocument({ document_type: document.documentType });
  assertNoDocumentDowngrade(document.documentType, previousActive ?? []);

  const { error: documentError } = await admin.from("ai_source_documents").upsert(
    {
      id: documentId,
      exam_slug: document.examSlug,
      university: document.university,
      campus: document.campus,
      admission_year: document.admissionYear,
      document_type: document.documentType,
      title: document.title,
      source_file: document.sourceFile,
      source_url: document.sourceUrl,
      sha256: document.sha256,
      file_size_bytes: document.fileSizeBytes,
      page_count: document.pageCount,
      review_status: document.reviewStatus,
      lifecycle_status: "archived",
      metadata: document.metadata,
      verified_at: document.verifiedAt,
    },
    { onConflict: "sha256" }
  );
  if (documentError) fail(`ai_source_documents upsert 실패: ${documentError.message}`);

  const unitRows = units.map((unit, index) => ({
    document_id: documentId,
    unit_key: unit.unitKey,
    chunk_index: unit.chunkIndex,
    unit_type: unit.unitType,
    university: unit.university,
    campus: unit.campus,
    admission_year: unit.admissionYear,
    college: unit.college ?? null,
    category: unit.category ?? null,
    major: unit.major ?? null,
    scope_type: unit.scopeType ?? null,
    scope_value: unit.scopeValue ?? null,
    transfer_types: unit.transferTypes ?? [],
    written_subjects: unit.writtenSubjects ?? [],
    general_count: unit.generalCount ?? null,
    bachelor_count: unit.bachelorCount ?? null,
    nursing_night_count: unit.nursingNightCount ?? null,
    exam_minutes: unit.examMinutes ?? null,
    question_count: unit.questionCount ?? null,
    exam_format: unit.examFormat ?? null,
    stage1_written_weight: unit.stage1WrittenWeight ?? null,
    final_written_weight: unit.finalWrittenWeight ?? null,
    final_document_weight: unit.finalDocumentWeight ?? null,
    final_interview_weight: unit.finalInterviewWeight ?? null,
    final_practical_weight: unit.finalPracticalWeight ?? null,
    stage1_selection_min_multiple: unit.stage1SelectionMinMultiple ?? null,
    stage1_selection_max_multiple: unit.stage1SelectionMaxMultiple ?? null,
    english_toeic_min: unit.englishToeicMin ?? null,
    english_teps_min: unit.englishTepsMin ?? null,
    english_toefl_ibt_min: unit.englishToeflIbtMin ?? null,
    english_score_valid_from: unit.englishScoreValidFrom ?? null,
    english_score_valid_through: unit.englishScoreValidThrough ?? null,
    event_label: unit.eventLabel ?? null,
    event_audience: unit.eventAudience ?? null,
    starts_on: unit.startsOn ?? null,
    ends_on: unit.endsOn ?? null,
    starts_at: unit.startsAt ?? null,
    ends_at: unit.endsAt ?? null,
    content: unit.content,
    source_pages: unit.sourcePages,
    metadata: unit.metadata,
    embedding: embeddingResult.vectors[index],
  }));

  for (let start = 0; start < unitRows.length; start += DATABASE_UPSERT_BATCH_SIZE) {
    const batch = unitRows.slice(start, start + DATABASE_UPSERT_BATCH_SIZE);
    const batchNumber = Math.floor(start / DATABASE_UPSERT_BATCH_SIZE) + 1;
    const { error: unitError } = await withRetry(`transfer_knowledge_units ${batchNumber}번 배치`, () =>
      admin.from("transfer_knowledge_units").upsert(batch, {
        onConflict: "document_id,unit_key,chunk_index",
      })
    );
    if (unitError) {
      fail(`transfer_knowledge_units ${batchNumber}번 배치 upsert 실패: ${unitError.message}`);
    }
  }

  const { data: existingUnits, error: existingUnitError } = await admin
    .from("transfer_knowledge_units")
    .select("id,unit_key,chunk_index")
    .eq("document_id", documentId);
  if (existingUnitError) fail(`transfer_knowledge_units 기존 행 조회 실패: ${existingUnitError.message}`);
  const activeKeys = new Set(units.map((unit) => `${unit.unitKey}|${unit.chunkIndex}`));
  const staleUnitIds = (existingUnits ?? [])
    .filter((row) => !activeKeys.has(`${row.unit_key}|${row.chunk_index}`))
    .map((row) => row.id);
  if (staleUnitIds.length) {
    const { error: staleError } = await admin.from("transfer_knowledge_units").delete().in("id", staleUnitIds);
    if (staleError) fail(`stale 지식 단위 정리 실패: ${staleError.message}`);
  }

  const { error: activateError } = await admin
    .from("ai_source_documents")
    .update({ lifecycle_status: "active" })
    .eq("id", documentId);
  if (activateError) fail(`문서 활성화 실패: ${activateError.message}`);

  const supersededIds = selectSupersededDocuments(document, previousActive ?? []).map((row) => row.id);
  if (supersededIds.length) {
    const { error: supersedeError } = await admin
      .from("ai_source_documents")
      .update({ lifecycle_status: "superseded" })
      .in("id", supersededIds);
    if (supersedeError) fail(`이전 문서 superseded 처리 실패: ${supersedeError.message}`);
  }

  // 새 최종 요강의 임베딩 적재·활성화가 성공한 이후에만 해당 범위의 기본계획을 삭제한다.
  // 원본 PDF와 로컬 manifest는 남으며 재적재로 복원할 수 있다.
  let removedBasicPlans = 0;
  if (incomingFinal) {
    const { data: obsolete, error: lookupError } = await admin.from("ai_source_documents")
      .select("id,document_type,metadata")
      .eq("exam_slug", document.examSlug).eq("university", document.university)
      .eq("campus", document.campus).eq("admission_year", document.admissionYear)
      .neq("id", documentId);
    if (lookupError) fail(`기본계획 정리 조회 실패: ${lookupError.message}`);
    const ids = (obsolete ?? []).filter(isPreliminaryDocument).map((row) => row.id);
    if (ids.length) {
      const { error: cleanupError } = await admin.from("ai_source_documents").delete().in("id", ids);
      if (cleanupError) fail(`기본계획 정리 실패(새 모집요강은 활성): ${cleanupError.message}`);
      removedBasicPlans = ids.length;
    }
  }

  return {
    documentId,
    units: unitRows.length,
    staleUnits: staleUnitIds.length,
    supersededDocuments: supersededIds.length,
    removedBasicPlans,
  };
}

function parseArgs(args) {
  const commit = args.includes("--commit");
  const pdfIndex = args.indexOf("--pdf");
  const pdfArg = pdfIndex >= 0 ? args[pdfIndex + 1] : null;
  if (pdfIndex >= 0 && (!pdfArg || pdfArg.startsWith("--"))) fail("--pdf 뒤에 원본 PDF 경로가 필요합니다.");
  const valueArgs = new Set(pdfIndex >= 0 ? [pdfIndex + 1] : []);
  const manifestArg = args.find((arg, index) => !arg.startsWith("--") && !valueArgs.has(index));
  return { commit, pdfArg, manifestArg };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    usage();
    return;
  }
  const { commit, pdfArg, manifestArg } = parseArgs(args);
  if (!manifestArg) {
    usage();
    process.exit(1);
  }

  const manifestFilename = path.resolve(process.cwd(), manifestArg);
  const raw = await readFile(manifestFilename, "utf8");
  const manifest = parseManifest(raw, manifestFilename);
  const pdfFilename = pdfArg ? path.resolve(process.cwd(), pdfArg) : null;
  const pdfVerification = await verifySourcePdf(pdfFilename, manifest.document);
  const units = buildTransferKnowledgeUnits(manifest);
  const unitTexts = units.map((unit) => unit.content);

  console.log("Transfer manifest validation");
  console.log(`- document: ${manifest.document.title}`);
  console.log(`- university/campus: ${manifest.document.university} / ${manifest.document.campus}`);
  console.log(`- admissionYear: ${manifest.document.admissionYear}`);
  console.log(`- sha256: ${manifest.document.sha256}`);
  console.log(`- sourcePdfVerified: ${pdfVerification ? "yes" : "not requested"}`);
  console.log(`- sections: ${manifest.sections.length}`);
  console.log(`- programs: ${manifest.actual.programRows}`);
  console.log(`- recruitment totals: general=${manifest.actual.generalTotal}, bachelor=${manifest.actual.bachelorTotal}, nursingNight=${manifest.actual.nursingNightTotal}`);
  console.log(`- selectionRules: ${manifest.actual.selectionRuleRows}`);
  console.log(`- scheduleEvents: ${manifest.actual.scheduleRows}`);
  console.log(`- knowledge units: ${units.length}`);
  console.log(`  - sections: ${units.filter((unit) => unit.unitType === "section").length}`);
  console.log(`  - selection rules: ${units.filter((unit) => unit.unitType === "selection_rule").length}`);
  console.log(`  - schedules: ${units.filter((unit) => unit.unitType === "schedule").length}`);
  console.log(`  - programs: ${units.filter((unit) => unit.unitType === "program").length}`);

  if (!commit) {
    console.log("\nDRY RUN: DB와 임베딩 API를 호출하지 않았습니다. --commit으로 실제 적재합니다.");
    return;
  }

  const embeddingResult = await createEmbeddings(unitTexts);
  const result = await syncManifest(manifest, units, embeddingResult);
  console.log("\nTransfer manifest ingestion complete");
  console.log(`- documentId: ${result.documentId}`);
  console.log(`- embeddingModel: ${embeddingResult.model}`);
  console.log(`- knowledgeUnits: ${result.units}`);
  console.log(`- staleUnitsRemoved: ${result.staleUnits}`);
  console.log(`- supersededDocuments: ${result.supersededDocuments}`);
  console.log(`- removedBasicPlans: ${result.removedBasicPlans}`);
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main().catch((error) => {
    console.error("Transfer manifest ingestion failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
