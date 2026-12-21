import { describe, expect, it } from "vitest";
import { linearToGray } from "../src/utils/stretch";

describe("linearToGray", () => {
  it("maps min to 0 and max to 255", () => {
    const out = linearToGray(new Float32Array([0, 255]), 0, 255);
    expect(out).toHaveLength(8);
    expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 255]);
    expect([out[4], out[5], out[6], out[7]]).toEqual([255, 255, 255, 255]);
  });

  it("rounds the midpoint to 128", () => {
    // 255 * 127 / 254 = 127.5, which rounds to 128.
    const out = linearToGray(new Float32Array([127]), 0, 254);
    expect(out[1]).toBe(128);
  });

  it("clamps below min to 0 and above max to 255", () => {
    const out = linearToGray(new Float32Array([-10, 300]), 0, 255);
    expect(out[1]).toBe(0);
    expect(out[5]).toBe(255);
    expect(out[3]).toBe(255); // alpha stays 255 for finite values
    expect(out[7]).toBe(255);
  });

  it("makes NaN fully transparent", () => {
    const out = linearToGray(new Float32Array([Number.NaN]), 0, 255);
    expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 0]);
  });

  it("makes infinities fully transparent", () => {
    const out = linearToGray(new Float32Array([Infinity, -Infinity]), 0, 255);
    expect(out[3]).toBe(0);
    expect(out[7]).toBe(0);
  });

  it("renders mid-gray when max equals min", () => {
    const out = linearToGray(new Float32Array([5, 5, 9]), 5, 5);
    expect(out[1]).toBe(128);
    expect(out[5]).toBe(128);
    expect(out[9]).toBe(128);
    expect(out[3]).toBe(255);
  });

  it("renders mid-gray when max is below min", () => {
    const out = linearToGray(new Float32Array([1]), 10, 0);
    expect(out[1]).toBe(128);
  });

  it("returns four bytes per input sample", () => {
    expect(linearToGray(new Float32Array(123), 0, 1)).toHaveLength(123 * 4);
  });
});