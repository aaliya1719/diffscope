import * as path from "node:path";

const TEST_FILE_PATTERN =
  /(?:^|\/)(?:__tests__|tests?)\/.*\.(?:[jt]sx?|mjs|cjs)$|\.(?:test|spec)\.(?:[jt]sx?|mjs|cjs)$/i;

const SOURCE_CODE_EXTENSION = /\.(?:[jt]sx?|mjs|cjs)$/i;

export function isTestFilePath(filePath: string): boolean {
  return TEST_FILE_PATTERN.test(filePath);
}

export function isProductionSourceFile(filePath: string): boolean {
  return SOURCE_CODE_EXTENSION.test(filePath) && !isTestFilePath(filePath);
}

export function extractProductionStem(filePath: string): string {
  const base = path.posix.basename(filePath);
  return base
    .replace(/\.(?:test|spec)\.(?:[jt]sx?|mjs|cjs)$/i, "")
    .replace(/\.(?:[jt]sx?|mjs|cjs)$/i, "")
    .replace(/^(?:test[_-]|spec[_-])/i, "")
    .toLowerCase();
}

export function normalizeTestComparisonDir(filePath: string): string {
  const dir = path.posix.dirname(filePath);
  return dir
    .replace(/\/__tests__$/, "")
    .replace(/^__tests__$/, ".")
    .replace(/\/tests?$/, "")
    .replace(/^tests?$/, ".");
}

export function hasConventionMatch(
  testFile: string,
  productionFile: string,
): { matched: boolean; kind: "naming-convention" | "directory-proximity" | null } {
  const testStem = extractProductionStem(testFile);
  const prodStem = extractProductionStem(productionFile);
  if (!testStem || !prodStem || testStem !== prodStem) {
    return { matched: false, kind: null };
  }

  const testDir = normalizeTestComparisonDir(testFile);
  const prodDir = path.posix.dirname(productionFile);
  if (testDir === prodDir) {
    return { matched: true, kind: "naming-convention" };
  }

  return { matched: true, kind: "directory-proximity" };
}
