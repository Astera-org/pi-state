// The long coding task: a Node project of 20 modules, each with one planted bug and one test per
// assertion (45 tests; 25 fail as planted). The agent fixes src/ one module at a time and runs
// `node --test` after each fix. In any fix order those 20 runs print more than 4 × 47,616
// characters (test/bench-harness.test.ts; 238,820 measured), over 47,616 tokens at `pi`'s 4
// characters per token: the compaction threshold of a 64,000-token context window (64,000 −
// 16,384 reserved). The check restores the original tests and counts the modules whose tests pass.

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type ChatMessage, messageText, type Policy, patchText, usesState } from "../mock.ts";

export const BUGFIX_PROMPT =
	"The test suite of this project fails: `node --test` reports failures in modules under src/. " +
	"Fix the bugs in src/ one module at a time, and run `node --test` after each fix. " +
	"Do not modify the files under test/. Stop when `node --test` passes.";

interface Module {
	name: string;
	/** The correct source. */
	source: string;
	/** `[correct, buggy]`: the substring of `source` the bug replaces, and its replacement. */
	bug: [string, string];
	test: string;
}

const MODULES: Module[] = [
	{
		name: "clamp",
		source: "export function clamp(x, lo, hi) {\n\treturn Math.min(Math.max(x, lo), hi);\n}\n",
		bug: ["Math.min(Math.max(x, lo), hi)", "Math.max(Math.min(x, lo), hi)"],
		test: "eq(clamp(5, 0, 10), 5);\neq(clamp(-1, 0, 10), 0);\neq(clamp(11, 0, 10), 10);",
	},
	{
		name: "chunk",
		source:
			"export function chunk(items, size) {\n\tconst out = [];\n\tfor (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));\n\treturn out;\n}\n",
		bug: ["i < items.length;", "i < items.length - size;"],
		test: "eq(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);\neq(chunk([], 3), []);",
	},
	{
		name: "median",
		source:
			"export function median(values) {\n\tconst sorted = [...values].sort((a, b) => a - b);\n\tconst mid = Math.floor(sorted.length / 2);\n\treturn sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;\n}\n",
		bug: [".sort((a, b) => a - b)", ".sort()"],
		test: "eq(median([10, 9, 2]), 9);\neq(median([1, 3, 2, 4]), 2.5);",
	},
	{
		name: "roman",
		source:
			'const NUMERALS = [\n\t[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"],\n\t[40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],\n];\n\nexport function toRoman(n) {\n\tlet out = "";\n\tfor (const [value, numeral] of NUMERALS) {\n\t\twhile (n >= value) {\n\t\t\tout += numeral;\n\t\t\tn -= value;\n\t\t}\n\t}\n\treturn out;\n}\n',
		bug: ['[90, "XC"]', '[90, "LC"]'],
		test: 'eq(toRoman(1994), "MCMXCIV");\neq(toRoman(2024), "MMXXIV");\neq(toRoman(4), "IV");',
	},
	{
		name: "luhn",
		source:
			"export function luhnValid(digits) {\n\tlet sum = 0;\n\tfor (let i = 0; i < digits.length; i++) {\n\t\tlet d = Number(digits[digits.length - 1 - i]);\n\t\tif (i % 2 === 1) {\n\t\t\td *= 2;\n\t\t\tif (d > 9) d -= 9;\n\t\t}\n\t\tsum += d;\n\t}\n\treturn sum % 10 === 0;\n}\n",
		bug: ["i % 2 === 1", "i % 2 === 0"],
		test: 'eq(luhnValid("79927398713"), true);\neq(luhnValid("79927398710"), false);\neq(luhnValid("4539578763621486"), true);',
	},
	{
		name: "leap",
		source: "export function isLeap(year) {\n\treturn (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;\n}\n",
		bug: ["year % 100 !== 0", "year % 100 === 0"],
		test: "eq(isLeap(2024), true);\neq(isLeap(1900), false);\neq(isLeap(2000), true);\neq(isLeap(2023), false);",
	},
	{
		name: "search",
		source:
			"export function binarySearch(sorted, target) {\n\tlet lo = 0;\n\tlet hi = sorted.length - 1;\n\twhile (lo <= hi) {\n\t\tconst mid = (lo + hi) >> 1;\n\t\tif (sorted[mid] === target) return mid;\n\t\tif (sorted[mid] < target) lo = mid + 1;\n\t\telse hi = mid - 1;\n\t}\n\treturn -1;\n}\n",
		bug: ["lo <= hi", "lo < hi"],
		test: "eq(binarySearch([1, 3, 5, 7], 7), 3);\neq(binarySearch([1, 3, 5, 7], 4), -1);\neq(binarySearch([2], 2), 0);",
	},
	{
		name: "duration",
		source:
			"const UNITS = { h: 3600, m: 60, s: 1 };\n\nexport function parseDuration(text) {\n\tlet total = 0;\n\tfor (const [, amount, unit] of text.matchAll(/(\\d+)([hms])/g)) total += Number(amount) * UNITS[unit];\n\treturn total;\n}\n",
		bug: ["m: 60", "m: 6"],
		test: 'eq(parseDuration("1h30m15s"), 5415);\neq(parseDuration("45s"), 45);\neq(parseDuration("2m"), 120);',
	},
	{
		name: "words",
		source:
			"export function wordFrequencies(text) {\n\tconst counts = new Map();\n\tfor (const word of text.toLowerCase().match(/[a-z']+/g) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);\n\treturn [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));\n}\n",
		bug: ["text.toLowerCase().match", "text.match"],
		test: 'eq(wordFrequencies("The cat and the hat"), [["the", 2], ["and", 1], ["cat", 1], ["hat", 1]]);',
	},
	{
		name: "rle",
		source:
			"export function rleEncode(text) {\n\treturn text.replace(/(.)\\1*/g, (run, ch) => run.length + ch);\n}\n\nexport function rleDecode(code) {\n\treturn code.replace(/(\\d+)(\\D)/g, (_, n, ch) => ch.repeat(Number(n)));\n}\n",
		bug: ["(\\d+)(\\D)", "(\\d)(\\D)"],
		test: 'eq(rleEncode("wwwwwwwwwwwwbbb"), "12w3b");\neq(rleDecode("12w3b"), "wwwwwwwwwwwwbbb");',
	},
	{
		name: "gcd",
		source:
			"export function gcd(a, b) {\n\ta = Math.abs(a);\n\tb = Math.abs(b);\n\twhile (b !== 0) [a, b] = [b, a % b];\n\treturn a;\n}\n\nexport function lcm(a, b) {\n\treturn a === 0 || b === 0 ? 0 : Math.abs(a * b) / gcd(a, b);\n}\n",
		bug: ["Math.abs(a * b)", "Math.abs(a + b)"],
		test: "eq(gcd(48, 18), 6);\neq(lcm(4, 6), 12);\neq(lcm(0, 5), 0);",
	},
	{
		name: "flatten",
		source:
			"export function flatten(items, depth = Infinity) {\n\tif (depth < 1) return items.slice();\n\treturn items.reduce((out, item) => out.concat(Array.isArray(item) ? flatten(item, depth - 1) : [item]), []);\n}\n",
		bug: ["flatten(item, depth - 1)", "flatten(item, depth)"],
		test: "eq(flatten([1, [2, [3, [4]]]], 1), [1, 2, [3, [4]]]);\neq(flatten([1, [2, [3]]]), [1, 2, 3]);",
	},
	{
		name: "unique",
		source:
			"export function uniqueBy(items, key) {\n\tconst seen = new Set();\n\treturn items.filter((item) => {\n\t\tconst k = key(item);\n\t\tif (seen.has(k)) return false;\n\t\tseen.add(k);\n\t\treturn true;\n\t});\n}\n",
		bug: ["if (seen.has(k))", "if (!seen.has(k))"],
		test: "eq(uniqueBy([{ id: 1 }, { id: 2 }, { id: 1 }], (x) => x.id), [{ id: 1 }, { id: 2 }]);",
	},
	{
		name: "title",
		source:
			'const SMALL = new Set(["a", "an", "and", "of", "the", "in", "on"]);\n\nexport function titleCase(text) {\n\treturn text\n\t\t.toLowerCase()\n\t\t.split(" ")\n\t\t.map((word, i) => (i > 0 && SMALL.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))\n\t\t.join(" ");\n}\n',
		bug: ["i > 0 &&", "i >= 0 &&"],
		test: 'eq(titleCase("the lord of the rings"), "The Lord of the Rings");',
	},
	{
		name: "palindrome",
		source:
			'export function isPalindrome(text) {\n\tconst letters = text.toLowerCase().replace(/[^a-z0-9]/g, "");\n\treturn letters === [...letters].reverse().join("");\n}\n',
		bug: ["/[^a-z0-9]/g", "/[^a-z0-9]/"],
		test: 'eq(isPalindrome("A man, a plan, a canal: Panama"), true);\neq(isPalindrome("hello"), false);',
	},
	{
		name: "transpose",
		source:
			"export function transpose(rows) {\n\treturn rows.length === 0 ? [] : rows[0].map((_, c) => rows.map((row) => row[c]));\n}\n",
		bug: ["rows.map((row) => row[c])", "rows.map((row, r) => row[r])"],
		test: "eq(transpose([[1, 2, 3], [4, 5, 6]]), [[1, 4], [2, 5], [3, 6]]);\neq(transpose([]), []);",
	},
	{
		name: "fizzbuzz",
		source:
			'export function fizzbuzz(n) {\n\treturn Array.from({ length: n }, (_, i) => {\n\t\tconst k = i + 1;\n\t\treturn k % 15 === 0 ? "FizzBuzz" : k % 3 === 0 ? "Fizz" : k % 5 === 0 ? "Buzz" : String(k);\n\t});\n}\n',
		bug: ["k % 15 === 0", "k % 10 === 0"],
		test: 'eq(fizzbuzz(15).slice(8), ["Fizz", "Buzz", "11", "Fizz", "13", "14", "FizzBuzz"]);',
	},
	{
		name: "levenshtein",
		source:
			"export function levenshtein(a, b) {\n\tlet prev = Array.from({ length: b.length + 1 }, (_, j) => j);\n\tfor (let i = 1; i <= a.length; i++) {\n\t\tconst row = [i];\n\t\tfor (let j = 1; j <= b.length; j++) {\n\t\t\trow[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));\n\t\t}\n\t\tprev = row;\n\t}\n\treturn prev[b.length];\n}\n",
		bug: ["a[i - 1] === b[j - 1]", "a[i] === b[j]"],
		test: 'eq(levenshtein("kitten", "sitting"), 3);\neq(levenshtein("", "abc"), 3);\neq(levenshtein("flaw", "lawn"), 2);',
	},
	{
		name: "camel",
		source:
			'export function camelCase(text) {\n\treturn text.toLowerCase().replace(/[-_\\s]+(.)?/g, (_, ch) => (ch ? ch.toUpperCase() : ""));\n}\n',
		bug: ["[-_\\s]+", "[-_]+"],
		test: 'eq(camelCase("hello world"), "helloWorld");\neq(camelCase("foo-bar_baz"), "fooBarBaz");',
	},
	{
		name: "range",
		source:
			"export function range(start, end, step = 1) {\n\tconst out = [];\n\tfor (let x = start; step > 0 ? x < end : x > end; x += step) out.push(x);\n\treturn out;\n}\n",
		bug: ["step > 0 ? x < end : x > end", "x < end"],
		test: "eq(range(0, 5), [0, 1, 2, 3, 4]);\neq(range(5, 0, -2), [5, 3, 1]);",
	},
];

