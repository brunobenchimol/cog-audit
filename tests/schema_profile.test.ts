import { describe, expect, test } from "bun:test";
import { validateProfile } from "../src/schema_profile.ts";

function validBaseProfile(): Record<string, unknown> {
  return {
    schema_version: 1,
    profile_name: "DemoAgentRepo",
    display_name: "Demo Custom Alias",
    output_dir: "{tmp}/cog-audit/demo",
    report_lang: "en-US",
    anchors: ["AGENTS.md"],
    include: ["AGENTS.md", "skills/**/*.md"],
    exclude: ["docs/archive/**"],
    ignore_broken_refs: ["work/evals/**", "tmp/**"],
    read_only: ["specs/generated/**"],
    node_types: [{ glob: "skills/**/SKILL.md", type: "skill" }],
    context_groups: [
      {
        name: "bootstrap_layer",
        mode: "co_loaded",
        anchor_inheritance: "inherited",
        files: ["AGENTS.md"],
      },
      {
        name: "disjoint_workers",
        mode: "mutually_exclusive",
        anchor_inheritance: "isolated",
        files: ["skills/**/SKILL.md"],
      },
    ],
    budgets: [
      { glob: "AGENTS.md", max_bytes_crlf: 12288, max_lines: 500 },
      { glob: "specs/generated/**", budget_exempt: true },
    ],
    forbidden_patterns: [
      {
        id: "no_todo_stub",
        glob: "skills/**/*.md",
        exclude_glob: "skills/examples/**",
        regex: "\\bTODO\\b",
        severity: "medium",
        message: "Do not leave TODO stubs in skill files.",
      },
    ],
    corpus_packing: {
      target_bytes: 32768,
      grace_bytes: 40960,
      hard_split_bytes: 46080,
    },
  };
}

