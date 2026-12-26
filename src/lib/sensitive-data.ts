const SECRET_ASSIGNMENT =
  /(?:^|[^A-Za-z0-9])(?:api[_-]?key|secret(?:[_-]?(?:access[_-]?key|key|token))?|access[_-]?token|password|client[_-]?secret)\b["'`]?\s*[:=]\s*(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|`([^`\r\n]{8,})`|([^\s,;#}]{8,}))/i;
const CREDENTIAL_SHAPE =
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/;
const CREDENTIAL_SHAPE_GLOBAL =
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g;
const PRIVATE_KEY_HEADER =
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/;
const PRIVATE_KEY_BLOCK =
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----|$)/g;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi;
const SECRET_ASSIGNMENT_TEXT =
  /((?:^|[^A-Za-z0-9])(?:api[_-]?key|secret(?:[_-]?(?:access[_-]?key|key|token))?|access[_-]?token|password|client[_-]?secret)\b["'`]?\s*[:=]\s*)(?:"[^"\r\n]{8,}"|'[^'\r\n]{8,}'|`[^`\r\n]{8,}`|[^\s,;#}]{8,})/gi;

export function hasCredentialShape(value: string): boolean {
  return (
    CREDENTIAL_SHAPE.test(value) ||
    PRIVATE_KEY_HEADER.test(value) ||
    /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i.test(value)
  );
}

export function findSensitiveAssignment(value: string): string | undefined {
  return SECRET_ASSIGNMENT.exec(value)?.slice(1).find(Boolean);
}

export function redactSensitiveText(value: string | null): string | null {
  if (value === null) return null;

  return value
    .replace(PRIVATE_KEY_BLOCK, "[REDACTED PRIVATE KEY]")
    .replace(CREDENTIAL_SHAPE_GLOBAL, "[REDACTED CREDENTIAL]")
    .replace(BEARER_TOKEN, "[REDACTED BEARER TOKEN]")
    .replace(SECRET_ASSIGNMENT_TEXT, "$1[REDACTED]");
}
