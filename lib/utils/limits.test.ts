import { describe, it, expect } from "vitest";
import { MAX_AMOUNT_MESSAGE, roundToCents, roundWithinCap, rowLimitMessage, tooLongMessage } from "./limits";

describe("limits", () => {
  it("states the amount cap the way people write it", () => {
    expect(MAX_AMOUNT_MESSAGE).toBe("Amount must be 9,999,999,999.99 or less.");
  });

  it("rounds to cents and reports null past the cap", () => {
    expect(roundWithinCap(12.345)).toBe(12.35);
    expect(roundWithinCap(9_999_999_999.994)).toBe(9_999_999_999.99);
    expect(roundWithinCap(9_999_999_999.999)).toBeNull();
  });

  it("builds the length message", () => {
    expect(tooLongMessage("note", 200)).toBe("Keep the note to 200 characters or fewer.");
  });
});

describe("rowLimitMessage", () => {
  it("names the limit with a thousands separator", () => {
    expect(rowLimitMessage(10_000, "expenses")).toBe("You've reached the limit of 10,000 expenses.");
    expect(rowLimitMessage(50, "income sources")).toBe("You've reached the limit of 50 income sources.");
  });
});

/*
 * Ways roundToCents can fail (#303), written before the fix:
 *  - amount * 100 lands just under the half-cent in binary (1.005 -> 100.49999999999999),
 *    so the typed value rounds down: 1.005, 1.015, 2.675, 1.255 and friends.
 *  - the fix over-corrects and rounds a genuine under-half value up (1.0049).
 *  - the cap edges move: 9_999_999_999.994 must stay in, .999 must stay over.
 *  - sums of floats (0.1 + 0.2, 1.1 * 3) pick up noise that must not leak out.
 *  - zero, negative and whole amounts change behaviour (negative halves round
 *    toward +infinity, as Math.round always did; -0 must not appear for 0).
 *  - large values lose digits when forced to a fixed precision.
 */
describe("roundToCents", () => {
  it("rounds typed half-cents up, not down", () => {
    expect(roundToCents(1.005)).toBe(1.01);
    expect(roundToCents(1.015)).toBe(1.02);
    expect(roundToCents(2.675)).toBe(2.68);
    expect(roundToCents(1.255)).toBe(1.26);
  });

  it("still rounds below a half-cent down", () => {
    expect(roundToCents(1.0049)).toBe(1);
    expect(roundToCents(12.344)).toBe(12.34);
  });

  it("cleans float noise from sums", () => {
    expect(roundToCents(0.1 + 0.2)).toBe(0.3);
    expect(roundToCents(1.1 * 3)).toBe(3.3);
  });

  it("leaves zero, whole and negative amounts alone", () => {
    expect(roundToCents(0)).toBe(0);
    expect(Object.is(roundToCents(0), 0)).toBe(true);
    expect(roundToCents(5)).toBe(5);
    expect(roundToCents(-12.34)).toBe(-12.34);
    expect(roundToCents(-1.004)).toBe(-1);
  });

  it("keeps the cap edges where they were", () => {
    expect(roundWithinCap(9_999_999_999.994)).toBe(9_999_999_999.99);
    expect(roundWithinCap(9_999_999_999.999)).toBeNull();
    expect(roundWithinCap(9_999_999_999.99)).toBe(9_999_999_999.99);
  });
});
