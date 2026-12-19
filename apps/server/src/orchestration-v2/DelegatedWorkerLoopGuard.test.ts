import { describe, expect, it } from "vite-plus/test";

import {
  trailingRepeatedFailures,
  WORKER_LOOP_LIMIT,
  workerLoopReason,
} from "./DelegatedWorkerLoopGuard.ts";

const broken = "python3 << 'PYEOF'\nwith open('a.js') as f:\nf.write(x)\nPYEOF";
const indentError =
  '  File "<stdin>", line 39\n    f.write(content)\n    ^\nIndentationError: expected an indented block';

const attempt = (
  ordinal: number,
  input: string,
  status: "completed" | "failed" = "failed",
  output = indentError,
) => ({ ordinal, input, status, output });

describe("trailingRepeatedFailures", () => {
  it("counts a worker resending one broken command", () => {
    const items = Array.from({ length: WORKER_LOOP_LIMIT }, (_, i) => attempt(i, broken));
    expect(trailingRepeatedFailures(items)).toBe(WORKER_LOOP_LIMIT);
  });

  it("counts reworded commands that keep failing with the same error", () => {
    const items = [attempt(1, `${broken} # a`), attempt(2, `${broken} # b`), attempt(3, broken)];
    expect(trailingRepeatedFailures(items)).toBe(3);
  });

  it("restarts the count after a command succeeds", () => {
    const items = [
      attempt(1, broken),
      attempt(2, broken),
      attempt(3, broken, "completed", "OK"),
      attempt(4, broken),
    ];
    expect(trailingRepeatedFailures(items)).toBe(1);
  });

  it("does not count different commands failing differently", () => {
    const items = [
      attempt(1, "vp test run a.test.ts", "failed", "1 failed: a"),
      attempt(2, "vp test run b.test.ts", "failed", "1 failed: b"),
      attempt(3, "vp test run c.test.ts", "failed", "1 failed: c"),
    ];
    expect(trailingRepeatedFailures(items)).toBe(1);
  });

  it("reads items in ordinal order and ignores a run that ends in success", () => {
    const items = [attempt(3, broken, "completed", "OK"), attempt(1, broken), attempt(2, broken)];
    expect(trailingRepeatedFailures(items)).toBe(0);
  });

  it("does not match commands only by empty output", () => {
    const items = [attempt(1, "a", "failed", ""), attempt(2, "b", "failed", "")];
    expect(trailingRepeatedFailures(items)).toBe(1);
  });
});

describe("workerLoopReason", () => {
  it("names the repeat count and the last error lines", () => {
    const reason = workerLoopReason(attempt(9, broken), 5);
    expect(reason).toContain("same failing command 5 times");
    expect(reason).toContain("IndentationError: expected an indented block");
    expect(reason).toContain("Do the piece yourself");
  });
});