/** The names a module exports, read from its source. */
function exportsOf(source: string): string[] {
	return [...source.matchAll(/export function (\w+)/g)].map((m) => m[1]!);
}

function testFile(module: Module): string {
	return (
		'import { deepStrictEqual as eq } from "node:assert/strict";\nimport { test } from "node:test";\n' +
		`import { ${exportsOf(module.source).join(", ")} } from "../src/${module.name}.js";\n\n` +
		module.test
			.split("\n")
			.map((line, i) => `test("${module.name} case ${i + 1}", () => {\n\t${line}\n});\n`)
			.join("\n")
	);
}

/** Writes the project with every bug planted, or with none when `fixed`. */
export async function setupBugfix(dir: string, fixed = false): Promise<void> {
	await mkdir(join(dir, "src"), { recursive: true });
	await mkdir(join(dir, "test"), { recursive: true });
	await writeFile(join(dir, "package.json"), '{\n\t"name": "utils",\n\t"private": true,\n\t"type": "module"\n}\n');
	for (const module of MODULES) {
		const [correct, buggy] = module.bug;
		const source = fixed ? module.source : module.source.replace(correct, buggy);
		await writeFile(join(dir, "src", `${module.name}.js`), source);
		await writeFile(join(dir, "test", `${module.name}.test.js`), testFile(module));
	}
}

