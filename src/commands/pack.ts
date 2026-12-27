/**
 * tazuna pack — コードベースを AI チャットに渡す 1 ファイル(repomix 互換のパック)と、
 * チャット本文に貼る指示テキスト(.prompt.md)を作る(旧 slnmix)。
 *
 * .sln / .vbproj / .csproj の論理構成(Link・DependentUpon 解決済み)か、設定ファイルの extraRoots に宣言した
 * ディレクトリ(kind: "generic")に基づく。解析・出力は src/pack/ のコアが担い、ここは引数処理とファイル I/O。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { INIT_COMMAND, PACK_COMMAND, TOOL_NAME } from "../brand.ts";
import { writeClipboardSync } from "../infra/clipboard.ts";
import { err } from "../infra/term.ts";
import { maskCredentials } from "../core/mask.ts";
import { PROCEDURE_VERSION, renderBuiltinProcedure } from "../pack/assets/procedure.ts";
import { describeAutoTests, detectAutoTests } from "../pack/autoTests.ts";
import { describeDbSchema, resolveDbSchema } from "../pack/dbSchema.ts";
import { buildDesignerFileMatcher } from "../pack/designerFileFilter.ts";
import { describeDocs, docsReadmePath, isBuiltinDocsReadme, packDocs, resolveDocs } from "../pack/docs.ts";
import { collectFollowUp } from "./follow-up.ts";
import { recordSeen } from "./spec-sync.ts";
import { PASTE_LIMIT_CHARS, planHandoff } from "../pack/handoff.ts";
import { initConfig } from "../pack/initConfig.ts";
import { describeCreatedGenericConfig, findRepositoryRoot, GENERATED_OUTPUTS } from "../pack/initProject.ts";
import { initDocs } from "../pack/initDocs.ts";
import { describeInstruction, resolveInstructionFile } from "../pack/instructionFile.ts";
import {
  assembleOutput,
  buildPromptText,
  type OutputTail,
  resolveProcedure,
  resolveTask,
} from "../pack/procedureFile.ts";
import { DOC_TEMPLATES_DIR } from "../pack/assets/docTemplates.ts";
import { buildRepomixOutput, formatLabelCounts, type RepomixSource } from "../pack/services/repomixExporter.ts";
import { CONFIG_FILE_NAME, configFileNameIn, LEGACY_CONFIG_FILE_NAME, loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { projectLanguageOf, type ProjectLanguage } from "../pack/projectLanguage.ts";
import { parseSln } from "../pack/slnParser.ts";
import { parseVbproj } from "../pack/vbprojParser.ts";
import {
  createGitignoreEvaluator,
  fileSizeOf,
  findTargetQuietly,
  FS_DEPS,
  isDirectoryPath,
  isFilePath,
  listDirectoryFilesForInit,
  listDirectoryNames,
  listGitFiles,
  listPackableGitFiles,
  printDiagnostics,
  readFileHead,
  readSourceTextFile,
  resolveTargetAndRoot,
  withoutOwnFiles,
} from "./pack-io.ts";

export const PACK_USAGE = `使い方:
  ${PACK_COMMAND} [<solution.sln | project.vbproj | project.csproj | ディレクトリ>] [オプション]

  入力を省略するとカレントディレクトリ(ディレクトリ指定ならその直下)の
  *.sln を自動検出します(なければ *.vbproj / *.csproj。複数ある場合は候補を表示)。
  その場所の設定ファイル(${CONFIG_FILE_NAME}。旧名の ${LEGACY_CONFIG_FILE_NAME} も読みます)に
  "target": "dotnet/App.sln" があればそれを使います。同じ設定が "kind": "generic" なら
  .sln / .vbproj / .csproj を探さず、git が管理しているファイル(extraRoots を書けば、宣言した
  ディレクトリだけ)でパックします(.sln の無いプロジェクト。${INIT_COMMAND} で作成)。

  ルート(<file path> の基準。設定ファイル・protocol.md・docs/・出力先もここ)は
  --root > 入力のディレクトリから上に向かって最初に見つかる設定ファイルの場所
  (.git のあるディレクトリより上には行かない)> 上に向かって最初の .git の場所 >
  入力と同じ場所、の順です(変更を当てる ${TOOL_NAME} と同じ決め方)。

オプション:
  -o, --output <file>   出力先(既定: ルートの repomix-output.xml)
      --root <dir>      ルートを明示する(入力はその配下にあること)
      --stdout          ファイルではなく標準出力へ書く(BOM なし)
      --include-designer  Designer 関連ファイル(*.Designer.vb / *.Designer.cs 等)を原文のまま含める
      --include-designer-file <名前|パターン>
                        指定した Designer 関連ファイルだけ原文のまま含める
                        (複数指定可。* をワイルドカードに使える。ファイル名
                        または論理パスに全体一致)
      --no-ui-summary   Designer.vb / Designer.cs からの UI サマリー(<ui_summary>)生成を無効化
      --no-mask         認証情報の自動マスク([MASKED] 置換)を無効化
      --no-strict-mask  高エントロピー文字列(ランダム英数字列)の機械的マスクを無効化
      --no-gitignore    .gitignore / .repomixignore による除外を無効化
      --legacy-paths    <file path> を旧形式(プロジェクト名\\論理パス)にする(廃止予定)
      --include-generated
                        生成コード(generatedDirs)の原文を含める(既定は除外し
                        <contract_summary> で代替)
      --instruction-file <path>
                        出力末尾に <instruction> として連結する規約文ファイルを明示指定
                        (既定: 内蔵の規約文。ルートに protocol.md を置くとそれを使う)
      --no-instruction  規約文(<instruction>)を出さない
      --task <file|text>  依頼内容を <task> として同梱する。ファイルが存在すれば
                        読み込み、なければ文字列として扱う
      --init-docs       docs/ 連携だけを設定する(${INIT_COMMAND} に含まれる)
      --init-config     .sln の無いプロジェクト向けの ${CONFIG_FILE_NAME}
                        (kind: "generic"。拡張子を見て include / exclude を書く)
                        だけを作る(${INIT_COMMAND} に含まれる)
      --procedure-file <path>
                        作業手順文を明示指定(既定: ルートの procedure.md。なければ内蔵既定文)
      --no-procedure    <procedure> を出さない
      --print-procedure 内蔵の作業手順文を標準出力に書いて終了
      --prompt-output <file>
                        チャット本文に貼る指示テキストの出力先(既定: パックと同じ場所の
                        <出力名>.prompt.md。--stdout のときは指定時のみ書く)
      --no-prompt       本文用の指示テキストを書かない
      --print-prompt    本文用の指示テキストを標準出力に書いて終了(パックは作らない)
      --no-clip         Copilot Chat に貼るものをクリップボードに入れない

M365 Copilot Chat への渡し方:
  実行後、貼るものがクリップボードに入っています(--no-clip で無効)。
  パックが約 120K 文字以内ならパック全体が入るので、本文に貼って送信するだけ。
  超えるときは本文用テキスト(<出力名>.prompt.md と同じ)が入るので、パック
  (repomix-output.xml)を添付し、本文に貼って送信する。添付ファイル内の指示は
  Copilot が「埋め込み指示」として無視するため、手順文・規約文は本文側で渡す
`;


/** パックの出力パスから本文用テキストの既定パスを作る(拡張子を .prompt.md に) */
function defaultPromptPath(outputPath: string): string {
  const ext = path.extname(outputPath);
  const base = ext === "" ? outputPath : outputPath.slice(0, -ext.length);
  return `${base}.prompt.md`;
}

