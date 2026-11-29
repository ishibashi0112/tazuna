/**
 * tazuna flow (v0.31.0、開発の流れの段階 1「前提を形にする」)。
 *
 * - `tazuna flow` / `tazuna flow status`: 設計書ごとに、今の段 (前提 / 実装) と前提の承認の状態、
 *   業務ルール・場面の数と確かめ方の内訳を出す
 * - `tazuna flow next [<設計書>]`: 承認を待っている前提 (目的・やらないこと・業務ルール・場面) を一覧で見せ、
 *   y で承認して実装の段へ進める (watch の画面では n Enter)。承認は状態ディレクトリの flow.json に指紋で残し、
 *   後で中身が変われば承認は外れて前提の段に戻る (tazuna pack が design モードになる)
 *
 * 承認は人の操作だけで行う。端末から実行されていなければ承認しない (パイプからの y で通さない。verify と同じ)。
 * 承認の後の状態はコミットに Tazuna-Flow: の行で残す (flowTrailerLines。業務ルール・場面の ID のある設計書が
 * 1 つも無いリポジトリでは書かない)
 */
import { userInfo } from "node:os";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { FLOW_COMMAND, PACK_COMMAND, TOOL_NAME } from "../brand.ts";
import {
  countPremise,
  describeCounts,
  describeDiff,
  diffPremise,
  flowDesignName,
  isFlowPremise,
  itemText,
  parsePremise,
  PREMISE_STATE_LABELS,
  premiseFingerprint,
  storedItems,
  type Premise,
  type PremiseDiff,
  type PremiseStateKind,
} from "../core/flow.ts";
import { readFlowState, recordPremiseApproval, type PremiseApproval } from "../infra/flow.ts";
import { gitUserName } from "../infra/git.ts";
import { confirm as confirmOnTerminal } from "../infra/prompt.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import { isPendingDesign, resolveDocs, type DocEntry, type DocsResolution } from "../pack/docs.ts";
import { loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";

export interface FlowDesign {
  entry: DocEntry;
  premise: Premise;
  fingerprint: string;
  approval: PremiseApproval | null;
  state: PremiseStateKind;
  /** state が changed のとき、前回の承認から変わった所 */
  diff: PremiseDiff | null;
}

/**
 * 設計書の前提を読み、承認の記録と比べて entry.premise / premiseChange を付ける (pack の decideMode が使う)。
 * 業務ルール・場面の ID の無い設計書には付けない
 */
export function attachPremises(root: string, docs: DocsResolution): { designs: FlowDesign[]; warning: string | null } {
  const { state, warning } = readFlowState(root);
  const designs: FlowDesign[] = [];
  for (const entry of docs.design) {
    const premise = parsePremise(entry.content);
    if (!isFlowPremise(premise)) continue;
    const fingerprint = premiseFingerprint(premise);
    const approval = state.designs[entry.relativePath]?.premise ?? null;
    const kind: PremiseStateKind = approval === null ? "unapproved" : approval.fingerprint === fingerprint ? "approved" : "changed";
    const diff = kind === "changed" && approval !== null ? diffPremise(approval, premise) : null;
    entry.premise = kind;
    if (diff !== null) entry.premiseChange = describeDiff(diff);
    designs.push({ entry, premise, fingerprint, approval, state: kind, diff });
  }
  return { designs, warning };
}

export type FlowLookup =
  | { kind: "no-docs"; message: string }
  | { kind: "found"; docs: DocsResolution; designs: FlowDesign[]; warnings: string[] };

/** ルートの設定の docs/ 連携を読み、設計書ごとの前提を求める */
export function lookupFlow(root: string): FlowLookup {
  const configResult = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  if (configResult.conflict !== undefined) return { kind: "no-docs", message: configResult.conflict };
  const docsConfig = configResult.config.docs;
  if (docsConfig === undefined) {
    return {
      kind: "no-docs",
      message: `docs/ 連携が設定されていません (設計書を使うには ${TOOL_NAME} init か ${PACK_COMMAND} --init-docs を実行してください)`,
    };
  }
  const docs = resolveDocs(root, docsConfig, { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames });
  const { designs, warning } = attachPremises(root, docs);
  const warnings = [...docs.diagnostics.map((d) => d.message), ...(warning === null ? [] : [warning])];
  return { kind: "found", docs, designs, warnings };
}

/**
 * コミットに足す行。業務ルール・場面の ID のある設計書ごとに 1 行
 * (`Tazuna-Flow: 受注入力 premise=3f9a0c1d2e4b`。承認していなければ unapproved、承認の後に変われば changed)。
 * ID のある設計書が無い・docs/ 連携が無い・読めないときは空 (今までのコミットのメッセージを変えない)
 */
export function flowTrailerLines(root: string): string[] {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") return [];
    return lookup.designs.map(
      (d) => `Tazuna-Flow: ${flowDesignName(d.entry.relativePath)} premise=${d.state === "approved" ? d.fingerprint.slice(0, 12) : d.state}`,
    );
  } catch {
    return [];
  }
}

