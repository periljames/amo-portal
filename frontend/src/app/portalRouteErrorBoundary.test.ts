import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("../portalRoutes.tsx", import.meta.url)), "utf8");

describe("portal route error boundary", () => {
  it("keeps internal exception details out of the operator screen and supports an in-place retry", () => {
    expect(source).toContain("reportPortalError(error");
    expect(source).toContain("Your saved records are safe.");
    expect(source).toContain("onClick={this.retry}");
    expect(source).not.toContain("{this.state.message}");
  });

  it("loads all route imports before module startup code so the dev server can initialize React lazies", () => {
    const parsed = ts.createSourceFile("portalRoutes.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const firstStartupStatement = parsed.statements.findIndex((statement) => !ts.isImportDeclaration(statement));
    const importsAfterStartup = parsed.statements
      .slice(firstStartupStatement < 0 ? parsed.statements.length : firstStartupStatement)
      .filter(ts.isImportDeclaration);

    expect(firstStartupStatement).toBeGreaterThanOrEqual(0);
    expect(importsAfterStartup).toEqual([]);
  });
});
