export type AddedLine = {
  line: number;
  text: string;
};

export type ParsedPatchLine = {
  kind: "added" | "context" | "deleted";
  line: number;
  text: string;
};

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parsePatchLines(patch: string | undefined): ParsedPatchLine[] {
  if (!patch) return [];

  const parsedLines: ParsedPatchLine[] = [];
  let oldLineNumber: number | null = null;
  let newLineNumber: number | null = null;

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      const match = HUNK_HEADER.exec(line);
      oldLineNumber = match ? Number(match[1]) : null;
      newLineNumber = match ? Number(match[2]) : null;
      continue;
    }

    if (
      oldLineNumber === null ||
      newLineNumber === null ||
      line.startsWith("\\")
    ) {
      continue;
    }

    if (line.startsWith("+")) {
      parsedLines.push({
        kind: "added",
        line: newLineNumber,
        text: line.slice(1),
      });
      newLineNumber += 1;
    } else if (line.startsWith("-")) {
      parsedLines.push({
        kind: "deleted",
        line: oldLineNumber,
        text: line.slice(1),
      });
      oldLineNumber += 1;
    } else if (line.startsWith(" ")) {
      parsedLines.push({
        kind: "context",
        line: newLineNumber,
        text: line.slice(1),
      });
      oldLineNumber += 1;
      newLineNumber += 1;
    }
  }

  return parsedLines;
}

export function getAddedLines(patch: string | undefined): AddedLine[] {
  return parsePatchLines(patch)
    .filter((line) => line.kind === "added")
    .map(({ line, text }) => ({ line, text }));
}