/** コミットの前に見せる 1 行 (ID のある設計書が無ければ null) */
export function describeFlowForCommit(root: string): string | null {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs.length === 0) return null;
    return `開発の流れ: ${lookup.designs.map((d) => `${flowDesignName(d.entry.relativePath)} 前提 ${PREMISE_STATE_LABELS[d.state]}`).join(" / ")}`;
  } catch {
    return null;
  }
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 設計書 1 つの状態の行 (flow status)。純粋関数 */
export function describeFlowDesign(design: FlowDesign): string[] {
  const name = basename(design.entry.relativePath);
  const status = design.entry.status;
  const open = status !== undefined && status.blocking > 0 ? `、必須の確認事項 ${status.blocking} 件が未回答` : "";
  let state: string;
  if (design.state === "approved" && design.approval !== null) {
    state = `前提 承認済み (${formatTime(design.approval.approvedAt)} ${design.approval.by}、指紋 ${design.fingerprint.slice(0, 12)}) → 実装の段`;
  } else if (design.state === "changed" && design.approval !== null) {
    state = `前提 承認の後に変更 (${design.diff === null ? "" : describeDiff(design.diff)}${open}) → 前提の段 (承認し直すまで実装に戻らない)`;
  } else {
    state = `前提 未承認${open === "" ? "" : ` (${open.slice(1)})`} → 前提の段`;
  }
  return [`${name}  ${state}`, `  ${describeCounts(countPremise(design.premise))}`];
}

function printStatus(lookup: Extract<FlowLookup, { kind: "found" }>): number {
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  const { docs, designs } = lookup;
  out(`開発の流れ (${docs.config.design}/)`);
  if (docs.design.length === 0) {
    out(`  設計書はまだありません。${PACK_COMMAND} を実行すると、設計書を作る design モードになります`);
    return 0;
  }
  for (const design of designs) for (const line of describeFlowDesign(design)) out(`  ${line}`);
  const outside = docs.design.filter((entry) => !designs.some((d) => d.entry === entry));
  for (const entry of outside) {
    out(`  ${basename(entry.relativePath)}  業務ルール・場面の ID なし (状態行だけで扱います。表の最初の列に R-1 / S-1 の ID を振ると、前提を承認して進める流れに入ります)`);
  }
  const waiting = designs.filter((d) => d.state !== "approved");
  out("");
  if (waiting.length === 0) {
    out(designs.length === 0 ? "前提を承認する設計書はありません" : "承認を待っている前提はありません");
  } else {
    for (const d of waiting) {
      const blocking = d.entry.status?.blocking ?? 0;
      out(
        blocking > 0
          ? `次にすること: ${basename(d.entry.relativePath)} の確認事項に答える (${PACK_COMMAND} で design モードのパックを作ります)`
          : `次にすること: ${FLOW_COMMAND} next${waiting.length > 1 ? ` ${basename(d.entry.relativePath)}` : ""} で ${basename(d.entry.relativePath)} の前提を承認する`,
      );
    }
  }
  return 0;
}

