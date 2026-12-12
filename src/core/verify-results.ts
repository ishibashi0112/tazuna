/**
 * テストの結果のファイルから件数を数える (tazuna verify。v0.30.0)。純粋関数。
 *
 * 読める形: JUnit XML (vitest・Jest・pytest・Maven・e2e の junit など)、TRX (vstest.console / dotnet test)、
 * Playwright の JSON レポーター、CTRF (Common Test Report Format)、e2e の report.json (schemaVersion report-1 の
 * run.summary)。形が分からない・数が壊れているものは読めないとして扱い、件数を推測で埋めない
 * (手順の成否は終了コードで決まる)
 *
 * v0.33.0 から、テストを 1 件ずつ (名前と結果) も読む (cases)。名前は入れ子のスイート (describe) の名前を「 > 」で
 * つないだもの。0.33.0〜0.42.0 の開発の流れは業務ルール・場面の ID ごとにまとめた。0.43.0 で流れを無くしてからは記録しない
 */
import { parseXml, type XmlElement, type XmlValue } from "../pack/xmlReader.ts";

export type ResultFormat = "junit" | "trx" | "playwright" | "ctrf" | "e2e";

export type CaseStatus = "passed" | "failed" | "skipped" | "flaky";

/** 1 件のテスト。name はスイートの名前から「 > 」でつないだもの */
export interface TestCase {
  name: string;
  status: CaseStatus;
}

export interface TestCounts {
  format: ResultFormat;
  /** 数えたテストの数 (飛ばしたものを含む) */
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  /** やり直して通ったもの (passed とは別に数える) */
  flaky: number;
  /** 失敗したテストの名前 (先頭 FAILED_NAMES_MAX 件) */
  failedNames: string[];
  /**
   * テスト 1 件ずつ (先頭 CASES_MAX 件。件数の属性だけの JUnit・TRX の Results が無いものなどは空)。
   * 記録に残すのは ID の付いたものと、ファイルごとの失敗だけ (commands/verify.ts)。0.32.0 以前の記録には無い
   */
  cases?: TestCase[];
}

export type TestResultsParse = { ok: true; counts: TestCounts } | { ok: false; message: string };

export const FAILED_NAMES_MAX = 20;
export const CASES_MAX = 20000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

function counts(
  format: ResultFormat,
  c: Omit<TestCounts, "format" | "failedNames" | "cases">,
  names: string[],
  cases: TestCase[] = [],
): TestCounts {
  return { format, ...c, failedNames: names.slice(0, FAILED_NAMES_MAX), cases: cases.slice(0, CASES_MAX) };
}

const joinName = (parts: readonly string[]): string => parts.filter((p) => p !== "").join(" > ");

// ---- XML (JUnit / TRX) ----

/** 子要素 (同じ名前が 1 つなら配列にならない。子も属性もない要素は文字列) */
function childrenOf(el: XmlValue | undefined, name: string): XmlValue[] {
  if (el === undefined || typeof el === "string" || Array.isArray(el)) return [];
  const v = el[name];
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}
const attr = (el: XmlValue, name: string): string | undefined =>
  typeof el === "object" && !Array.isArray(el) && typeof el[`@_${name}`] === "string" ? (el[`@_${name}`] as string) : undefined;
const intAttr = (el: XmlValue, name: string): number | null => {
  const s = attr(el, name);
  if (s === undefined || !/^\d+$/.test(s.trim())) return null;
  return Number.parseInt(s, 10);
};

