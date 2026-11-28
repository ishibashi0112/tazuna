/**
 * 開発の流れ (tazuna flow) の承認の記録。状態ディレクトリの flow.json (v0.31.0)。
 *
 * changes.md は状態ディレクトリを変更できない (0.22.1) ので、AI の回答が承認を書くことはない。
 * ただし状態ディレクトリはリポジトリに同梱され得る非信頼入力なので、読んだものは形を確かめてから使う
 * (形の合わない記録は「承認なし」として扱う)
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoredItem } from "../core/flow.ts";
import { stateDir } from "./history.ts";

export const FLOW_FILE = "flow.json";
const FLOW_FORMAT = 1;
/** 1 つの設計書に残す前の承認の数 */
const HISTORY_MAX = 50;

export interface PremiseApproval {
  /** premiseFingerprint (sha256 の 16 進) */
  fingerprint: string;
  approvedAt: string;
  by: string;
  /** 承認したときの行 (次に承認し直すとき、変わった所を見せる) */
  items: StoredItem[];
  purpose: string[];
  outOfScope: string[];
}

export interface FlowDesignState {
  premise: PremiseApproval | null;
  /** 前の承認 (新しいものが後) */
  history: Array<{ fingerprint: string; approvedAt: string; by: string }>;
}

export interface FlowState {
  /** キーは設計書のルート相対パス (`/` 区切り) */
  designs: Record<string, FlowDesignState>;
}

export function flowStatePath(root: string): string {
  return join(stateDir(root), FLOW_FILE);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const isFingerprint = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function readApproval(raw: unknown): PremiseApproval | null {
  if (!isObject(raw)) return null;
  const { fingerprint, approvedAt, by, items, purpose, outOfScope } = raw;
  if (!isFingerprint(fingerprint) || typeof approvedAt !== "string" || typeof by !== "string") return null;
  if (!isStringArray(purpose) || !isStringArray(outOfScope) || !Array.isArray(items)) return null;
  const stored: StoredItem[] = [];
  for (const item of items) {
    if (!isObject(item) || typeof item["id"] !== "string" || typeof item["text"] !== "string") return null;
    stored.push({ id: item["id"], text: item["text"] });
  }
  return { fingerprint, approvedAt, by, items: stored, purpose, outOfScope };
}

/** 記録を読む。無い・読めない・形が違うものは空 (記録が壊れていれば warning を返す) */
export function readFlowState(root: string): { state: FlowState; warning: string | null } {
  let text: string;
  try {
    text = readFileSync(flowStatePath(root), "utf8");
  } catch {
    return { state: { designs: {} }, warning: null };
  }
  const broken = { state: { designs: {} }, warning: `${FLOW_FILE} の形が違うため、前提の承認は無いものとして扱います` };
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return broken;
  }
  if (!isObject(raw) || raw["format"] !== FLOW_FORMAT || !isObject(raw["designs"])) return broken;
  // キーは非信頼入力 (__proto__ などで Object の性質を変えさせない)
  const designs: Record<string, FlowDesignState> = Object.create(null) as Record<string, FlowDesignState>;
  for (const [path, value] of Object.entries(raw["designs"])) {
    if (!isObject(value)) continue;
    const premise = value["premise"] === null ? null : readApproval(value["premise"]);
    const history = Array.isArray(value["history"])
      ? value["history"].filter(
          (h): h is { fingerprint: string; approvedAt: string; by: string } =>
            isObject(h) && isFingerprint(h["fingerprint"]) && typeof h["approvedAt"] === "string" && typeof h["by"] === "string",
        )
      : [];
    designs[path] = { premise, history };
  }
  return { state: { designs }, warning: null };
}

/** 承認を記録する (前の承認は history に移す)。別名に書いてから置き換える */
export function recordPremiseApproval(root: string, designPath: string, approval: PremiseApproval): void {
  const { state } = readFlowState(root);
  const current = state.designs[designPath];
  const history = [...(current?.history ?? [])];
  if (current?.premise != null) {
    history.push({ fingerprint: current.premise.fingerprint, approvedAt: current.premise.approvedAt, by: current.premise.by });
  }
  state.designs[designPath] = { premise: approval, history: history.slice(-HISTORY_MAX) };
  const dir = stateDir(root);
  mkdirSync(dir, { recursive: true });
  const path = flowStatePath(root);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ format: FLOW_FORMAT, ...state }, null, 2)}\n`, "utf8");
  renameSync(temp, path);
}
