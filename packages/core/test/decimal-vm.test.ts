import { describe, expect, it } from "vitest";
import { evaluateFormula } from "../src/decimal-vm.js";

describe("decimal-vm (Pratt parser + Decimal precision 34)", () => {
  it("eliminates IEEE-754 floating-point drift", () => {
    expect(evaluateFormula("0.1 + 0.2")).toBe("0.3");
    expect(evaluateFormula("round(1.005, 2)")).toBe("1.01");
  });

  it("computes exact ITT maturity wall scenarios and runway days", () => {
    expect(
      evaluateFormula("max(0, (non_ext - elec) - prepay)", {
        non_ext: "220000000",
        elec: "0",
        prepay: "0",
      }),
    ).toBe("220000000");

    expect(
      evaluateFormula("max(0, (non_ext - elec) - prepay)", {
        non_ext: "220000000",
        elec: "50000000",
        prepay: "100000000",
      }),
    ).toBe("70000000");

    expect(
      evaluateFormula("max(0, (non_ext - elec) - prepay)", {
        non_ext: "220000000",
        elec: "120000000",
        prepay: "150000000",
      }),
    ).toBe("0");

    expect(
      evaluateFormula("ext + elec", {
        ext: "2570000000",
        elec: "220000000",
      }),
    ).toBe("2790000000");

    expect(
      evaluateFormula("days_between(mar2028, jul2030)", {
        mar2028: "2028-03-02",
        jul2030: "2030-07-30",
      }),
    ).toBe("880");

    expect(evaluateFormula('days_between("2024-02-28", "2024-03-01")')).toBe("2");
  });

  it("computes Autodesk actual/360 Facility Fee across all 5 rating tiers", () => {
    const tiers = [
      { rate: "0.00050", expected2B: "1013888.89" },
      { rate: "0.00065", expected2B: "1318055.56" },
      { rate: "0.00075", expected2B: "1520833.33" },
      { rate: "0.00100", expected2B: "2027777.78" },
      { rate: "0.00125", expected2B: "2534722.22" },
    ];
    for (const t of tiers) {
      expect(
        evaluateFormula("round(commitment * rate * 365 / 360, 2)", {
          commitment: "2000000000",
          rate: t.rate,
        }),
      ).toBe(t.expected2B);
    }
    expect(
      evaluateFormula("round(lift * rate, 2)", {
        lift: "500000000",
        rate: "0.00100",
      }),
    ).toBe("500000");
  });

  it("supports unary minus, precedence, min/max, and parentheses", () => {
    expect(evaluateFormula("-5 + 3 * (2 + 4)")).toBe("13");
    expect(evaluateFormula("min(10, -2, 7)")).toBe("-2");
    expect(evaluateFormula("max(-10, -2, -7)")).toBe("-2");
    expect(evaluateFormula("10 - 3 - 2")).toBe("5");
    expect(evaluateFormula("24 / 6 / 2")).toBe("2");
  });

  it("rejects division by zero, unbound symbols, invalid dates, and bad round dp", () => {
    expect(() => evaluateFormula("10 / 0")).toThrow(/Division by zero/);
    expect(() => evaluateFormula("10 / (2 - 2)")).toThrow(/Division by zero/);
    expect(() => evaluateFormula("unknown_var + 1", {})).toThrow(/Unbound symbol/);
    expect(() => evaluateFormula("constructor")).toThrow(/Unbound symbol/);
    expect(() => evaluateFormula("toString")).toThrow(/Unbound symbol/);
    expect(() => evaluateFormula('days_between("2026-02-30", "2026-03-01")')).toThrow(/Invalid ISO/);
    expect(() => evaluateFormula('days_between("2026-13-01", "2027-01-01")')).toThrow(/Invalid ISO/);
    expect(() => evaluateFormula("round(1.234, -1)")).toThrow(/between 0 and 12/);
    expect(() => evaluateFormula("round(1.234, 13)")).toThrow(/between 0 and 12/);
    expect(() => evaluateFormula("round(1.234, 1.5)")).toThrow(/integer/);
    expect(() => evaluateFormula("eval(1+1)")).toThrow(/Unknown function/);
    expect(() => evaluateFormula("eval('1+1')")).toThrow();
    expect(() => evaluateFormula("1 + 2 3")).toThrow(/trailing token/);
    expect(() => evaluateFormula("")).toThrow(/non-empty/);
  });

  it("safely rejects 120+ fuzzed malformed and injection expressions", () => {
    const fuzzCases: string[] = [
      "process.exit(1)",
      "globalThis.fetch('https://evil')",
      "require('fs').readFileSync('/etc/passwd')",
      "__proto__",
      "Object.prototype",
      "(()=>1)()",
      "new Function('return 1')()",
      "1; process.exit(0)",
      "1 && 2",
      "1 || 2",
      "1 == 1",
      "1 < 2",
      "1 ? 2 : 3",
      "0x10",
      "0b101",
      "123abc",
      "1e",
      "1e+",
      "1e-",
      "1..2",
      "()",
      "(",
      ")",
      "1 +",
      "* 2",
      "min()",
      "max()",
      "round(1)",
      "round(1,2,3)",
      "days_between('2026-01-01')",
      "days_between('bad','2026-01-01')",
      "days_between(1, 2)",
      "sin(1)",
      "Math.max(1,2)",
      "'str'",
      '"unterminated',
      "NaN",
      "Infinity",
      "-Infinity",
      "1 + 2)",
      "(1 + 2",
      "1,,2",
      "min(1,)",
      "max(,1)",
    ];

    // Add 80 generated malformed/deep-nesting/random-operator fuzz inputs
    let seed = 0x5eed1234;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const badAtoms = ["+", "-", "*", "/", "(", ")", ",", "!", "@", "$", ";", "[", "]", "{", "}", "foo", "'x'", "1e", "2..3"];
    for (let i = 0; i < 80; i++) {
      const len = 2 + Math.floor(nextRand() * 6);
      let expr = "";
      for (let j = 0; j < len; j++) {
        expr += badAtoms[Math.floor(nextRand() * badAtoms.length)] + " ";
      }
      fuzzCases.push(expr);
    }

    expect(fuzzCases.length).toBeGreaterThanOrEqual(120);
    for (const expr of fuzzCases) {
      expect(() => evaluateFormula(expr, {})).toThrow();
    }
  });
});