/** 承認の前に見せる一覧 (目的・やらないこと・業務ルール・場面。承認し直すときは変わった所に印)。純粋関数 */
export function describePremiseForApproval(design: FlowDesign): string[] {
  const { premise } = design;
  const lines: string[] = [];
  const diff = design.diff;
  const mark = (id: string): string => (diff === null ? "  " : diff.added.includes(id) ? "+ " : diff.changed.includes(id) ? "~ " : "  ");
  if (design.approval !== null && diff !== null) {
    lines.push(`前回の承認 (${formatTime(design.approval.approvedAt)} ${design.approval.by}) からの変更: ${describeDiff(diff)}`);
    lines.push("  (+ は追加、~ は変更した行)");
    lines.push("");
  }
  if (premise.purpose.length > 0) {
    lines.push("目的:");
    for (const line of premise.purpose) lines.push(`  ${line}`);
  }
  if (premise.outOfScope.length > 0) {
    lines.push("やらないこと:");
    for (const line of premise.outOfScope) lines.push(`  ${line}`);
  }
  const rules = premise.items.filter((i) => i.kind === "rule");
  const scenarios = premise.items.filter((i) => i.kind === "scenario");
  if (rules.length > 0) {
    lines.push("業務ルール:");
    for (const item of rules) lines.push(`${mark(item.id)}${item.id}  ${itemText(item)}${item.check === null ? "" : `  [確かめ方: ${item.check === "" ? "未定" : item.check}]`}`);
  }
  if (scenarios.length > 0) {
    lines.push("操作の場面:");
    for (const item of scenarios) {
      // 場面の名前を ID の行に、前提・操作・期待する結果を 1 つずつ下の行に (人が上から読めるように)
      const body = item.fields.filter((f) => f.value !== "" && !f.name.includes("確かめ方"));
      const [first, ...rest] = body;
      const indent = " ".repeat(item.id.length + 4);
      lines.push(`${mark(item.id)}${item.id}  ${first?.value ?? ""}${item.check === null ? "" : `  [確かめ方: ${item.check === "" ? "未定" : item.check}]`}`);
      for (const f of rest) lines.push(`${indent}${f.name}: ${f.value}`);
    }
  }
  if (diff !== null && diff.removed.length > 0) lines.push(`(消えた ID: ${diff.removed.join(", ")}。やめたルール・場面は消さずに「廃止」と書くのが決まりです)`);
  return lines;
}

function approverName(root: string): string {
  return (
    gitUserName(root) ??
    (() => {
      try {
        return userInfo().username;
      } catch {
        return "(不明)";
      }
    })()
  );
}

export type NextResult =
  | { kind: "approved"; design: FlowDesign }
  | { kind: "declined" }
  | { kind: "nothing" }
  | { kind: "error"; message: string };

export interface NextOptions {
  /** 承認するか聞く (端末か watch の画面) */
  confirm: (question: string) => Promise<boolean>;
  now?: Date;
}

/** 承認を待っている前提を見せて、承認を聞く。name は設計書のファイル名 (.md は省略可) */
export async function runFlowNext(root: string, name: string | undefined, options: NextOptions): Promise<NextResult> {
  const lookup = lookupFlow(root);
  if (lookup.kind === "no-docs") return { kind: "error", message: lookup.message };
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  const { designs, docs } = lookup;
  let target: FlowDesign | undefined;
  if (name !== undefined) {
    const wanted = name.replace(/\\/g, "/").split("/").pop()?.replace(/\.md$/i, "").toLowerCase() ?? "";
    const entry = docs.design.find((e) => basename(e.relativePath).replace(/\.md$/i, "").toLowerCase() === wanted);
    if (entry === undefined) return { kind: "error", message: `設計書が見つかりません: ${name} (${docs.config.design}/ の直下のファイル名で指定してください)` };
    target = designs.find((d) => d.entry === entry);
    if (target === undefined) {
      return { kind: "error", message: `${basename(entry.relativePath)} には業務ルール・場面の ID (表の最初の列の R-1 / S-1) がないため、承認する前提がありません` };
    }
    if (target.state === "approved") {
      out(`${basename(entry.relativePath)} の前提は承認済みです (${target.approval === null ? "" : `${formatTime(target.approval.approvedAt)} ${target.approval.by}`})`);
      return { kind: "nothing" };
    }
  } else {
    const waiting = designs.filter((d) => d.state !== "approved");
    if (waiting.length === 0) {
      out(designs.length === 0 ? "業務ルール・場面の ID のある設計書がないため、承認する前提はありません" : "承認を待っている前提はありません");
      return { kind: "nothing" };
    }
    if (waiting.length > 1) {
      return {
        kind: "error",
        message: `承認を待っている前提が ${waiting.length} つあります。${FLOW_COMMAND} next <設計書> で指定してください: ${waiting.map((d) => basename(d.entry.relativePath)).join(", ")}`,
      };
    }
    target = waiting[0] as FlowDesign;
  }
  const fileName = basename(target.entry.relativePath);
  out("");
  outEmphasis(`━━ ${fileName} の前提 (${target.entry.relativePath})`);
  for (const line of describePremiseForApproval(target)) out(line);
  const errors = target.premise.problems.filter((p) => p.severity === "error");
  const warnings = target.premise.problems.filter((p) => p.severity === "warning");
  if (errors.length > 0) {
    out("");
    for (const p of errors) err(`✗ ${p.message}`);
    return { kind: "error", message: "このままでは承認できません (上の点を設計書で直してください。AI チャットに貼れば直した changes.md を出します)" };
  }
  out("");
  const status = target.entry.status;
  if (status?.status === "draft" || (status !== undefined && status.blocking > 0)) {
    out(`! 設計書はまだ draft です (必須の確認事項 ${status.blocking} 件が未回答)。答えを待たずに承認するなら、確認事項の扱いを決めてからにしてください`);
  }
  for (const p of warnings) out(`! ${p.message}`);
  if (status?.status === "draft" || warnings.length > 0 || (status !== undefined && status.blocking > 0)) out("");
  out("承認すると、次の " + PACK_COMMAND + " から実装の段 (full) になります。後でこの一覧が変われば承認は外れ、承認し直すまで前提の段に戻ります");
  const yes = await options.confirm(`${fileName} の前提を承認して、実装に進めますか?`);
  if (!yes) {
    out("承認しませんでした (前提の段のままです)");
    return { kind: "declined" };
  }
  const now = options.now ?? new Date();
  recordPremiseApproval(root, target.entry.relativePath, {
    fingerprint: target.fingerprint,
    approvedAt: now.toISOString(),
    by: approverName(root),
    items: storedItems(target.premise),
    purpose: target.premise.purpose,
    outOfScope: target.premise.outOfScope,
  });
  outEmphasis(`✓ ${fileName} の前提を承認しました (指紋 ${target.fingerprint.slice(0, 12)})。次の ${PACK_COMMAND} から実装の段になります`);
  return { kind: "approved", design: target };
}