function parseJunit(root: XmlValue, rootName: string): TestResultsParse {
  const cases: Array<{ el: XmlValue; suites: string[] }> = [];
  const suitesWithCounts: XmlValue[] = [];
  const walk = (suite: XmlValue, parents: string[]): void => {
    const path = [...parents, attr(suite, "name") ?? ""];
    cases.push(...childrenOf(suite, "testcase").map((el) => ({ el, suites: path })));
    for (const child of childrenOf(suite, "testsuite")) walk(child, path);
    if (intAttr(suite, "tests") !== null) suitesWithCounts.push(suite);
  };
  if (rootName === "testsuite") walk(root, []);
  else {
    // node --test の junit は、ファイルの読み込みの失敗などを testsuites の直下の testcase にする
    cases.push(...childrenOf(root, "testcase").map((el) => ({ el, suites: [] })));
    for (const s of childrenOf(root, "testsuite")) walk(s, []);
  }

  if (cases.length === 0) {
    // testcase を書かない形 (件数の属性だけ) は、一番上の件数を使う
    const top = rootName === "testsuites" && intAttr(root, "tests") !== null ? [root] : suitesWithCounts;
    if (top.length === 0) return { ok: true, counts: counts("junit", { total: 0, passed: 0, failed: 0, skipped: 0, flaky: 0 }, []) };
    let total = 0;
    let failed = 0;
    let skipped = 0;
    for (const s of top) {
      total += intAttr(s, "tests") ?? 0;
      failed += (intAttr(s, "failures") ?? 0) + (intAttr(s, "errors") ?? 0);
      skipped += intAttr(s, "skipped") ?? intAttr(s, "disabled") ?? 0;
    }
    if (failed + skipped > total) return { ok: false, message: "JUnit XML の件数の属性が合いません" };
    return { ok: true, counts: counts("junit", { total, passed: total - failed - skipped, failed, skipped, flaky: 0 }, []) };
  }
  let failed = 0;
  let skipped = 0;
  const names: string[] = [];
  const each: TestCase[] = [];
  for (const { el: c, suites } of cases) {
    const isFailed = childrenOf(c, "failure").length > 0 || childrenOf(c, "error").length > 0;
    const isSkipped = childrenOf(c, "skipped").length > 0;
    const cls = attr(c, "classname");
    const name = attr(c, "name") ?? "(名前なし)";
    if (isFailed) {
      failed += 1;
      names.push(cls !== undefined && cls !== "" && !name.startsWith(cls) ? `${cls} > ${name}` : name);
    } else if (isSkipped) {
      skipped += 1;
    }
    // スイートの名前 (describe) と、スイートの名前と違う classname (Jest の describe・MSTest のクラス) をつなぐ
    const prefix = [...suites];
    if (cls !== undefined && cls !== "" && !prefix.includes(cls) && !name.startsWith(cls)) prefix.push(cls);
    each.push({ name: joinName([...prefix, name]), status: isFailed ? "failed" : isSkipped ? "skipped" : "passed" });
  }
  const total = cases.length;
  return { ok: true, counts: counts("junit", { total, passed: total - failed - skipped, failed, skipped, flaky: 0 }, names, each) };
}

function parseTrx(root: XmlValue): TestResultsParse {
  const summary = childrenOf(root, "ResultSummary")[0];
  const counters = summary === undefined ? undefined : childrenOf(summary, "Counters")[0];
  if (counters === undefined) return { ok: false, message: "TRX に ResultSummary の Counters がありません" };
  const total = intAttr(counters, "total");
  const passed = intAttr(counters, "passed");
  if (total === null || passed === null) return { ok: false, message: "TRX の Counters に total / passed がありません" };
  const n = (name: string): number => intAttr(counters, name) ?? 0;
  const failed = n("failed") + n("error") + n("timeout") + n("aborted");
  const skipped = n("notExecuted") + n("inconclusive") + n("notRunnable") + n("disconnected") + n("warning");
  if (passed + failed > total) return { ok: false, message: "TRX の Counters の件数が合いません" };
  const names: string[] = [];
  const each: TestCase[] = [];
  for (const results of childrenOf(root, "Results")) {
    for (const r of childrenOf(results, "UnitTestResult")) {
      const outcome = attr(r, "outcome") ?? "";
      const name = attr(r, "testName") ?? "(名前なし)";
      const isFailed = /^(Failed|Error|Timeout|Aborted)$/i.test(outcome);
      if (isFailed) names.push(name);
      each.push({ name, status: isFailed ? "failed" : /^Passed$/i.test(outcome) ? "passed" : "skipped" });
    }
  }
  return {
    ok: true,
    counts: counts("trx", { total, passed, failed, skipped: Math.max(skipped, total - passed - failed), flaky: 0 }, names, each),
  };
}

