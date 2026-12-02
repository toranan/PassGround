import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseManifest, buildTransferKnowledgeUnits, assertNoDocumentDowngrade, isPreliminaryDocument, selectSupersededDocuments } from "./ingest-transfer-manifest.mjs";
import { buildScheduleRows } from "./sync-transfer-schedules.mjs";

test("최종 요강에서 기본계획으로 역행하지 않는다", () => {
  const final = { document_type: "최종 모집요강" };
  assert.throws(() => assertNoDocumentDowngrade("전형 기본계획", [final]), /되돌릴 수 없습니다/);
  assert.doesNotThrow(() => assertNoDocumentDowngrade("최종 모집요강", [final]));
  assert.doesNotThrow(() => assertNoDocumentDowngrade("전형 기본계획", []));
  assert.equal(isPreliminaryDocument(final), false);
  assert.equal(isPreliminaryDocument({ document_type: "전형 기본계획" }), true);
  assert.equal(isPreliminaryDocument({ document_type: "모집 주요사항(안)" }), true);
  assert.equal(isPreliminaryDocument({ document_type: "필기고사 과목·출제범위(안)", metadata: { publicationStage: "written_subject_announcement_draft" } }), true);
});

for (const [slug, count] of [["yonsei", 23], ["incheon", 16], ["gnu", 22]]) {
  test(`${slug}: 원문 출처·미공개 정원·구조화 단위 검증`, async () => {
    const path = new URL(`../../docs/knowledge-extractions/2027-${slug}-transfer-basic-plan.verified.json`, import.meta.url);
    const manifest = parseManifest(await readFile(path, "utf8"), path.pathname);
    assert.equal(manifest.document.admissionYear, 2027);
    assert.equal(manifest.document.metadata.publicationStage, "basic_plan");
    assert.equal(manifest.document.metadata.factAvailability.recruitmentQuota, "deferred");
    assert.equal(manifest.programs.length, 0);
    const units = buildTransferKnowledgeUnits(manifest);
    assert.equal(units.length, count);
    assert.ok(units.every((row) => row.sourcePages.length > 0));
    assert.ok(units.every((row) => !row.content.includes("null")));
    if (slug === "yonsei") {
      assert.deepEqual(manifest.selectionRules.find((row) => row.scopeValue === "간호학과").writtenSubjects, ["사회논술"]);
    }
    if (slug === "incheon") {
      assert.ok(manifest.selectionRules.every((row) => row.writtenSubjects.length === 0));
      assert.match(units.find((row) => row.unitKey === "rule:normal").content, /공인어학 60%/);
    }
    if (slug === "gnu") {
      const vet = manifest.selectionRules.find((row) => row.scopeValue === "수의학과");
      assert.equal(vet.stage1WrittenWeight, null);
      assert.match(vet.notes, /총70점/);
      assert.match(units.find((row) => row.unitKey === "rule:health-0").content, /전공이수능력 15%/);
    }
  });
}

test("필기 과목 미공개 전형을 필기 없음으로 쓰지 않는다", async () => {
  const path = new URL("../../docs/knowledge-extractions/2027-jnu-transfer-basic-plan.verified.json", import.meta.url);
  const manifest = parseManifest(await readFile(path, "utf8"), path.pathname);
  const rule = buildTransferKnowledgeUnits(manifest).find((row) => row.unitKey === "rule:written-veterinary");
  assert.match(rule.content, /필기시험 과목은 미공개\(필기 실시\)이다/);
});

test("부속 문서와 본문 기본계획은 서로 대체하지 않고 최종 요강은 모두 대체한다", () => {
  const main = { id: "main", document_type: "전형 기본계획", metadata: {} };
  const supplement = { id: "sup", document_type: "전공필기고사 시험과목 안내", metadata: { supplementOf: { sha256: "x" } } };
  const ids = (incoming) => selectSupersededDocuments(incoming, [main, supplement]).map((row) => row.id);
  assert.deepEqual(ids({ documentType: "전공필기고사 시험과목 안내", metadata: { supplementOf: { sha256: "x" } } }), ["sup"]);
  assert.deepEqual(ids({ documentType: "전형 기본계획", metadata: {} }), ["main"]);
  assert.deepEqual(ids({ documentType: "최종 모집요강", metadata: {} }), ["main", "sup"]);
});

test("최종 요강: 정원 합계·캠퍼스 표기·필기 없는 전형 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const jnu = await load("2027-jnu-transfer-final.verified.json");
  assert.equal(jnu.document.documentType, "최종 모집요강");
  assert.deepEqual([jnu.actual.generalTotal, jnu.actual.bachelorTotal], [647, 83]);
  const jnuUnits = buildTransferKnowledgeUnits(jnu);
  assert.ok(jnuUnits.every((row) => !row.content.includes("전체캠퍼스") && !row.content.includes("null")));
  assert.match(jnuUnits.find((row) => row.unitKey === "program:공학대학:산업기술융합공학과(야간)").content, /여수캠퍼스 공학대학/);
  assert.match(jnuUnits.find((row) => row.unitKey === "rule:single-yeosu-gpa-interview").content, /일괄합산\. 최종 단계는/);

  const unist = await load("2027-unist-general-transfer-final.verified.json");
  assert.equal(unist.actual.generalTotal, 73);
  assert.match(buildTransferKnowledgeUnits(unist).find((row) => row.unitType === "program").content, /^.*\n울산과학기술원 울산캠퍼스 /);

  // 가천대: 일반·학사 외 특별전형 인원도 학과 문장에 들어가야 간호학과를 5명으로만 답하지 않는다.
  const gachon = await load("2027-gachon-transfer-final.verified.json");
  assert.deepEqual([gachon.actual.generalTotal, gachon.actual.bachelorTotal], [442, 81]);
  const gachonUnits = buildTransferKnowledgeUnits(gachon);
  const nursing = gachonUnits.find((row) => row.unitKey === "program:간호대학:간호학과").content;
  assert.match(nursing, /가천대학교 메디컬캠퍼스 간호대학 간호학과/);
  assert.match(nursing, /일반편입 5명, 학사편입 0명/);
  assert.match(nursing, /특별전형 모집인원은 농어촌 1명, 재외국민 및 외국인 1명, 의료인력 및 유치원교사\(전문학사학위 소지자, 4학년\) 25명이다\.$/);
  assert.doesNotMatch(gachonUnits.find((row) => row.unitKey === "program:경영대학:관광경영학과").content, /특별전형|캠퍼스/);
  const special = (major) => gachon.programs.find((row) => row.major === major).metadata.specialQuotas ?? {};
  const totalOf = (label) => gachon.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);
  assert.deepEqual(
    ["농어촌", "특성화고교", "재외국민 및 외국인", "의료인력 및 유치원교사(전문학사학위 소지자, 4학년)"].map(totalOf),
    [11, 3, 12, 42]
  );
  assert.deepEqual(special("유아교육학과"), { "의료인력 및 유치원교사(전문학사학위 소지자, 4학년)": 5 });
  // 기본계획 대비 변경: 식품생명공학과는 영어, 우선선발은 50:50
  const ruleScope = (key) => gachon.selectionRules.find((row) => row.key === key).scopeValue.split(", ");
  assert.ok(ruleScope("general-english").includes("식품생명공학과"));
  assert.ok(!ruleScope("general-math").includes("식품생명공학과"));
  assert.match(gachonUnits.find((row) => row.unitKey === "rule:priority-general").content, /서류 50%, 면접 50%/);
  assert.match(gachonUnits.find((row) => row.unitKey === "rule:general-math").content, /필기시험 시간은 60분이고 객관식 25문항이다/);
});