/**
 * --print-procedure 用: 入力(省略時は自動検出)のプロジェクトの言語。診断は出さない
 * (手順文を標準出力に書くだけのため)。入力が見つからなければ undefined(Visual Basic の文面)
 */
function languagesForPrint(input: string | undefined): ProjectLanguage[] | undefined {
  const targetPath = findTargetQuietly(input);
  if (targetPath === undefined) {
    return undefined;
  }
  if (!/\.sln$/i.test(targetPath)) {
    const language = projectLanguageOf(targetPath);
    return language === undefined ? undefined : [language];
  }
  const content = readSourceTextFile(targetPath);
  if (content === undefined) {
    return undefined;
  }
  return parseSln(content, targetPath, FS_DEPS).projects.map((project) => project.language);
}

/** 入力(.sln / .vbproj / .csproj)から RepomixSource[] を組み立てる */
function collectSources(targetPath: string): RepomixSource[] {
  const content = readSourceTextFile(targetPath);
  if (content === undefined) {
    throw new Error(`ファイルを読み込めません: ${targetPath}`);
  }

  if (/\.sln$/i.test(targetPath)) {
    const slnResult = parseSln(content, targetPath, FS_DEPS);
    printDiagnostics(path.basename(targetPath), slnResult.diagnostics);
    const sources: RepomixSource[] = [];
    for (const project of slnResult.projects) {
      if (!project.exists) {
        err(`[warning] プロジェクトが見つかりません(スキップ): ${project.absolutePath}`);
        continue;
      }
      const xml = readSourceTextFile(project.absolutePath);
      if (xml === undefined) {
        err(`[error] プロジェクトを読み込めません(スキップ): ${project.absolutePath}`);
        continue;
      }
      const parseResult = parseVbproj(xml, project.absolutePath, FS_DEPS);
      printDiagnostics(project.name, parseResult.diagnostics);
      sources.push({ label: project.name, parseResult });
    }
    return sources;
  }

  const parseResult = parseVbproj(content, targetPath, FS_DEPS);
  const label = path.basename(targetPath).replace(/\.(vbproj|csproj)$/i, "");
  printDiagnostics(label, parseResult.diagnostics);
  return [{ label, parseResult }];
}

