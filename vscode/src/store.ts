/**
 * 使ったことのあるプロジェクトの一覧。VS Code の拡張ごとの保存場所に JSON で置き、どの窓からも同じものを見る
 * (窓ごとの設定ではほかの窓の変更が届かないため)。
 * ほかのプロジェクトのフォルダーは見に行かない (つながっていないネットワークドライブで VS Code が止まるため)。
 * パックを作った時刻はここに控えておく
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { samePath, type Project } from "./project.ts";

export interface KnownProject extends Project {
  root: string;
  /** パックを作った時刻 (作っていなければ null) */
  packedAt: number | null;
}

const LIMIT = 12;

/**
 * いちばん後にパックを作ったのがこのプロジェクトか。changes.md は、それを当てる
 * @param packedAt このプロジェクトのパックの時刻 (無ければ null)
 */
export function isLastPacked(root: string, packedAt: number | null, known: readonly KnownProject[]): boolean {
  if (packedAt === null) return false;
  return known.every((k) => samePath(k.root, root) || k.packedAt === null || k.packedAt <= packedAt);
}

export class ProjectStore {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** 新しく使ったものから */
  list(): KnownProject[] {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.path, "utf8"));
    } catch {
      return [];
    }
    return Array.isArray(value) ? value.flatMap((v) => readEntry(v) ?? []) : [];
  }

  remember(project: Project, root: string, packedAt: number | null): void {
    const all = this.list();
    const same = all.find((k) => samePath(k.folder, project.folder));
    const entry: KnownProject = { ...project, root, packedAt: packedAt ?? same?.packedAt ?? null };
    this.write([entry, ...all.filter((k) => k !== same)].slice(0, LIMIT));
  }

  forget(folder: string): void {
    this.write(this.list().filter((k) => !samePath(k.folder, folder)));
  }

  private write(entries: readonly KnownProject[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(entries, null, 2), "utf8");
    renameSync(temp, this.path);
  }
}

function readEntry(value: unknown): KnownProject | null {
  if (typeof value !== "object" || value === null) return null;
  const { folder, target, root, packedAt } = value as Record<string, unknown>;
  if (typeof folder !== "string" || typeof root !== "string") return null;
  return {
    folder,
    root,
    packedAt: typeof packedAt === "number" ? packedAt : null,
    ...(typeof target === "string" ? { target } : {}),
  };
}