test("최종 요강(2026-11-25 공개분): 정원 합계·특별전형·전형 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;

  const kau = await load("2027-kau-transfer-final.verified.json");
  assert.deepEqual([kau.actual.generalTotal, kau.actual.bachelorTotal], [87, 16]);
  const kauUnits = buildTransferKnowledgeUnits(kau);
  assert.match(unitOf(kauUnits, "rule:written-english-math"), /필기시험 시간은 100분이고 영어 객관식 4지선다형 20문항과 수학 객관식 4지선다형 20문항/);
  assert.match(unitOf(kauUnits, "program:항공·경영대학:항공교통·물류·경영·항공경영 전공(단과대학 단위 모집)"), /특별전형 모집인원은 농어촌 1명, 재외국민 2명이다\.$/);

  // 건국대: 우선선발은 자격실적 70%가 문장에 들어가야 하고, 필기 공지로 먼저 넣은 달력 행(필기고사)을 같은 이름으로 대체한다.
  const konkuk = await load("2027-konkuk-transfer-final.verified.json");
  assert.equal(konkuk.document.campus, "서울");
  assert.deepEqual([konkuk.actual.generalTotal, konkuk.actual.bachelorTotal], [332, 60]);
  const konkukUnits = buildTransferKnowledgeUnits(konkuk);
  assert.match(unitOf(konkukUnits, "program:공과대학:산업경영융합학부"), /특별전형 모집인원은 특성화고졸재직자 10명이다\.$/);
  assert.match(unitOf(konkukUnits, "rule:general-natural"), /영어 20문항\(40점\)과 수학 20문항\(60점\)/);
  assert.match(unitOf(konkukUnits, "rule:general-natural"), /최종선발인원의 7배수를 선발한다/);
  assert.match(unitOf(konkukUnits, "rule:priority-business"), /최종 단계는 서류 30%, 자격실적 70%를 반영한다/);
  assert.match(unitOf(konkukUnits, "rule:priority-business"), /^\[출처: 2027학년도 건국대학교 편입학 모집요강 \//);
  const notice = JSON.parse(await readFile(new URL("../../docs/knowledge-extractions/2027-konkuk-transfer-written-exam.schedule.json", import.meta.url), "utf8"));
  assert.ok(konkuk.scheduleEvents.some((event) => event.label === notice.scheduleEvents[0].label && event.startsOn === notice.scheduleEvents[0].startsOn));

  // 숙명여대: 기본계획의 일정 이름을 그대로 써야 달력의 (예정) 행이 교체된다.
  const sookmyung = await load("2027-sookmyung-transfer-final.verified.json");
  assert.deepEqual([sookmyung.actual.generalTotal, sookmyung.actual.bachelorTotal], [98, 37]);
  const smUnits = buildTransferKnowledgeUnits(sookmyung);
  assert.match(unitOf(smUnits, "program:경상대학:경영학부"), /일반편입 3명, 학사편입 4명.*특별전형 모집인원은 재외국민 1명, 특성화고졸재직자 1명이다\.$/);
  const smSpecial = (label) => sookmyung.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);
  assert.deepEqual(["재외국민", "농어촌학생", "특성화고교출신자", "특성화고졸재직자", "사회배려"].map(smSpecial), [2, 6, 1, 6, 3]);
  assert.match(unitOf(smUnits, "rule:pharmacy-general"), /100분이고 영어 33문항, 수학 22문항/);
  assert.doesNotMatch(unitOf(smUnits, "rule:pharmacy-general"), /면접 0%|실기 0%/);
  const smBasic = await load("2027-sookmyung-transfer-basic-plan.verified.json");
  assert.ok(smBasic.scheduleEvents.every((event) => sookmyung.scheduleEvents.some((row) => row.label === event.label)));

  // 서울대: 학사편입만 뽑으므로 '일반편입 0명'이 아니라 '미실시'로 쓴다.
  const snu = await load("2027-snu-transfer-final.verified.json");
  assert.deepEqual([snu.actual.generalTotal, snu.actual.bachelorTotal], [0, 54]);
  const snuUnits = buildTransferKnowledgeUnits(snu);
  assert.match(unitOf(snuUnits, "program:간호대학:간호학과"), /서울대학교 연건캠퍼스 간호대학 간호학과\(자연\)의 모집인원은 일반편입 미실시, 학사편입 4명/);
  assert.equal(snu.programs.find((row) => row.college === "첨단융합학부").bachelor, 4);
  assert.match(unitOf(snuUnits, "rule:business"), /1단계는 필기시험 50%를 반영한다\. 최종 단계는 필기 33\.33%, 면접 16\.67%, 전적대학 16\.67%, 공인어학 33\.33%/);

  // 경기대: 수원·서울 캠퍼스, 학부 단위로 뽑는 학사·특별전형 인원을 전공 문장에도 적는다.
  const kyonggi = await load("2027-kyonggi-transfer-final.verified.json");
  assert.deepEqual([kyonggi.actual.generalTotal, kyonggi.actual.bachelorTotal], [360, 57]);
  const kTotal = (label) => kyonggi.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);
  assert.deepEqual(["농어촌학생", "기초생활수급자등선발", "특성화고졸업자", "재외국민"].map(kTotal), [13, 9, 6, 2]);
  assert.equal(kyonggi.programs.filter((row) => row.metadata.campus === "서울").reduce((sum, row) => sum + row.general, 0), 8);
  const kUnits = buildTransferKnowledgeUnits(kyonggi);
  assert.match(unitOf(kUnits, "program:관광문화대학:실용음악학과"), /경기대학교 서울캠퍼스 관광문화대학 실용음악학과\(예체능\).*재외국민 1명이다\.$/);
  assert.match(unitOf(kUnits, "rule:natural-english-math"), /필기시험 시간은 100분이고 영어 25문항\(50점\)과 수학 20문항\(50점\)/);
  assert.match(unitOf(kUnits, "program:인문대학:글로벌어문학부 독어독문전공"), /일반편입 1명, 학사편입은 글로벌어문학부 학부 단위로 4명,.*특별전형은 글로벌어문학부 학부 단위로 모집한다\(농어촌학생 1명\)\.$/);
  assert.match(unitOf(kUnits, "program:예술체육대학:디자인비즈학부 시각정보디자인전공"), /일반편입 2명, 학사편입 0명,.*특별전형은 디자인비즈학부 학부 단위로 모집한다\(특성화고졸업자 1명\)\.$/);

  for (const units of [kauUnits, konkukUnits, smUnits, snuUnits, kUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-11-26 국민대): 정원 합계·특별전형·단계별 문장", async () => {
  const path = new URL("../../docs/knowledge-extractions/2027-kookmin-transfer-final.verified.json", import.meta.url);
  const kookmin = parseManifest(await readFile(path, "utf8"), path.pathname);
  assert.deepEqual([kookmin.actual.generalTotal, kookmin.actual.bachelorTotal], [178, 57]);
  const special = (label) => kookmin.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);
  assert.deepEqual(["농어촌", "기회균형", "특성화고 등을 졸업한 재직자"].map(special), [13, 4, 18]);

  const units = buildTransferKnowledgeUnits(kookmin);
  const unitOf = (key) => units.find((row) => row.unitKey === key).content;
  assert.match(unitOf("program:자동차모빌리티대학:자동차공학과"), /일반편입 6명, 학사편입 2명.*특별전형 모집인원은 농어촌 1명, 기회균형 3명이다\.$/);
  assert.match(unitOf("rule:general-humanities"), /1단계는 필기시험 100%를 반영한다\. 최종 단계는 필기 70%, 전적대학 30%를 반영한다\./);
  assert.match(unitOf("rule:general-natural"), /일반편입은 모집인원의 10배수, 학사편입은 15배수/);
  assert.match(unitOf("rule:interview-portfolio"), /최종 단계는 면접 70%, 전적대학 30%를 반영한다/);
  assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
});