/**
 * 0.46.0 で無くしたオプション。前の版の打ち方で止まらないように、受け取って 1 行で知らせ、ふつうのパックを作る
 * (意味はチャットで頼めば同じことができる)
 */
const REMOVED_OPTIONS = {
  mode: { type: "string" },
  design: { type: "string" },
  plan: { type: "string" },
  adopt: { type: "string" },
  spec: { type: "string", multiple: true },
  quick: { type: "boolean" },
  sync: { type: "boolean" },
} as const;

function removedOptionNote(used: readonly string[]): string {
  const how = used.some((name) => name === "sync" || name === "spec")
    ? "仕様書を今のコードに合わせるときは、チャットで「仕様書を今のコードに合わせて」と頼んでください"
    : used.includes("plan")
      ? "決まった方針があれば --task <file> で渡すか、チャットに書いてください"
      : "先に相談したいときは、チャットに「まず相談したい」と書いてください";
  return `注記: ${used.map((name) => `--${name}`).join(" / ")} は ${TOOL_NAME} 0.46.0 で無くなりました。無視してふつうのパックを作ります(${how})`;
}

export function packCommand(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      output: { type: "string", short: "o" },
      stdout: { type: "boolean", default: false },
      "include-designer": { type: "boolean", default: false },
      "include-designer-file": { type: "string", multiple: true },
      "no-ui-summary": { type: "boolean", default: false },
      "no-mask": { type: "boolean", default: false },
      "no-strict-mask": { type: "boolean", default: false },
      "no-gitignore": { type: "boolean", default: false },
      "legacy-paths": { type: "boolean", default: false },
      root: { type: "string" },
      "include-generated": { type: "boolean", default: false },
      "instruction-file": { type: "string" },
      task: { type: "string" },
      "init-docs": { type: "boolean", default: false },
      "init-config": { type: "boolean", default: false },
      "procedure-file": { type: "string" },
      "no-procedure": { type: "boolean", default: false },
      "no-instruction": { type: "boolean", default: false },
      "print-procedure": { type: "boolean", default: false },
      "prompt-output": { type: "string" },
      "no-prompt": { type: "boolean", default: false },
      "print-prompt": { type: "boolean", default: false },
      "no-clip": { type: "boolean", default: false },
      ...REMOVED_OPTIONS,
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    process.stdout.write(PACK_USAGE);
    return 0;
  }

  const removed = Object.keys(REMOVED_OPTIONS).filter((name) => values[name as keyof typeof REMOVED_OPTIONS] !== undefined);
  if (removed.length > 0) {
    err(removedOptionNote(removed));
  }
  if (values["print-procedure"]) {
    // カレント(または --root)の設定が kind: "generic" なら generic 向けの文面にする
    const printRoot = path.resolve(process.cwd(), values.root ?? ".");
    const printConfig = loadSlnmixConfig(printRoot, { readTextFile: readSourceTextFile });
    process.stdout.write(
      renderBuiltinProcedure({
        docs: "placeholder",
        tests: "placeholder",
        layout: printConfig.config.kind,
        // C# のプロジェクトがあれば C# の語句にする(入力が見つからなければ Visual Basic)
        languages: printConfig.config.kind === "generic" ? undefined : languagesForPrint(positionals[0]),
      }),
    );
    return 0;
  }
  // .sln の無いプロジェクト向けの設定ファイルを作る(入力の解決より前。.sln は無い前提)
  if (values["init-config"]) {
    const initRoot = path.resolve(process.cwd(), values.root ?? positionals[0] ?? ".");
    const result = initConfig(
      initRoot,
      {
        isDirectory: isDirectoryPath,
        isFile: isFilePath,
        listFileNames: FS_DEPS.listFileNames,
        writeTextFile: (p, content) => fs.writeFileSync(p, content, "utf8"),
        listPackableGitFiles: (rootDir) =>
          listPackableGitFiles(
            rootDir,
            GENERATED_OUTPUTS.map((name) => path.join(rootDir, name)),
          ),
        listDirectoryFiles: listDirectoryFilesForInit,
        listDirectoryNames,
        readHead: readFileHead,
      },
      { gitRepository: findRepositoryRoot(initRoot, (p) => fs.existsSync(p)) !== undefined },
    );
    if (result.kind === "error") {
      err(result.message);
      return 1;
    }
    if (result.kind === "kept") {
      err(`既存: ${result.path}(変更なし)`);
      return 0;
    }
    err(`作成: ${result.path}`);
    for (const line of describeCreatedGenericConfig(result, path.basename(result.path))) {
      err(`  ${line}`);
    }
    err(
      result.roots.length === 0
        ? `以後は同じ場所で npx ${PACK_COMMAND} を実行すると、git が管理しているファイル${
            result.plan === undefined ? "" : "のうち include に一致するもの"
          }でパックと本文用テキストを作ります。`
        : `以後は同じ場所で npx ${PACK_COMMAND} を実行すると、extraRoots のディレクトリだけでパックと本文用テキストを作ります。対象を増やすときは extraRoots に path を追記してください。`,
    );
    return 0;
  }

  if (positionals.length > 1) {
    err(`${PACK_COMMAND} に渡せる入力は 1 つだけです。`);
    return 1;
  }
  const resolved = resolveTargetAndRoot(positionals[0], values.root, { legacyPaths: values["legacy-paths"] });
  if (resolved.kind === "error") {
    err(resolved.message);
    if (resolved.usageHint) {
      err(`\n使い方は ${PACK_COMMAND} --help を参照してください。`);
    }
    return 1;
  }
  const { targetPath, rootDir } = resolved;

  // docs/ 連携の初回セットアップ(パックは作らない)
  if (values["init-docs"]) {
    const result = initDocs(rootDir, {
      exists: (p) => fs.existsSync(p),
      readTextFile: readSourceTextFile,
      writeTextFile: (p, content) => fs.writeFileSync(p, content, "utf8"),
      makeDirectory: (p) => fs.mkdirSync(p, { recursive: true }),
    });
    for (const item of result.created) {
      err(`作成: ${item}`);
    }
    for (const item of result.kept) {
      err(`既存: ${item}(変更なし)`);
    }
    for (const message of result.errors) {
      err(`[error] ${message}`);
    }
    if (result.errors.length === 0) {
      err(
        `docs/ 連携を有効にしました。以後は npx ${PACK_COMMAND} で作るパックに文書が入り、仕様書は AI がコードと一緒に直します。`,
      );
    }
    return result.errors.length === 0 ? 0 : 1;
  }

  const sources = targetPath === undefined ? [] : collectSources(targetPath);
  if (targetPath !== undefined && sources.length === 0) {
    err("出力対象のプロジェクトがありません。");
    return 1;
  }

  // Designer の含め方: --include-designer-file(選択)> --include-designer(全件)
  // (generic 構成では Designer が無いので指定は無視する)
  const designerFilePatterns = values["include-designer-file"] ?? [];
  let includeSensitive: boolean | ((logicalPath: string) => boolean) = values["include-designer"];
  if (targetPath === undefined && (designerFilePatterns.length > 0 || values["include-designer"])) {
    err('[warning] kind: "generic" の構成では --include-designer / --include-designer-file は無視します');
  } else if (designerFilePatterns.length > 0) {
    if (values["include-designer"]) {
      err("[warning] --include-designer-file の指定があるため --include-designer(全件)は無視します");
    }
    includeSensitive = buildDesignerFileMatcher(designerFilePatterns);
    // パターンの打ち間違いに気づけるよう、どの Designer にも一致しなければ警告する
    const sensitivePaths = sources.flatMap((source) =>
      source.parseResult.items.filter((item) => item.isSensitive).map((item) => item.logicalPath),
    );
    for (const pattern of designerFilePatterns) {
      if (!sensitivePaths.some(buildDesignerFileMatcher([pattern]))) {
        err(`[warning] --include-designer-file に一致する Designer 関連ファイルがありません: ${pattern}`);
      }
    }
  }

  // 設定ファイルはルートから読む(物理パス・protocol.md / procedure.md・.gitignore・docs/ も同じ基準)
  const configResult = loadSlnmixConfig(rootDir, { readTextFile: readSourceTextFile });
  const configName = configFileNameIn(rootDir, isFilePath);
  printDiagnostics(configName, configResult.diagnostics);
  const config = configResult.config;
  const layout = targetPath === undefined ? "generic" : "solution";
  // generic 構成で extraRoots が無ければ、git が管理しているファイルを対象にする(設計書 §25.7)
  let gitFiles: string[] | undefined;
  if (layout === "generic" && config.extraRoots.length === 0) {
    const listed = listGitFiles(rootDir);
    if (!listed.ok) {
      err(
        `git が管理しているファイルを一覧できません(${listed.message})。git のリポジトリで実行するか、${configName} の extraRoots に対象のディレクトリを書いてください(例: { "path": "src", "kind": "src" })。`,
      );
      return 1;
    }
    // パック自身の出力(前回の分)は入れない(.gitignore に書いていなくても。本家 repomix と同じ)
    const defaultOutput = path.join(rootDir, "repomix-output.xml");
    const outputFile = path.resolve(values.output ?? defaultOutput);
    gitFiles = withoutOwnFiles(rootDir, listed.files, [
      defaultOutput,
      defaultPromptPath(defaultOutput),
      outputFile,
      values["prompt-output"] === undefined ? defaultPromptPath(outputFile) : path.resolve(values["prompt-output"]),
    ]);
  }
  if (layout === "solution" && config.kind === "generic") {
    err(
      `[warning] ${configName} は kind: "generic" ですが、入力に .sln / .vbproj / .csproj が指定されたため従来どおり論理構成で出力します`,
    );
  }
  if (config.sources.length > 0) {
    const parts = [gitFiles !== undefined ? "git が管理しているファイル" : `extraRoots ${config.extraRoots.length} 件`];
    if (gitFiles !== undefined && config.include !== undefined) {
      parts.push(`include ${config.include.length} 件`);
    }
    if (gitFiles !== undefined && config.exclude.length > 0) {
      parts.push(`exclude ${config.exclude.length} 件`);
    }
    if (config.contractSchema !== undefined) {
      parts.push(`契約スキーマ ${config.contractSchema}`);
    }
    if (config.generatedDirs.length > 0) {
      parts.push(`生成コード ${config.generatedDirs.length} ディレクトリ`);
    }
    err(`設定: ${config.sources.join(", ")}(${parts.join(" / ")})`);
  }

  // 文書(<docs>)と DB のテーブル定義(<db_schema>)。git が管理しているファイルを対象にするときは、
  // これらに入るファイルを <file> に重ねて入れない
  const docsRead =
    config.docs === undefined
      ? undefined
      : resolveDocs(rootDir, config.docs, { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames });
  const dbSchema = resolveDbSchema(rootDir, { readTextFile: readSourceTextFile });
  const shownElsewhere = new Map<string, string>();
  for (const entry of docsRead === undefined ? [] : packDocs(docsRead)) {
    shownElsewhere.set(entry.relativePath.toLowerCase(), "<docs>");
  }
  // 済んだ設計書 (前の版の status=done) は <docs> にも <file> にも入れない (コードと食い違ったまま AI に届かないように)
  for (const entry of docsRead?.closed ?? []) {
    shownElsewhere.set(entry.relativePath.toLowerCase(), "済んだ設計書(status=done)のためパックに入れない");
  }
  // init が書いた docs/README.md は人向けの説明 (AI には手順文で伝える)。0.42.0 までの版が書いたものには
  // 無くなった承認の流れが書いてあり AI を迷わせるので、どの版のものも <file> に入れない (0.44.0)
  if (config.docs !== undefined) {
    const readme = docsReadmePath(config.docs);
    const readmeText = readSourceTextFile(path.join(rootDir, ...readme.split("/")));
    if (readmeText !== undefined && isBuiltinDocsReadme(readmeText)) {
      shownElsewhere.set(readme.toLowerCase(), `${TOOL_NAME} の init が書いた docs/ の説明(人向け。AI には手順文で伝える)のためパックに入れない`);
    }
  }
  for (const [kind, template] of Object.entries(docsRead?.templates ?? {})) {
    if (template.source === "file") {
      shownElsewhere.set(`${DOC_TEMPLATES_DIR}/${kind}.md`.toLowerCase(), "<templates>");
    }
  }
  // 前の版のひな型 (設計書・引継ぎ書) の上書きは使わない
  for (const kind of docsRead === undefined ? [] : ["design", "handoff"]) {
    shownElsewhere.set(`${DOC_TEMPLATES_DIR}/${kind}.md`, "前の版のひな型のためパックに入れない");
  }
  if (dbSchema !== undefined) {
    shownElsewhere.set(dbSchema.relativePath.toLowerCase(), "<db_schema>");
  }

  // .gitignore / .repomixignore の尊重(本家 repomix と同じ既定挙動)
  const gitignore = createGitignoreEvaluator(rootDir);

  // パック本文を先に組み立てる。手順文の「自動テスト」の節は、実際に出力する
  // ファイル一覧(と extraRoots の kind)から有無を判定するため(autoTests.ts)
  const output = buildRepomixOutput(
    targetPath === undefined ? path.basename(rootDir) : path.basename(targetPath),
    sources,
    {
      readTextFile: readSourceTextFile,
      ignoreReasonFor: values["no-gitignore"] ? undefined : (absolutePath) => gitignore.ignoreReasonFor(absolutePath),
      listFilesRecursive: FS_DEPS.listFilesRecursive,
      fileSize: fileSizeOf,
    },
    {
      includeSensitive,
      maskCredentials: !values["no-mask"],
      strictMask: !values["no-strict-mask"],
      uiSummary: !values["no-ui-summary"],
      rootDir: values["legacy-paths"] ? undefined : rootDir,
      extraRoots: config.extraRoots,
      gitFiles,
      gitFilesShownElsewhere: (relativePath) => shownElsewhere.get(relativePath.toLowerCase()),
      gitInclude: config.include,
      gitExclude: config.exclude,
      configFileName: configName,
      contractSchema: config.contractSchema,
      contractFile: config.contractFile,
      generatedDirs: config.generatedDirs,
      includeGenerated: values["include-generated"],
      layout,
    },
  );
  printDiagnostics("出力", output.diagnostics);
  // include に一致しないもの(新しく足した言語のファイルなど)に気づけるよう、件数と拡張子を出す
  const filtered = output.gitFilesFiltered;
  if (filtered !== undefined && (filtered.notIncluded > 0 || filtered.excluded > 0)) {
    err(
      `設定で入れていないファイル: ${[
        ...(filtered.notIncluded > 0
          ? [`include に一致しない ${filtered.notIncluded} 件(${formatLabelCounts(filtered.notIncludedByLabel)})`]
          : []),
        ...(filtered.excluded > 0 ? [`exclude に一致 ${filtered.excluded} 件`] : []),
      ].join("、")}`,
    );
  }
  if (layout === "generic" && output.fileCount === 0) {
    err(
      gitFiles !== undefined
        ? `出力対象のファイルがありません(git が管理しているファイルが無いか、すべて除外されました。除外の理由は --stdout の <skipped_files> に出ます)。`
        : `出力対象のファイルがありません(extraRoots の include / exclude と .gitignore を確認してください。除外の理由は --stdout の <skipped_files> に出ます)。`,
    );
    return 1;
  }

  const strict = !values["no-strict-mask"];
  const maskText = (text: string): string => maskCredentials(text, { vbSource: false, strict }).content;
  const transform = values["no-mask"] ? {} : { transform: maskText };

  // docs/ 連携: 仕様書・作業メモ・決まり
  if (docsRead !== undefined) {
    printDiagnostics("docs", docsRead.diagnostics);
    err(`文書: ${describeDocs(docsRead)}`);
  }

  // 自動テストの有無(手順文に「自動テスト」の節を入れるか)
  const autoTests = detectAutoTests(output.filePaths, config.extraRoots);
  if (autoTests.present) {
    err(`自動テスト: ${describeAutoTests(autoTests)}`);
  }

  // DB のテーブル定義: ルートの docs/db/schema.md(tazuna-db schema の出力)があればパックに <db_schema> を入れる
  if (dbSchema !== undefined) {
    err(`DB のテーブル定義: ${describeDbSchema(dbSchema)}`);
  }

  // 前の変更の残り(コードに追いついていない仕様書・残ったコメント)を <follow_up> で書き添える
  const followUp = collectFollowUp(rootDir, docsRead);
  if (followUp.summary !== undefined) {
    err(`前の変更の残り: ${followUp.summary}`);
  }

  // 規約文を出力末尾へ連結する(内蔵。ルートの protocol.md は置いたときだけ使う上書き)
  if (values["no-instruction"] && values["instruction-file"] !== undefined) {
    err("--no-instruction と --instruction-file は同時に使えません。");
    return 1;
  }
  const instruction = resolveInstructionFile(
    values["instruction-file"],
    rootDir,
    process.cwd(),
    { readTextFile: readSourceTextFile },
    values["no-instruction"],
  );
  if (instruction.kind === "error") {
    err(instruction.message);
    return 1;
  }

  // 作業手順(<procedure>)・依頼内容(<task>)
  const textDeps = { readTextFile: readSourceTextFile };
  const task = resolveTask(values.task, process.cwd(), textDeps);
  const procedure = resolveProcedure(
    {
      explicitPath: values["procedure-file"],
      disabled: values["no-procedure"],
      docs: docsRead !== undefined,
      tests: autoTests.present,
      layout,
      languages: sources.map((source) => source.parseResult.language),
    },
    rootDir,
    process.cwd(),
    textDeps,
  );
  if (procedure.kind === "error") {
    err(procedure.message);
    return 1;
  }

  // パックの出力先(--stdout のときはファイル名の表示用にのみ使う)
  const outputPath = path.resolve(values.output ?? path.join(rootDir, "repomix-output.xml"));
  const tail: OutputTail = {
    task,
    procedure,
    instruction,
    ...(output.environmentBlock === undefined ? {} : { environment: output.environmentBlock }),
    ...(docsRead === undefined ? {} : { docs: { docs: docsRead, ...transform } }),
    ...(dbSchema === undefined ? {} : { dbSchema, dbSchemaTransform: transform.transform }),
    ...(followUp.block === undefined ? {} : { followUp: followUp.block }),
  };
  const promptText = buildPromptText(tail, path.basename(outputPath));
  if (values["print-prompt"]) {
    if (promptText === undefined) {
      err("本文に貼る指示がありません(--no-procedure かつ --task なし、--no-instruction)。");
      return 1;
    }
    process.stdout.write(promptText);
    return 0;
  }

  // 末尾に <task> / <procedure> / <instruction> など、先頭にリマインダの
  // サンドイッチ配置(チャットの要約処理で末尾が落ちても冒頭が末尾へ誘導する)
  const content = assembleOutput(output.content, tail);
  const instructionNote = describeInstruction(instruction);
  err(instructionNote.line);
  if (instructionNote.warning !== undefined) {
    err(instructionNote.warning);
  }
  if (task.kind === "file") {
    err(`タスク: ${task.path}`);
  } else if (task.kind === "text") {
    err(`タスク: 引数の文字列(${task.content.length} 文字)`);
  } else {
    // 依頼は、パック (か本文用テキスト) を貼った後にチャットで書く
    err("タスク: なし(やりたいことはチャットに書く)");
  }
  if (procedure.kind === "builtin") {
    err(`手順文: 内蔵既定文 v${PROCEDURE_VERSION}`);
  } else if (procedure.kind === "file") {
    err(`手順文: ${procedure.path}`);
  }

  if (values.stdout) {
    process.stdout.write(content);
  } else {
    // BOM 付き UTF-8 で保存(Windows 系ツールのエンコーディング誤判定を防ぐ)
    fs.writeFileSync(outputPath, "﻿" + content, "utf8");
    err(`出力: ${outputPath}`);
  }

  // チャット本文に貼る指示テキスト。添付ファイル内の指示は Copilot が無視するため、
  // 手順文・規約文はこちらを本文に貼ってもらう(--stdout のときは明示指定時のみ)
  let promptPath: string | undefined;
  if (promptText !== undefined && !values["no-prompt"] && (!values.stdout || values["prompt-output"] !== undefined)) {
    promptPath = path.resolve(values["prompt-output"] ?? defaultPromptPath(outputPath));
    fs.writeFileSync(promptPath, "﻿" + promptText, "utf8");
    err(`本文用: ${promptPath}`);
  }

  // AI に渡したコードの指紋を残す (パックの後に手で直したファイルを、仕様書を書いた回にずれとして残すため)
  if (docsRead !== undefined && !values["legacy-paths"]) {
    recordSeen(rootDir, output.filePaths, followUp.bases);
  }

  const maskNote = values["no-mask"] ? "(マスク無効)" : ` / 認証情報マスク ${output.maskedCount} 件`;
  const uiSummaryNote = output.uiSummaryCount > 0 ? ` / UI サマリー ${output.uiSummaryCount} 件` : "";
  const extraNote =
    gitFiles !== undefined || output.extraRootFileCount === 0
      ? ""
      : ` / 追加ルート ${output.extraRootFileCount} 件`;
  const contractNote = output.contractSummaryIncluded ? " / 契約サマリーあり" : "";
  err(
    `${output.fileCount} ファイル / 約 ${Math.max(1, Math.round(output.totalChars / 1000))}K 文字(スキップ ${output.skipped.length} 件${maskNote}${uiSummaryNote}${extraNote}${contractNote})`,
  );

  // Copilot Chat への受け渡し。貼るものをクリップボードに入れておく(設計書 §21)
  const handoff = planHandoff(content, promptText, PASTE_LIMIT_CHARS);
  const clipped =
    !values.stdout && !values["no-clip"] && handoff.kind !== "none" ? writeClipboardSync(handoff.text) : undefined;
  if (clipped !== undefined && !clipped.ok) {
    err(`[warning] クリップボードにコピーできませんでした(${clipped.message})`);
  }
  const limitNote = `貼付上限の目安(約 ${PASTE_LIMIT_CHARS / 1000}K 文字)`;
  if (clipped?.ok === true && handoff.kind === "paste-pack") {
    err(
      `パックが${limitNote}以内なので、パック全体をクリップボードにコピーしました → Copilot Chat の本文に貼って送信してください(添付は不要)`,
    );
  } else if (clipped?.ok === true && handoff.kind === "paste-prompt") {
    err(
      `パックは${limitNote}を超えています → ${path.basename(outputPath)} を添付し、クリップボードにコピーした本文用テキストを本文に貼って送信してください`,
    );
  } else {
    // クリップボードを使わない(--no-clip / --stdout / 失敗)ときは従来の案内
    if (content.length > PASTE_LIMIT_CHARS) {
      err(`パックは${limitNote}を超えています → Copilot Chat には添付で渡してください`);
    } else {
      err(`パックは${limitNote}以内です → 本文に貼れば全文がコンテキストに入ります`);
    }
    if (promptPath !== undefined) {
      err(`添付で渡す場合は ${path.basename(promptPath)} の内容を本文に貼ってください(添付内の指示は Copilot が無視します)`);
    }
  }
  if (promptText !== undefined && promptText.length > PASTE_LIMIT_CHARS) {
    err(
      `[warning] 本文用テキストが約 ${Math.round(promptText.length / 1000)}K 文字で貼付上限の目安を超えています。作業メモ・決まりを短くするか、終わった話を消してください(git に残ります)`,
    );
  }
  return 0;
}

