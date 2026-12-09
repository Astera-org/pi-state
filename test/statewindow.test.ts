// Tests for the kill switch (fail-closed parsing, its asymmetry, the install-time report) and
// byte-exact member extraction from JSON text.

import { describe, expect, test } from "vitest";
import {
	rawJsonMember,
	type StateWindowOff,
	stateBoundaryNotInstalled,
	stateWindowOff,
} from "../src/stateboundary/statewindow.js";

describe("the kill switch fails closed", () => {
	test("allows the mode when unset", () => {
		expect(stateWindowOff({})).toBeUndefined();
	});

	test("refuses on anything that is not a recognized affirmative", () => {
		for (const off of ["0", "false", "no", "off", "OFF", " No ", "garbage", "truthy", "-1", "2"]) {
			expect(stateWindowOff({ killSwitch: off })?.reason, off).toMatch(/^killSwitch=/);
		}
		for (const on of ["1", "true", "yes", "on", " ON ", ""]) {
			expect(stateWindowOff({ killSwitch: on }), on).toBeUndefined();
		}
	});

	test("only a recognized negative is the operator's decision; every other refusal is a fault", () => {
		for (const deliberate of ["0", "false", "no", "off", "OFF", " No "]) {
			expect(stateWindowOff({ killSwitch: deliberate })?.fault, deliberate).toBe(false);
		}
		for (const garbage of ["garbage", "2"]) {
			expect(stateWindowOff({ killSwitch: garbage })?.fault, garbage).toBe(true);
		}
	});

	test("a quoted value cannot run away with the log line", () => {
		const off = stateWindowOff({ killSwitch: "x".repeat(4000) }) as StateWindowOff;
		expect(off.reason.length, `the reason is ${off.reason.length} characters long`).toBeLessThan(200);
		expect(off.reason, "a clipped value does not say it was clipped").toContain("…");
	});

	test("the install-time report carries the condition and whether it is a fault", () => {
		const report = (killSwitch: string) => stateBoundaryNotInstalled(stateWindowOff({ killSwitch })!);
		expect(report("off")).toMatch(/^\[pi-state-loop\] state loop off by .*\[condition=kill-switch fault=no\]: /);
		expect(report("garbage")).toMatch(
			/^\[pi-state-loop\] state loop NOT INSTALLED \[condition=kill-switch fault=yes\]: /,
		);
	});
});

describe("rawJsonMember", () => {
	test("the raw slice respects strings and escapes, and takes the LAST duplicate key like JSON.parse", () => {
		const nasty = '{"a":"}\\"{ \\\\","b":[1,{"c":"]"}]}';
		JSON.parse(nasty); // Validate the JSON fixture.
		const raw = `{"version":1,"doc":${nasty},"updatedAt":"x"}`;
		expect(rawJsonMember(raw, "doc")).toBe(nasty);

		const dup = '{"version":1,"doc":{"first":1},"doc":{"second":2}}';
		expect(JSON.parse(dup).doc.second, "JSON.parse takes the last").toBe(2);
		expect(rawJsonMember(dup, "doc"), "and so does the slice").toBe('{"second":2}');

		expect(rawJsonMember("not json", "doc")).toBeNull();
		expect(rawJsonMember('["a"]', "doc")).toBeNull();
		expect(rawJsonMember('{"version":1}', "doc")).toBeNull();
	});
});
