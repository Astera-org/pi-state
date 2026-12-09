// Tests for the state window's configuration (fail-closed parsing, the kill switch's
// asymmetry, the cycle depth grammar) and byte-exact member extraction from JSON text.
//
// Configuration cases build a `StateWindowOptions` object directly.

import { describe, expect, test } from "vitest";
import {
	DEFAULT_TOOL_CYCLES,
	MAX_TOOL_CYCLES,
	parseToolCycles,
	rawJsonMember,
	type StateWindowOff,
	type StateWindowOptions,
	stateWindowSetting,
} from "../src/stateboundary/statewindow.js";

describe("configuration fails closed", () => {
	test("uses DEFAULT_TOOL_CYCLES when nothing is configured", () => {
		expect(stateWindowSetting({})).toEqual({ cycles: DEFAULT_TOOL_CYCLES });
	});

	test("the kill switch refuses on anything that is not a recognized affirmative", () => {
		for (const off of ["0", "false", "no", "off", "OFF", " No ", "garbage", "truthy", "-1", "2"]) {
			expect(stateWindowSetting({ killSwitch: off }), off).toMatchObject({ condition: "kill-switch" });
		}
		// Only an explicit affirmative, or no override, lets the mode run.
		for (const on of ["1", "true", "yes", "on", " ON ", ""]) {
			expect(stateWindowSetting({ killSwitch: on }), on).toEqual({ cycles: DEFAULT_TOOL_CYCLES });
		}
	});

	test("a malformed cycle depth turns the mode OFF — it is never clamped or defaulted", () => {
		expect(parseToolCycles(undefined), "unset is not configured, not malformed").toBe(DEFAULT_TOOL_CYCLES);
		expect(parseToolCycles("")).toBe(DEFAULT_TOOL_CYCLES);
		expect(parseToolCycles("1")).toBe(1);
		expect(parseToolCycles("2")).toBe(2);
		expect(parseToolCycles(String(MAX_TOOL_CYCLES))).toBe(MAX_TOOL_CYCLES);
		// Zero would drop the latest observation, a rejected patch's error included.
		for (const bad of ["0", "abc", "4oops", "-3", " 4", "4 ", "4.0", String(MAX_TOOL_CYCLES + 1), "100000", " "]) {
			expect(parseToolCycles(bad), JSON.stringify(bad)).toBeNull();
			expect(stateWindowSetting({ cycles: bad }), JSON.stringify(bad)).toMatchObject({ condition: "cycles" });
		}
		expect(stateWindowSetting({ cycles: "2" })).toEqual({ cycles: 2 });
	});

	test("every refusal names its own condition and a reason", () => {
		const off: Array<[StateWindowOptions, string]> = [
			[{ cycles: "4oops" }, "cycles"],
			[{ cycles: String(MAX_TOOL_CYCLES + 1) }, "cycles"],
			[{ killSwitch: "0" }, "kill-switch"],
			[{ killSwitch: "garbage" }, "kill-switch"],
		];
		for (const [options, condition] of off) {
			const setting = stateWindowSetting(options) as StateWindowOff;
			expect(setting.condition, JSON.stringify(options)).toBe(condition);
			expect(setting.reason.length, `${condition} refused with an empty reason`).toBeGreaterThan(0);
		}
	});

	// `fault` is false only for a recognized negative kill switch.
	test("only a recognized negative kill switch is somebody's decision; every other refusal is a fault", () => {
		for (const deliberate of ["0", "false", "no", "off", "OFF", " No "]) {
			const setting = stateWindowSetting({ killSwitch: deliberate }) as StateWindowOff;
			expect(setting.condition, deliberate).toBe("kill-switch");
			expect(setting.fault, `${deliberate} reads as a fault, not as the operator's own switch`).toBe(false);
		}
		for (const options of [{ killSwitch: "garbage" }, { killSwitch: "2" }, { cycles: "-1" }]) {
			expect((stateWindowSetting(options) as StateWindowOff).fault, JSON.stringify(options)).toBe(true);
		}
	});

	test("a quoted value cannot run away with the log line", () => {
		const setting = stateWindowSetting({ killSwitch: "x".repeat(4000) }) as StateWindowOff;
		expect(setting.reason.length, `the reason is ${setting.reason.length} characters long`).toBeLessThan(200);
		expect(setting.reason, "a clipped value does not say it was clipped").toContain("…");
	});

	test("caps the trailing cycle depth at 20", () => {
		expect(MAX_TOOL_CYCLES).toBe(20);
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
