import * as path from "node:path";
import * as ts from "typescript";

export type TsPathConfig = {
  configDir: string;
  baseUrl: string;
  paths: Record<string, string[]>;
};

export type ModuleResolutionResult =
  | { kind: "external" }
  | { kind: "resolved"; filePath: string; staleRename: boolean }
  | { kind: "ambiguous"; candidates: string[]; reason: string }
  | { kind: "unresolved"; reason: string };

const SUPPORTED_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"] as const;
const INDEX_FILES = SUPPORTED_EXTENSIONS.map((ext) => `index${ext}`);

function normalizePosix(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, "/")).replace(/^\.\//, "");
}

export function parseTsConfigFromSnapshot(
  headFiles: Map<string, string>,
): TsPathConfig | null {
  const configPath = headFiles.has("tsconfig.json")
    ? "tsconfig.json"
    : headFiles.has("jsconfig.json")
      ? "jsconfig.json"
      : null;

  if (!configPath) return null;
  const raw = headFiles.get(configPath);
  if (!raw) return null;

  const parsed = ts.parseConfigFileTextToJson(configPath, raw);
  if (parsed.error || !parsed.config || typeof parsed.config !== "object") {
    return null;
  }

  const compilerOptions = (
    parsed.config as { compilerOptions?: Record<string, unknown> }
  ).compilerOptions;
  if (!compilerOptions || typeof compilerOptions !== "object") {
    return null;
  }

  const configDir = path.posix.dirname(configPath);
  const rawBaseUrl =
    typeof compilerOptions.baseUrl === "string"
      ? compilerOptions.baseUrl
      : ".";
  const baseUrl = normalizePosix(path.posix.join(configDir, rawBaseUrl));

  const paths: Record<string, string[]> = {};
  if (compilerOptions.paths && typeof compilerOptions.paths === "object") {
    for (const [pattern, targets] of Object.entries(
      compilerOptions.paths as Record<string, unknown>,
    )) {
      if (
        Array.isArray(targets) &&
        targets.every((target) => typeof target === "string")
      ) {
        paths[pattern] = targets;
      }
    }
  }

  return { configDir, baseUrl, paths };
}

function tryResolveCandidatePaths(
  baseCandidate: string,
  knownFiles: Set<string>,
): string[] {
  const normalized = normalizePosix(baseCandidate);
  const matches = new Set<string>();

  if (knownFiles.has(normalized)) {
    matches.add(normalized);
  }

  // Handle ESM-style .js / .jsx imports pointing to .ts / .tsx sources
  if (normalized.endsWith(".js") || normalized.endsWith(".jsx")) {
    const stem = normalized.replace(/\.(jsx?)$/, "");
    for (const ext of SUPPORTED_EXTENSIONS) {
      const candidate = `${stem}${ext}`;
      if (knownFiles.has(candidate)) matches.add(candidate);
    }
  }

  for (const ext of SUPPORTED_EXTENSIONS) {
    const candidate = `${normalized}${ext}`;
    if (knownFiles.has(candidate)) matches.add(candidate);
  }

  for (const indexName of INDEX_FILES) {
    const candidate = normalizePosix(path.posix.join(normalized, indexName));
    if (knownFiles.has(candidate)) matches.add(candidate);
  }

  return [...matches];
}

function matchPathAlias(
  specifier: string,
  tsConfig: TsPathConfig,
): string[] {
  let bestPattern: string | null = null;
  let bestPrefixLen = -1;
  let wildcardMatch = "";

  for (const pattern of Object.keys(tsConfig.paths)) {
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) {
      if (specifier === pattern && pattern.length > bestPrefixLen) {
        bestPattern = pattern;
        bestPrefixLen = pattern.length;
        wildcardMatch = "";
      }
      continue;
    }

    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      specifier.length >= prefix.length + suffix.length &&
      prefix.length > bestPrefixLen
    ) {
      bestPattern = pattern;
      bestPrefixLen = prefix.length;
      wildcardMatch = specifier.slice(
        prefix.length,
        specifier.length - suffix.length,
      );
    }
  }

  if (!bestPattern) return [];

  return tsConfig.paths[bestPattern].map((target) => {
    const replaced = target.includes("*")
      ? target.replace("*", wildcardMatch)
      : target;
    return normalizePosix(path.posix.join(tsConfig.baseUrl, replaced));
  });
}

export function resolveModuleSpecifier(params: {
  fromFile: string;
  specifier: string;
  knownFiles: Set<string>;
  renamedPaths: Map<string, string>;
  deletedFiles: Set<string>;
  tsConfig: TsPathConfig | null;
}): ModuleResolutionResult {
  const {
    fromFile,
    specifier,
    knownFiles,
    renamedPaths,
    deletedFiles,
    tsConfig,
  } = params;

  const candidateBases: string[] = [];
  let isInternalCandidate = false;

  if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") {
    isInternalCandidate = true;
    const fromDir = path.posix.dirname(fromFile);
    candidateBases.push(normalizePosix(path.posix.join(fromDir, specifier)));
  } else if (specifier.startsWith("/")) {
    isInternalCandidate = true;
    candidateBases.push(normalizePosix(specifier.slice(1)));
  } else if (tsConfig) {
    const aliasTargets = matchPathAlias(specifier, tsConfig);
    if (aliasTargets.length > 0) {
      isInternalCandidate = true;
      candidateBases.push(...aliasTargets);
    } else if (tsConfig.baseUrl !== ".") {
      const baseCandidate = normalizePosix(
        path.posix.join(tsConfig.baseUrl, specifier),
      );
      if (tryResolveCandidatePaths(baseCandidate, knownFiles).length > 0) {
        isInternalCandidate = true;
        candidateBases.push(baseCandidate);
      }
    }
  }

  if (!isInternalCandidate) {
    return { kind: "external" };
  }

  const resolvedSet = new Set<string>();
  for (const base of candidateBases) {
    for (const hit of tryResolveCandidatePaths(base, knownFiles)) {
      resolvedSet.add(hit);
    }
  }

  if (resolvedSet.size === 1) {
    const [filePath] = [...resolvedSet];
    return { kind: "resolved", filePath, staleRename: false };
  }

  if (resolvedSet.size > 1) {
    return {
      kind: "ambiguous",
      candidates: [...resolvedSet].sort(),
      reason: "ambiguous-module-resolution",
    };
  }

  // Check if specifier points to a renamed file's previous path
  const previousFileSet = new Set(renamedPaths.keys());
  for (const base of candidateBases) {
    const oldHits = tryResolveCandidatePaths(base, previousFileSet);
    if (oldHits.length === 1) {
      const newPath = renamedPaths.get(oldHits[0]);
      if (newPath && knownFiles.has(newPath)) {
        return { kind: "resolved", filePath: newPath, staleRename: true };
      }
    }
  }

  // Check if specifier points to a deleted file
  for (const base of candidateBases) {
    const deletedHits = tryResolveCandidatePaths(base, deletedFiles);
    if (deletedHits.length === 1) {
      return {
        kind: "resolved",
        filePath: deletedHits[0],
        staleRename: false,
      };
    }
  }

  return { kind: "unresolved", reason: "target-not-in-snapshot" };
}