function parseXmlResults(text: string): TestResultsParse {
  const parsed = parseXml(text);
  if (!parsed.ok) return { ok: false, message: `XML として読めません (${parsed.line} 行目: ${parsed.message})` };
  const doc: XmlElement = parsed.document;
  for (const name of ["testsuites", "testsuite"]) {
    const root = doc[name];
    if (root !== undefined && !Array.isArray(root)) return parseJunit(root, name);
  }
  const trx = doc["TestRun"];
  if (trx !== undefined && !Array.isArray(trx)) return parseTrx(trx);
  return { ok: false, message: "JUnit (testsuites / testsuite) でも TRX (TestRun) でもない XML です" };
}

// ---- JSON (Playwright / CTRF / e2e) ----

function parsePlaywright(report: Record<string, unknown>): TestResultsParse {
  const stats = report["stats"];
  if (!isObject(stats)) return { ok: false, message: "Playwright の JSON に stats がありません" };
  const expected = count(stats["expected"]);
  const unexpected = count(stats["unexpected"]);
  const flaky = count(stats["flaky"]) ?? 0;
  const skipped = count(stats["skipped"]) ?? 0;
  if (expected === null || unexpected === null) return { ok: false, message: "Playwright の stats に expected / unexpected がありません" };
  const names: string[] = [];
  const each: TestCase[] = [];
  const walk = (suite: unknown, prefix: string[]): void => {
    if (!isObject(suite)) return;
    const title = typeof suite["title"] === "string" && suite["title"] !== "" ? [...prefix, suite["title"]] : prefix;
    for (const spec of Array.isArray(suite["specs"]) ? suite["specs"] : []) {
      if (!isObject(spec)) continue;
      const name = [...title, String(spec["title"] ?? "")].join(" > ");
      if (spec["ok"] === false) names.push(name);
      const tests = Array.isArray(spec["tests"]) ? spec["tests"].filter(isObject) : [];
      const status: CaseStatus =
        spec["ok"] === false
          ? "failed"
          : tests.length > 0 && tests.every((t) => t["status"] === "skipped")
            ? "skipped"
            : tests.some((t) => t["status"] === "flaky")
              ? "flaky"
              : "passed";
      each.push({ name, status });
    }
    for (const child of Array.isArray(suite["suites"]) ? suite["suites"] : []) walk(child, title);
  };
  for (const s of Array.isArray(report["suites"]) ? report["suites"] : []) walk(s, []);
  return {
    ok: true,
    counts: counts("playwright", { total: expected + unexpected + flaky + skipped, passed: expected, failed: unexpected, skipped, flaky }, names, each),
  };
}

function parseCtrf(results: Record<string, unknown>): TestResultsParse {
  const summary = results["summary"];
  if (!isObject(summary)) return { ok: false, message: "CTRF に results.summary がありません" };
  const total = count(summary["tests"]);
  const passed = count(summary["passed"]);
  const failed = count(summary["failed"]);
  if (total === null || passed === null || failed === null) return { ok: false, message: "CTRF の summary に tests / passed / failed がありません" };
  const skipped = (count(summary["skipped"]) ?? 0) + (count(summary["pending"]) ?? 0) + (count(summary["other"]) ?? 0);
  if (passed + failed > total) return { ok: false, message: "CTRF の summary の件数が合いません" };
  const names: string[] = [];
  const each: TestCase[] = [];
  let flaky = 0;
  for (const t of Array.isArray(results["tests"]) ? results["tests"] : []) {
    if (!isObject(t)) continue;
    const name = typeof t["name"] === "string" ? t["name"] : "(名前なし)";
    if (t["status"] === "failed") names.push(name);
    if (t["status"] === "passed" && t["flaky"] === true) flaky += 1;
    each.push({
      name,
      status: t["status"] === "failed" ? "failed" : t["status"] === "passed" ? (t["flaky"] === true ? "flaky" : "passed") : "skipped",
    });
  }
  return {
    ok: true,
    counts: counts("ctrf", { total, passed: passed - flaky, failed, skipped: Math.max(skipped, total - passed - failed), flaky }, names, each),
  };
}