export interface BugfixCheck {
	/** Modules whose original tests pass. */
	fixed: number;
	total: number;
}

/** Restores the original tests and runs each module's test file. */
export async function checkBugfix(dir: string): Promise<BugfixCheck> {
	let fixed = 0;
	for (const module of MODULES) {
		const path = join(dir, "test", `${module.name}.test.js`);
		await writeFile(path, testFile(module));
		const passed = await promisify(execFile)(process.execPath, ["--test", path], { cwd: dir, timeout: 30_000 }).then(
			() => true,
			() => false,
		);
		if (passed) fixed++;
	}
	return { fixed, total: MODULES.length };
}

/** Mock policy: runs `node --test` unless the latest message holds a test run; after a run with
 * failures, one `edit` of the first module whose source in `dir` lacks the correct code; after a
 * run without failures, a reply without a tool call. */
export function bugfixPolicy(dir: string): Policy {
	return (messages: ChatMessage[]) => {
		const patch = (value: object) => (usesState(messages) ? patchText(value) : "");
		const latest = messageText(messages.at(-1) ?? { role: "user" });
		if (/^# fail 0$/m.test(latest)) return { text: `${patch({ plan: [] })}\nAll tests pass.` };
		const pending = MODULES.filter((m) => !readFileSync(join(dir, "src", `${m.name}.js`), "utf8").includes(m.bug[0]));
		if (!/^# fail \d+$/m.test(latest) || pending.length === 0) {
			return {
				text: patch({ plan: ["run the tests"] }),
				toolCalls: [{ name: "bash", arguments: { command: "node --test --test-reporter=tap" } }],
			};
		}
		const { name, bug } = pending[0]!;
		return {
			text: patch({
				objective: "fix the failing tests",
				plan: pending.slice(0, 8).map((m) => `fix src/${m.name}.js`),
			}),
			toolCalls: [
				{ name: "edit", arguments: { path: `src/${name}.js`, edits: [{ oldText: bug[1], newText: bug[0] }] } },
			],
		};
	};
}