describe("validateProfile (.cog-audit.json)", () => {
  test("accepts a complete valid profile", () => {
    expect(validateProfile(validBaseProfile())).toEqual([]);
  });

  test("rejects unknown keys at root and nested levels (additionalProperties: false)", () => {
    const profile = validBaseProfile();
    profile.ignore_dirs = ["tmp/**"];
    (profile.node_types as Record<string, unknown>[])[0]!.extra = true;
    (profile.context_groups as Record<string, unknown>[])[0]!.weight = 1;
    (profile.budgets as Record<string, unknown>[])[0]!.max_chars = 1000;
    (profile.forbidden_patterns as Record<string, unknown>[])[0]!.hint = "nope";
    (profile.corpus_packing as Record<string, unknown>).chunk_size = 1024;

    const diags = validateProfile(profile);
    const unknownPaths = diags
      .filter((d) => d.code === "UNKNOWN_PROPERTY")
      .map((d) => d.json_path);

    expect(unknownPaths).toContain("$.ignore_dirs");
    expect(unknownPaths).toContain("$.node_types[0].extra");
    expect(unknownPaths).toContain("$.context_groups[0].weight");
    expect(unknownPaths).toContain("$.budgets[0].max_chars");
    expect(unknownPaths).toContain("$.forbidden_patterns[0].hint");
    expect(unknownPaths).toContain("$.corpus_packing.chunk_size");
  });

  test("rejects missing required fields and wrong schema_version", () => {
    const diags = validateProfile({
      schema_version: 2,
      profile_name: "Bad",
    });
    expect(diags.some((d) => d.code === "INVALID_CONST" && d.json_path === "$.schema_version")).toBe(true);
    expect(diags.some((d) => d.code === "MISSING_REQUIRED" && d.json_path === "$.include")).toBe(true);
  });

  test("rejects invalid enums with allowed_values hints", () => {
    const profile = validBaseProfile();
    (profile.node_types as Record<string, unknown>[])[0]!.type = "gap_virtual";
    (profile.context_groups as Record<string, unknown>[])[0]!.mode = "parallel";
    (profile.forbidden_patterns as Record<string, unknown>[])[0]!.severity = "urgent";

    const diags = validateProfile(profile);
    const enumErrors = diags.filter((d) => d.code === "INVALID_ENUM");
    expect(enumErrors).toHaveLength(3);
    expect(enumErrors.every((e) => (e.allowed_values?.length ?? 0) > 0)).toBe(true);
  });

  test("rejects invalid corpus_packing ordering", () => {
    const profile = validBaseProfile();
    profile.corpus_packing = {
      target_bytes: 36000,
      grace_bytes: 30000,
      hard_split_bytes: 46080,
    };
    const diags = validateProfile(profile);
    expect(diags.some((d) => d.code === "INVALID_CORPUS_PACKING")).toBe(true);
  });

  test("rejects invalid RegExp in forbidden_patterns", () => {
    const profile = validBaseProfile();
    (profile.forbidden_patterns as Record<string, unknown>[])[0]!.regex = "[unclosed";
    const diags = validateProfile(profile);
    expect(
      diags.some(
        (d) =>
          d.code === "INVALID_REGEX" &&
          d.json_path === "$.forbidden_patterns[0].regex",
      ),
    ).toBe(true);
  });

  test("rejects duplicate context_groups names", () => {
    const profile = validBaseProfile();
    (profile.context_groups as Record<string, unknown>[]).push({
      name: "bootstrap_layer",
      mode: "mutually_exclusive",
      files: ["other.md"],
    });
    const diags = validateProfile(profile);
    expect(
      diags.some(
        (d) =>
          d.code === "DUPLICATE_CONTEXT_GROUP" &&
          d.json_path === "$.context_groups[2].name",
      ),
    ).toBe(true);
  });

  test("rejects budget entries without budget_exempt or any max_* ceiling", () => {
    const profile = validBaseProfile();
    (profile.budgets as Record<string, unknown>[]).push({
      glob: "empty/*.md",
    });
    const diags = validateProfile(profile);
    expect(
      diags.some(
        (d) => d.code === "INVALID_BUDGET_RULE" && d.json_path === "$.budgets[2]",
      ),
    ).toBe(true);
  });

  test("validates optional context_groups[].anchor_inheritance enum and omitted default", () => {
    for (const valid of ["inherited", "isolated", "unknown", undefined] as const) {
      const profile = validBaseProfile();
      const group = (profile.context_groups as Record<string, unknown>[])[0]!;
      if (valid === undefined) delete group.anchor_inheritance;
      else group.anchor_inheritance = valid;
      expect(validateProfile(profile)).toEqual([]);
    }

    const bad = validBaseProfile();
    (bad.context_groups as Record<string, unknown>[])[0]!.anchor_inheritance = "always";
    const diags = validateProfile(bad);
    expect(
      diags.some(
        (d) =>
          d.code === "INVALID_ENUM" &&
          d.json_path === "$.context_groups[0].anchor_inheritance" &&
          d.allowed_values?.join(",") === "inherited,isolated,unknown",
      ),
    ).toBe(true);
  });

  test("validates optional display_name and ignore_broken_refs fields", () => {
    const p1 = validBaseProfile();
    delete p1.display_name;
    delete p1.ignore_broken_refs;
    expect(validateProfile(p1)).toEqual([]);

    const badDisplay = validBaseProfile();
    badDisplay.display_name = "   ";
    expect(validateProfile(badDisplay).some((d) => d.json_path === "$.display_name")).toBe(true);

    const longDisplay = validBaseProfile();
    longDisplay.display_name = "A".repeat(81);
    expect(validateProfile(longDisplay).some((d) => d.json_path === "$.display_name")).toBe(true);

    const badRefs = validBaseProfile();
    badRefs.ignore_broken_refs = ["tmp/**", "tmp/**"];
    expect(validateProfile(badRefs).some((d) => d.code === "DUPLICATE_ITEM" && d.json_path === "$.ignore_broken_refs[1]")).toBe(true);

    const nonStrRefs = validBaseProfile();
    nonStrRefs.ignore_broken_refs = [123];
    expect(validateProfile(nonStrRefs).some((d) => d.code === "INVALID_TYPE" && d.json_path === "$.ignore_broken_refs[0]")).toBe(true);
  });

  test("validates optional single_pass_max_tokens safe integer >= 1000", () => {
    for (const valid of [undefined, 1000, 1_000_000] as const) {
      const profile = validBaseProfile();
      if (valid === undefined) delete profile.single_pass_max_tokens;
      else profile.single_pass_max_tokens = valid;
      expect(validateProfile(profile)).toEqual([]);
    }

    for (const badRange of [0, -5, 999] as const) {
      const profile = validBaseProfile();
      profile.single_pass_max_tokens = badRange;
      expect(
        validateProfile(profile).some(
          (d) => d.code === "INVALID_RANGE" && d.json_path === "$.single_pass_max_tokens",
        ),
      ).toBe(true);
    }

    for (const badType of [12.5, "400000", Number.MAX_SAFE_INTEGER + 1000, NaN, Infinity] as const) {
      const profile = validBaseProfile();
      profile.single_pass_max_tokens = badType;
      expect(
        validateProfile(profile).some(
          (d) => d.code === "INVALID_TYPE" && d.json_path === "$.single_pass_max_tokens",
        ),
      ).toBe(true);
    }
  });
});