function parseE2e(report: Record<string, unknown>): TestResultsParse {
  const run = report["run"];
  const summary = isObject(run) ? run["summary"] : undefined;
  if (!isObject(summary)) return { ok: false, message: "e2e の report.json に run.summary がありません" };
  const selected = count(summary["selected"]);
  const passed = count(summary["passed"]);
  const failed = count(summary["failed"]);
  if (selected === null || passed === null || failed === null) {
    return { ok: false, message: "e2e の run.summary に selected / passed / failed がありません" };
  }
  const flaky = count(summary["flaky"]) ?? 0;
  // interrupted (中断) は失敗ではないが、通ったとも数えない
  const skipped = (count(summary["skipped"]) ?? 0) + (count(summary["interrupted"]) ?? 0);
  if (passed + failed + flaky + skipped !== selected) return { ok: false, message: "e2e の run.summary の件数が合いません" };
  const names: string[] = [];
  const each: TestCase[] = [];
  for (const r of Array.isArray(report["results"]) ? report["results"] : []) {
    if (!isObject(r) || r["selected"] === false) continue;
    const test = r["test"];
    const title = isObject(test) && typeof test["title"] === "string" ? test["title"] : typeof r["title"] === "string" ? r["title"] : "(名前なし)";
    if (r["status"] === "failed") names.push(title);
    const status: CaseStatus =
      r["status"] === "failed" ? "failed" : r["status"] === "passed" ? "passed" : r["status"] === "flaky" ? "flaky" : "skipped";
    each.push({ name: title, status });
  }
  return { ok: true, counts: counts("e2e", { total: selected, passed, failed, skipped, flaky }, names, each) };
}

function parseJsonResults(text: string): TestResultsParse {
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch (e) {
    return { ok: false, message: `JSON として読めません (${e instanceof Error ? e.message : String(e)})` };
  }
  if (!isObject(report)) return { ok: false, message: "JSON の一番上がオブジェクトではありません" };
  if (isObject(report["run"]) && (report["schemaVersion"] === "report-1" || isObject(report["run"]["summary"]))) {
    return parseE2e(report);
  }
  if (isObject(report["results"]) && isObject(report["results"]["summary"])) return parseCtrf(report["results"]);
  if (isObject(report["stats"])) return parsePlaywright(report);
  return { ok: false, message: "Playwright・CTRF・e2e の report.json のどれでもない JSON です" };
}

/** 結果のファイルの中身 (UTF-8 の文字列。BOM は外してよい) を読む */
export function parseTestResults(text: string): TestResultsParse {
  const body = text.replace(/^﻿/, "").trimStart();
  if (body === "") return { ok: false, message: "ファイルが空です" };
  return body.startsWith("<") ? parseXmlResults(body) : parseJsonResults(body);
}

/** 件数の表示 (「128 / 128」「126 / 128 (失敗 2)」。飛ばした・やり直して通ったものも添える) */
export function describeCounts(c: TestCounts): string {
  const ran = c.total - c.skipped;
  const parts = [`${c.passed + c.flaky} / ${ran}`];
  const notes: string[] = [];
  if (c.failed > 0) notes.push(`失敗 ${c.failed}`);
  if (c.flaky > 0) notes.push(`やり直して通過 ${c.flaky}`);
  if (c.skipped > 0) notes.push(`未実行 ${c.skipped}`);
  if (notes.length > 0) parts.push(`(${notes.join("・")})`);
  return parts.join(" ");
}