/** watch の結果の後に出す 1 行 (承認を待っていて、必須の確認事項が無い前提があるとき。無ければ null) */
export function describeApprovalHint(root: string): string | null {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") return null;
    const ready = lookup.designs.filter((d) => isPendingDesign(d.entry) && (d.entry.status?.blocking ?? 0) === 0 && d.entry.status?.status !== "draft");
    if (ready.length === 0) return null;
    return `前提がそろった設計書があります: ${ready.map((d) => basename(d.entry.relativePath)).join(", ")} (n Enter か ${FLOW_COMMAND} next で一覧を見て承認すると、実装に進みます)`;
  } catch {
    return null;
  }
}

const HELP = `使い方:
  ${FLOW_COMMAND} [status]            設計書ごとの段 (前提 / 実装) と前提の承認の状態
  ${FLOW_COMMAND} next [<設計書>]      承認を待っている前提 (目的・やらないこと・業務ルール・場面) を見せ、
                                    y で承認して実装に進める (watch の画面では n Enter)
オプション:
  --root <dir>   プロジェクトのルート (既定はカレントから探す)`;

export async function flowCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { root: { type: "string" } },
    allowPositionals: true,
  });
  const [sub = "status", ...rest] = positionals;
  const root = findProjectRoot(process.cwd(), values.root);
  if (sub === "status") {
    if (rest.length > 0) {
      err(HELP);
      return 1;
    }
    const lookup = lookupFlow(root);
    if (lookup.kind === "no-docs") {
      err(`${TOOL_NAME}: ${lookup.message}`);
      return 1;
    }
    return printStatus(lookup);
  }
  if (sub === "next") {
    if (rest.length > 1) {
      err(HELP);
      return 1;
    }
    const result = await runFlowNext(root, rest[0], {
      // 人の承認は端末からだけ受け付ける (パイプからの y で通さない)
      confirm: async (question) => {
        if (process.stdin.isTTY !== true) {
          err(`${TOOL_NAME}: 前提の承認は端末から行ってください (端末から実行されていないため承認しません)`);
          return false;
        }
        return confirmOnTerminal(question);
      },
    });
    if (result.kind === "error") {
      err(`${TOOL_NAME}: ${result.message}`);
      return 1;
    }
    return result.kind === "declined" ? 1 : 0;
  }
  err(`${TOOL_NAME}: ${FLOW_COMMAND} のサブコマンドは status / next です: ${sub}`);
  err(HELP);
  return 1;
}