test("최종 요강(2026-11-26 이화여대·용인대·강남대): 계열 단위 학사·특별전형·비필기 전형 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;
  const specialTotal = (manifest, label) => manifest.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);

  // 이화여대: 학사편입은 계열 단위로 뽑되 모집단위별 상한이 있어 둘 다 적는다.
  const ewha = await load("2027-ewha-transfer-final.verified.json");
  assert.deepEqual([ewha.actual.generalTotal, ewha.actual.bachelorTotal], [199, 63]);
  const ewhaUnits = buildTransferKnowledgeUnits(ewha);
  assert.match(unitOf(ewhaUnits, "program:인문과학대학:국어국문학과"), /일반편입 3명, 학사편입은 인문계열 단위로 36명\(이 모집단위 최대 2명\)/);
  assert.match(unitOf(ewhaUnits, "rule:english"), /1단계 합격자는 최종선발인원의 7배수를 선발한다\. 최종 단계는 필기 60%, 서류 40%를 반영한다\./);
  assert.match(unitOf(ewhaUnits, "rule:pharmacy"), /최종 단계는 서류 40%, 전적대학 40%, 공인어학 20%를 반영한다/);

  // 용인대: 필기 없이 TOEIC·면접·실기·단증으로 뽑고, 의료인력은 4학년 특별전형이다.
  const yongin = await load("2027-yongin-transfer-final.verified.json");
  assert.deepEqual([yongin.actual.generalTotal, yongin.actual.bachelorTotal], [287, 25]);
  assert.deepEqual(["농어촌학생", "특성화고교출신자", "의료인력(4학년)"].map((label) => specialTotal(yongin, label)), [9, 8, 3]);
  const yonginUnits = buildTransferKnowledgeUnits(yongin);
  assert.match(unitOf(yonginUnits, "program:AI바이오융합대학:물리치료학과"), /일반편입 5명, 학사편입 1명.*특별전형 모집인원은 농어촌학생 1명, 의료인력\(4학년\) 3명이다\.$/);
  assert.match(unitOf(yonginUnits, "program:무도대학:무도학과 검도전공"), /일반편입 2명, 학사편입은 무도학과 학과 단위로 2명/);
  assert.match(unitOf(yonginUnits, "rule:dan-interview"), /최종 단계는 단증 20%, 면접 40%, 전적대학 40%를 반영한다/);

  // 강남대: 필기 없이 전적대학 성적 위주로 뽑는다.
  const kangnam = await load("2027-kangnam-transfer-final.verified.json");
  assert.deepEqual([kangnam.actual.generalTotal, kangnam.actual.bachelorTotal], [338, 29]);
  assert.deepEqual(["특성화고교졸업자", "기초생활수급자 및 차상위계층", "장애인 등 대상자"].map((label) => specialTotal(kangnam, label)), [8, 6, 1]);
  const kangnamUnits = buildTransferKnowledgeUnits(kangnam);
  assert.match(unitOf(kangnamUnits, "rule:document-only"), /필기시험 과목은 없음이다\..*최종 단계는 전적대학 100%를 반영한다/);
  assert.match(unitOf(kangnamUnits, "rule:music-practical"), /최종 단계는 실기 80%, 전적대학 20%를 반영한다/);

  for (const units of [ewhaUnits, yonginUnits, kangnamUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-11-27 연세대·고려대): 단과대학 단위 학사 인원·출제범위 이월·대학 단위 모집단위 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;

  // 연세대: 학사편입은 단과대학 단위로 'N명 내외'만 정해져 있어 그 표현과 모집단위 상한을 함께 적는다.
  const yonsei = await load("2027-yonsei-transfer-final.verified.json");
  assert.deepEqual([yonsei.actual.generalTotal, yonsei.actual.bachelorTotal], [338, 70]);
  const yonseiUnits = buildTransferKnowledgeUnits(yonsei);
  assert.match(unitOf(yonseiUnits, "program:문과대학:국어국문학과"), /일반편입 4명, 학사편입은 문과대학 단위로 8명 내외\(이 모집단위 최대 1명\)/);
  assert.match(unitOf(yonseiUnits, "program:간호대학:간호학과"), /학사편입은 간호대학 단위로 2명 내외\(이 모집단위 최대 21명\)/);
  assert.match(unitOf(yonseiUnits, "rule:economics"), /경제수학 50%, 통계학 50%\. 1단계는 필기시험 100%를 반영한다\. 1단계 합격자는 최종선발인원의 3배수를 선발한다\. 최종 단계는 필기 60%, 서류 40%를 반영한다\./);
  assert.match(unitOf(yonseiUnits, "rule:english-essay"), /TOEIC 800점, TEPS 309점, TOEFL\(iBT\) 91점 이상 중 하나다/);
  assert.match(unitOf(yonseiUnits, "rule:music"), /최종 단계는 실기 40%, 전적대학 60%를 반영한다/);
  assert.match(unitOf(yonseiUnits, "rule:military"), /최종 단계는 서류 20%, 면접 20%, 전적대학 40%, 공인어학 20%를 반영한다/);

  // 고려대: 일반편입은 첨단학과만, 대학 단위 모집단위는 이름을 한 번만 쓰고, 최종 요강에 없는 출제범위는 6월 안에서 옮겨 적는다.
  const korea = await load("2027-korea-transfer-final.verified.json");
  assert.deepEqual([korea.actual.generalTotal, korea.actual.bachelorTotal], [16, 76]);
  const koreaUnits = buildTransferKnowledgeUnits(korea);
  assert.match(unitOf(koreaUnits, "program:정보대학:인공지능학과"), /정보대학 인공지능학과\(자연\)의 모집인원은 일반편입 9명, 학사편입 0명/);
  assert.match(unitOf(koreaUnits, "program:경영대학:경영대학"), /서울캠퍼스 경영대학\(인문\)의 모집인원은 일반편입 0명, 학사편입 12명/);
  assert.match(unitOf(koreaUnits, "rule:general-essay"), /학사편입의 필기시험 과목은 일반논술이다\..*최종 단계는 필기 60%, 면접 40%를 반영한다\./);
  assert.match(unitOf(koreaUnits, "rule:math-information"), /수학 출제범위는 2026\. 6\. 26\. 입학처 공개 출제범위\(안\) 기준/);
  assert.ok(koreaUnits.some((row) => row.unitKey === "section:scope-math" && /최종 모집요강에는 출제범위가 실려 있지 않아/.test(row.content)));

  for (const units of [yonseiUnits, koreaUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-11-29 충북대·수원대): 학과별 학사 상한·공인영어 1단계·영어 단일 전형 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;
  const specialTotal = (manifest, label) => manifest.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);

  // 충북대: 학과별 학사 인원은 '최대모집인원'이라 '이내'를 붙이고, 자체 필기 없이 공인영어로 1단계를 뽑는다.
  const chungbuk = await load("2027-chungbuk-transfer-final.verified.json");
  assert.deepEqual([chungbuk.actual.generalTotal, chungbuk.actual.bachelorTotal], [170, 63]);
  assert.deepEqual(["전문대연계", "농어촌", "기초생활수급자·차상위계층", "특성화고졸"].map((label) => specialTotal(chungbuk, label)), [48, 1, 2, 5]);
  const chungbukUnits = buildTransferKnowledgeUnits(chungbuk);
  assert.match(unitOf(chungbukUnits, "program:공과대학:기계공학부"), /일반편입 3명, 학사편입 2명 이내,.*특별전형 모집인원은 전문대연계 6명, 기초생활수급자·차상위계층 1명, 특성화고졸 1명이다\.$/);
  assert.match(unitOf(chungbukUnits, "rule:general-interview"), /최종 단계는 면접 40%, 공인어학 60%를 반영한다\./);
  assert.match(unitOf(chungbukUnits, "rule:veterinary"), /필기시험 과목은 수의학입문이다\. 필기시험 시간은 120분.*최종 단계는 필기 20%, 면접 20%, 공인어학 60%를 반영한다\./);
  assert.match(unitOf(chungbukUnits, "rule:physical-education"), /최종 단계는 면접 10%, 실기 30%, 공인어학 60%를 반영한다\./);

  // 수원대: 단계 없이 영어고사 100%(음악·디지털콘텐츠 포함), 체육·미술·영상은 실기 100%로 뽑는다.
  const suwon = await load("2027-suwon-transfer-final.verified.json");
  assert.deepEqual([suwon.actual.generalTotal, suwon.actual.bachelorTotal], [449, 42]);
  assert.deepEqual(["농어촌학생", "특성화고졸업자"].map((label) => specialTotal(suwon, label)), [16, 7]);
  const suwonUnits = buildTransferKnowledgeUnits(suwon);
  assert.match(unitOf(suwonUnits, "program:경영공학대학:경영학부 경영"), /일반편입 11명, 학사편입 2명,.*특별전형 모집인원은 농어촌학생 1명이다\.$/);
  assert.match(unitOf(suwonUnits, "rule:english"), /필기시험 과목은 영어이다\. 필기시험 시간은 60분.*최종 단계는 필기 100%를 반영한다\./);
  assert.match(unitOf(suwonUnits, "rule:sports-practical"), /최종 단계는 실기 100%를 반영한다\. 학사편입은 체육학만 뽑는다\./);
  assert.match(unitOf(suwonUnits, "rule:commission"), /최종 단계는 서류 100%를 반영한다\./);

  for (const units of [chungbukUnits, suwonUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-11-30 인하대·연세대 미래): 계열 단위 일반편입 상한·캠퍼스 구분 문장", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;
  const specialTotal = (manifest, label) => manifest.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);

  // 인하대: 일반편입은 단과대학 계열 단위 인원 안에서 학과별 '최대 모집 가능 인원'까지만 뽑으므로 학과 문장에 둘 다 적는다.
  const inha = await load("2027-inha-transfer-final.verified.json");
  assert.deepEqual([inha.actual.generalTotal, inha.actual.bachelorTotal], [72, 70]);
  assert.deepEqual(["농어촌학생", "특성화고교졸업자", "특성화고 등을 졸업한 재직자", "계약학과(재직자 재교육형)"].map((label) => specialTotal(inha, label)), [6, 8, 13, 35]);
  const inhaUnits = buildTransferKnowledgeUnits(inha);
  assert.match(unitOf(inhaUnits, "program:공과대학:기계공학과"), /일반편입은 공과대학 자연계열 단위로 12명\(이 모집단위 최대 7명\), 학사편입 4명/);
  assert.match(unitOf(inhaUnits, "program:자연과학대학:수학과"), /일반편입은 자연과학대학 자연계열 단위로 2명\(이 모집단위 최대 2명\), 학사편입 1명,.*특별전형 모집인원은 농어촌학생 1명이다\.$/);
  assert.match(unitOf(inhaUnits, "program:의과대학:의학과"), /일반편입 11명, 학사편입 0명/);
  assert.match(unitOf(inhaUnits, "rule:natural"), /필기시험 과목은 영어·수학이다\. 필기시험 시간은 120분.*1단계 합격자는 최종선발인원의 10배수를 선발한다\. 최종 단계는 필기 70%, 전적대학 30%를 반영한다\./);
  assert.match(unitOf(inhaUnits, "rule:medicine"), /1단계 합격자는 최종선발인원의 3배수를 선발한다\. 최종 단계는 필기 70%, 면접 30%를 반영한다\./);
  assert.match(unitOf(inhaUnits, "rule:contract-biopharma"), /최종 단계는 서류 40%, 전적대학 30%, 공인어학 30%를 반영한다\./);
  assert.ok(inhaUnits.some((row) => row.unitKey === "section:track-selection" && /최종 모집요강에는 실려 있지 않아/.test(row.content) && row.metadata.carriedOverFrom));
  // 10월 주요사항으로 넣어 둔 (예정) 필기 일정 두 행을 같은 제목으로 대체한다.
  assert.deepEqual(buildScheduleRows(inha).filter((row) => row.title.includes("필기고사")).map((row) => row.title), ["2027학년도 인하대학교 편입 필기고사(영어)", "2027학년도 인하대학교 편입 필기고사(영어·수학)"]);

  // 연세대 미래: 서울캠퍼스와 캠퍼스가 달라 서로 대체하지 않고, 학사편입은 캠퍼스 전체 28명 이내로 뽑는다.
  const mirae = await load("2027-yonsei-mirae-transfer-final.verified.json");
  assert.equal(mirae.document.campus, "미래");
  assert.deepEqual([mirae.actual.generalTotal, mirae.actual.bachelorTotal], [140, 28]);
  assert.deepEqual(["의료인력 양성 관련학과 편입학", "보건과학부 특별학사학위과정 편입학(야간)"].map((label) => specialTotal(mirae, label)), [15, 80]);
  const miraeUnits = buildTransferKnowledgeUnits(mirae);
  assert.match(unitOf(miraeUnits, "program:자율융합계열:경영학전공"), /^\[출처: 2027학년도 연세대학교 미래캠퍼스 편입학 모집요강 .*\n연세대학교 미래캠퍼스 자율융합계열 경영학전공\(인문\)의 모집인원은 일반편입 13명, 학사편입은 전체 모집단위로 28명 이내,/);
  assert.match(unitOf(miraeUnits, "program:치위생학과:치위생학과"), /일반편입 4명, 학사편입은 전체 모집단위로 28명 이내,.*특별전형 모집인원은 의료인력 양성 관련학과 편입학 2명이다\.$/);
  assert.match(unitOf(miraeUnits, "rule:medicine"), /1단계는 필기시험 50%를 반영한다\. 최종 단계는 필기 35%, 서류 35%, 면접 30%를 반영한다\. 추가지원자격 공인영어 기준은 TOEIC 800점/);
  assert.match(unitOf(miraeUnits, "rule:nursing"), /최종 단계는 서류 70%, 면접 30%를 반영한다\. 추가지원자격 공인영어 기준은 TOEIC 700점/);
  const seoulTitles = new Set(buildScheduleRows(await load("2027-yonsei-transfer-final.verified.json")).map((row) => row.title));
  assert.ok(buildScheduleRows(mirae).every((row) => row.title.startsWith("2027학년도 연세대학교 미래 편입 ") && !seoulTitles.has(row.title)));

  for (const units of [inhaUnits, miraeUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-12-01 경상국립대·홍익대·부산대·가톨릭대·광운대): 광역·계열 모집, 캠퍼스별 문장, (예정) 일정 대체", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;
  const specialTotal = (manifest, label) => manifest.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);

  // 경상국립대: 학과 사무실 소재 캠퍼스를 문장에 붙이고, (예정) 수의학과·약학과 필기 행을 같은 제목으로 대체한다.
  const gnu = await load("2027-gnu-transfer-final.verified.json");
  assert.deepEqual([gnu.actual.generalTotal, gnu.actual.bachelorTotal], [523, 124]);
  assert.deepEqual(["전문대학 교육과정 연계 학생", "농어촌학생", "특성화고교졸업자", "특성화고 등 졸업 산업체 재직자"].map((label) => specialTotal(gnu, label)), [65, 24, 16, 4]);
  const gnuUnits = buildTransferKnowledgeUnits(gnu);
  assert.match(unitOf(gnuUnits, "program:해양과학대학:조선해양공학과"), /경상국립대학교 통영캠퍼스 해양과학대학 조선해양공학과\(자연\)의 모집인원은 일반편입 8명, 학사편입 1명 이내,.*특별전형 모집인원은 특성화고교졸업자 2명이다\.$/);
  assert.match(unitOf(gnuUnits, "rule:no-interview"), /최종 단계는 전적대학 100%를 반영한다\./);
  assert.match(unitOf(gnuUnits, "rule:veterinary"), /1단계 합격자는 최종선발인원의 5배수를 선발한다\. 최종 단계는 필기 50%, 면접 25%, 전적대학 10%, 전공이수능력 15%를 반영한다\. 추가지원자격 공인영어 기준은 TOEIC 900점/);
  assert.ok(buildScheduleRows(gnu).some((row) => row.title === "2027학년도 경상국립대학교 편입 수의학과·약학과 필기고사" && row.starts_at === "2026-12-22T09:20:00+09:00"));

  // 홍익대: 한 요강에 서울·세종이 함께 있어 학과 행 캠퍼스로 문장을 나눈다.
  const hongik = await load("2027-hongik-transfer-final.verified.json");
  const byCampus = (campus, field) => hongik.programs.filter((row) => row.metadata.campus === campus).reduce((sum, row) => sum + row[field], 0);
  assert.deepEqual([byCampus("서울", "general"), byCampus("서울", "bachelor"), byCampus("세종", "general"), byCampus("세종", "bachelor")], [78, 47, 135, 26]);
  assert.deepEqual(["농어촌학생", "특성화고교졸업자", "특성화고등을졸업한재직자", "기회균형선발", "재외국민"].map((label) => specialTotal(hongik, label)), [27, 2, 21, 7, 8]);
  const hongikUnits = buildTransferKnowledgeUnits(hongik);
  assert.match(unitOf(hongikUnits, "program:공과대학:컴퓨터공학과"), /홍익대학교 서울캠퍼스 공과대학 컴퓨터공학과\(자연\)의 모집인원은 일반편입 7명, 학사편입 5명,/);
  assert.match(unitOf(hongikUnits, "program:조형대학:디자인컨버전스학부"), /홍익대학교 세종캠퍼스 조형대학 디자인컨버전스학부\(예체능\)의 모집인원은 일반편입 17명, 학사편입 5명/);
  assert.match(unitOf(hongikUnits, "rule:seoul-natural"), /1단계는 필기시험 100%를 반영한다\. 최종 단계는 필기 75%, 서류 25%를 반영한다\./);
  assert.match(unitOf(hongikUnits, "rule:sejong-language"), /1단계 합격자는 최종선발인원의 8배수를 선발한다\. 최종 단계는 서류 40%, 공인어학 60%를 반영한다\./);

  // 부산대: 학과별 학사 숫자는 상한(합 102명, 전체 85명 이내)이고, 예술대학 학사는 학과 단위로 뽑는다.
  const pusan = await load("2027-pusan-transfer-final.verified.json");
  assert.deepEqual([pusan.actual.generalTotal, pusan.actual.bachelorTotal], [230, 102]);
  const pusanUnits = buildTransferKnowledgeUnits(pusan);
  assert.match(unitOf(pusanUnits, "program:공과대학:바이오메디컬공학과"), /\n부산대학교 양산캠퍼스 공과대학 바이오메디컬공학과\(자연\)의 모집인원은 일반편입 7명, 학사편입 1명 이내,/);
  assert.match(unitOf(pusanUnits, "program:예술대학:음악학과 피아노전공"), /일반편입 0명, 학사편입은 음악학과 단위로 2명 이내,/);
  assert.ok(pusanUnits.some((row) => row.unitKey === "section:bachelor-quota" && /전체 한도 85명/.test(row.content)));

  // 가톨릭대: 인문사회·자연공학 계열 통합 모집과 교정(성심·성의) 표기.
  const catholic = await load("2027-catholic-transfer-final.verified.json");
  assert.deepEqual([catholic.actual.generalTotal, catholic.actual.bachelorTotal], [39, 33]);
  const catholicUnits = buildTransferKnowledgeUnits(catholic);
  assert.match(unitOf(catholicUnits, "program:인문사회계열:사회학과"), /가톨릭대학교 성심캠퍼스 인문사회계열 사회학과\(인문\)의 모집인원은 일반편입은 인문사회계열로 8명\(이 모집단위 최대 8명\), 학사편입은 인문사회계열로 15명,/);
  assert.match(unitOf(catholicUnits, "program:간호학과:간호학과"), /가톨릭대학교 성의캠퍼스 간호학과\(자연\)의 모집인원은 일반편입 4명, 학사편입 4명,/);
  assert.match(unitOf(catholicUnits, "rule:pharmacy"), /1단계 합격자는 최종선발인원의 7배수를 선발한다\. 최종 단계는 필기 60%, 서류 40%를 반영한다\./);

  // 광운대: 일반·학사 광역 모집단위가 따로 있고, 학사 상한이 두세 전공 합산이면 그렇게 적는다.
  const kw = await load("2027-kwangwoon-transfer-final.verified.json");
  assert.deepEqual([kw.actual.generalTotal, kw.actual.bachelorTotal], [56, 33]);
  const kwUnits = buildTransferKnowledgeUnits(kw);
  assert.match(unitOf(kwUnits, "program:정책법학대학:법학부 일반법학전공"), /일반편입은 정책법학대학 일반편입 광역 모집단위로 3명\(이 모집단위 최대 3명\), 학사편입은 정책법학대학 학사편입 광역 모집단위로 3명\(이 모집단위 최대 2명, 법학부 [두세] 전공 합산\),/);
  assert.match(unitOf(kwUnits, "rule:natural"), /필기시험 과목은 영어·수학이다\. 필기시험 시간은 100분.*최종 단계는 필기 100%를 반영한다\./);
  assert.deepEqual(buildScheduleRows(kw).filter((row) => row.title.includes("필답")).map((row) => row.title), ["2027학년도 광운대학교 편입 필답고사"]);

  for (const units of [gnuUnits, hongikUnits, pusanUnits, catholicUnits, kwUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});

test("최종 요강(2026-12-02 단국대 죽전·천안·서울시립대·숭실대·동덕여대·서강대·건국대 글로컬·충남대): 캠퍼스 분리, 특별전형, 일정 대체", async () => {
  const load = async (name) => {
    const path = new URL(`../../docs/knowledge-extractions/${name}`, import.meta.url);
    return parseManifest(await readFile(path, "utf8"), path.pathname);
  };
  const unitOf = (units, key) => units.find((row) => row.unitKey === key).content;
  const specialTotal = (manifest, label) => manifest.programs.reduce((sum, row) => sum + (row.metadata.specialQuotas?.[label] ?? 0), 0);

  // 단국대: 죽전·천안은 캠퍼스가 달라 서로 대체하지 않고 달력 제목에도 캠퍼스가 붙는다.
  const jukjeon = await load("2027-dankook-jukjeon-transfer-final.verified.json");
  assert.deepEqual([jukjeon.document.campus, jukjeon.actual.generalTotal, jukjeon.actual.bachelorTotal], ["죽전", 322, 45]);
  const jukjeonUnits = buildTransferKnowledgeUnits(jukjeon);
  assert.match(unitOf(jukjeonUnits, "program:경영경제대학:산업경영학과(야)"), /단국대학교 죽전캠퍼스 경영경제대학 산업경영학과\(야\)\(인문\)의 모집인원은 일반편입 3명, 학사편입 0명,.*특별전형 모집인원은 특성화고졸재직자 14명이다\./);
  assert.match(unitOf(jukjeonUnits, "rule:physical-education"), /최종 단계는 필기 40%, 실기 60%를 반영한다\./);
  assert.match(unitOf(jukjeonUnits, "rule:business-priority"), /최종 단계는 자격실적심사 70%, 전적대학 30%를 반영한다\./);
  assert.ok(buildScheduleRows(jukjeon).some((row) => row.title === "2027학년도 단국대학교 죽전 편입 필기고사(자연계열)" && row.starts_at === "2026-12-26T10:30:00+09:00"));

  const cheonan = await load("2027-dankook-cheonan-transfer-final.verified.json");
  assert.deepEqual([cheonan.document.campus, cheonan.actual.generalTotal, cheonan.actual.bachelorTotal], ["천안", 418, 36]);
  assert.deepEqual(["교육기회배려자", "농어촌학생", "특성화고졸재직자", "의료인력전문학사(4학년 편입)", "교육과정연계학생"].map((label) => specialTotal(cheonan, label)), [9, 6, 5, 12, 63]);
  const cheonanUnits = buildTransferKnowledgeUnits(cheonan);
  assert.match(unitOf(cheonanUnits, "program:의과대학:의학과"), /단국대학교 천안캠퍼스 의과대학 의학과\(자연\)의 모집인원은 일반편입 15명, 학사편입 0명,/);
  assert.match(unitOf(cheonanUnits, "rule:medical-pharmacy"), /필기시험 과목은 화학·생물이다\. 필기시험 시간은 80분이고 .*1단계 합격자는 최종선발인원의 3배수를 선발한다\. 최종 단계는 필기 49%, 면접 30%, 공인어학 21%를 반영한다\./);
  assert.match(unitOf(cheonanUnits, "rule:prior-university-general"), /최종 단계는 서류 30%, 전적대학 70%를 반영한다\./);
  const jukjeonTitles = new Set(buildScheduleRows(jukjeon).map((row) => row.title));
  assert.ok(buildScheduleRows(cheonan).every((row) => row.title.startsWith("2027학년도 단국대학교 천안 편입 ") && !jukjeonTitles.has(row.title)));

  // 서울시립대: 6월 주요사항(안)을 대체하고, 미모집 학과는 0명으로 적는다.
  const uos = await load("2027-uos-transfer-final.verified.json");
  assert.deepEqual([uos.document.campus, uos.actual.generalTotal, uos.actual.bachelorTotal], ["전체", 74, 23]);
  const uosUnits = buildTransferKnowledgeUnits(uos);
  assert.match(unitOf(uosUnits, "program:인공지능융합대학:인공지능학과"), /일반편입 9명, 학사편입 0명/);
  assert.match(unitOf(uosUnits, "program:도시과학대학:도시행정학과"), /일반편입 0명, 학사편입 0명/);
  assert.match(unitOf(uosUnits, "rule:humanities-landscape-sports"), /31배수를 선발한다\. 최종 단계는 필기 55%, 서류 40%, 전적대학 5%/);
  assert.match(unitOf(uosUnits, "rule:architecture"), /필기 40%, 서류 35%, 실기 20%, 전적대학 5%/);

  // 숭실대: 주요사항(안)과 오전·오후가 바뀐 필답고사 두 행을 같은 제목으로 바로잡는다.
  const soongsil = await load("2027-soongsil-transfer-final.verified.json");
  assert.deepEqual([soongsil.actual.generalTotal, soongsil.actual.bachelorTotal], [143, 53]);
  const soongsilUnits = buildTransferKnowledgeUnits(soongsil);
  assert.match(unitOf(soongsilUnits, "program:IT대학:지능전자공학부"), /일반편입 22명, 학사편입 1명.*농어촌학생 1명/);
  assert.match(unitOf(soongsilUnits, "program:경제통상대학:금융경제학과"), /일반편입 0명, 학사편입 0명.*특성화고졸재직자 4명/);
  assert.match(unitOf(soongsilUnits, "rule:natural-english-math"), /영어·수학이다.*7~11배수.*필기 90%, 전적대학 10%/);
  const soongsilExams = Object.fromEntries(buildScheduleRows(soongsil).filter((row) => row.title.includes("필답고사")).map((row) => [row.title, row.starts_at]));
  assert.deepEqual(soongsilExams, { "2027학년도 숭실대학교 편입 필답고사(영어·수학)": "2027-01-05T10:00:00+09:00", "2027학년도 숭실대학교 편입 필답고사(영어)": "2027-01-05T14:00:00+09:00" });

  // 동덕여대: 영어 필답 100% 전환, 야간 전공 고졸재직자 특별전형.
  const dongduk = await load("2027-dongduk-transfer-final.verified.json");
  assert.deepEqual([dongduk.actual.generalTotal, dongduk.actual.bachelorTotal], [85, 30]);
  const dongdukUnits = buildTransferKnowledgeUnits(dongduk);
  assert.match(unitOf(dongdukUnits, "program:문화지식융합대학:데이터사이언스전공"), /일반편입 23명, 학사편입 2명/);
  assert.match(unitOf(dongdukUnits, "program:경영대학:경영융합학부"), /일반편입 4명, 학사편입 3명.*농어촌학생 2명, 특성화고교 2명/);
  assert.match(unitOf(dongdukUnits, "rule:pharmacy"), /필기 80%, 전적대학 10%, 공인어학 10%/);
  assert.match(unitOf(dongdukUnits, "rule:english-written"), /필기시험 시간은 60분이고 객관식 5지선다형 영어 40문항/);

  // 서강대: 모집단위(학부) 아래 전공별 인원, 1단계 필기 → 2단계 필기 90%·전적대학 10%.
  const sogang = await load("2027-sogang-transfer-final.verified.json");
  assert.deepEqual([sogang.actual.generalTotal, sogang.actual.bachelorTotal, sogang.programs.length], [107, 31, 29]);
  const sogangUnits = buildTransferKnowledgeUnits(sogang);
  assert.match(unitOf(sogangUnits, "program:인문학부:국어국문학과"), /서강대학교 인문학부 국어국문학과\(인문\)의 모집인원은 일반편입 1명, 학사편입 1명/);
  assert.match(unitOf(sogangUnits, "program:경영학부:경영학부"), /서강대학교 경영학부\(인문\)의 모집인원은 일반편입 17명, 학사편입 5명/);
  assert.match(unitOf(sogangUnits, "rule:natural"), /1단계 합격자는 최종선발인원의 3~5배수를 선발한다\. 최종 단계는 필기 90%, 전적대학 10%를 반영한다\./);

  // 건국대 글로컬: 서울캠퍼스 최종과 캠퍼스가 달라 서로 대체하지 않고 달력 제목도 겹치지 않는다.
  const glocal = await load("2027-konkuk-glocal-transfer-final.verified.json");
  assert.deepEqual([glocal.document.campus, glocal.actual.generalTotal, glocal.actual.bachelorTotal], ["글로컬", 282, 32]);
  const glocalUnits = buildTransferKnowledgeUnits(glocal);
  assert.match(unitOf(glocalUnits, "program:인문사회융합대학:경영학과"), /건국대학교 글로컬캠퍼스 인문사회융합대학 경영학과\(인문\)의 모집인원은 일반편입 19명, 학사편입 2명 이내/);
  assert.match(unitOf(glocalUnits, "program:KU글로컬혁신대학:첨단산업융합학과"), /일반편입 0명, 학사편입 0명.*만학도 30명/s);
  assert.match(unitOf(glocalUnits, "rule:medicine"), /최종 단계는 서류 24%, 면접 40%, 전적대학 18%, 공인어학 18%를 반영한다/);
  const konkukSeoulTitles = new Set(buildScheduleRows(await load("2027-konkuk-transfer-final.verified.json")).map((row) => row.title));
  assert.ok(buildScheduleRows(glocal).every((row) => row.title.startsWith("2027학년도 건국대학교 글로컬 편입 ") && !konkukSeoulTitles.has(row.title)));

  // 충남대: 스캔본 요강. 기본계획을 대체하고 (예정) 원서접수 마감 행을 같은 제목의 확정 일정으로 바꾼다.
  const chungnam = await load("2027-chungnam-transfer-final.verified.json");
  assert.deepEqual([chungnam.actual.generalTotal, chungnam.actual.bachelorTotal], [399, 58]);
  const chungnamUnits = buildTransferKnowledgeUnits(chungnam);
  assert.match(unitOf(chungnamUnits, "program:공과대학:기계공학부"), /\n충남대학교 공과대학 기계공학부\(자연\)의 모집인원은 일반편입 12명, 학사편입 3명,.*교육과정 연계학생\(대덕대학교\) 3명이다\./);
  assert.match(unitOf(chungnamUnits, "program:예술대학:음악과 피아노"), /일반편입 0명, 학사편입은 음악과로 1명,/);
  assert.match(unitOf(chungnamUnits, "rule:veterinary"), /최종선발인원의 20배수를 선발한다\. 최종 단계는 필기 50%, 공인어학 50%를 반영한다\./);
  assert.ok(chungnamUnits.some((row) => row.unitKey === "section:quota-allocation-basis" && String(row.metadata.carriedOverFrom).startsWith("2027-chungnam-transfer-basic-plan")));
  assert.ok(buildScheduleRows(chungnam).some((row) => row.title === "2027학년도 충남대학교 편입 원서접수 마감" && row.ends_at === "2026-12-11T18:00:00+09:00"));

  for (const units of [jukjeonUnits, cheonanUnits, uosUnits, soongsilUnits, dongdukUnits, sogangUnits, glocalUnits, chungnamUnits]) {
    assert.ok(units.every((row) => !/null|undefined|NaN/.test(row.content)));
  }
});
