import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** A throwaway project dir with the given files ({ 'path/in/root': 'content' }). */
export function project(files = {}) {
	const root = mkdtempSync(path.join(tmpdir(), 'superstart-'));
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		writeFileSync(path.join(root, name), content);
	}
	return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/**
 * Fake system: records every call as a string and answers from `responses`, a list of
 * [regex, { code, stdout }] matched against the command line. Unmatched calls succeed silently.
 * busyPorts: ports portFree() reports as taken.
 */
export function fakeSystem({ responses = [], busyPorts = [], nodeVersion = 'v22.1.0' } = {}) {
	const calls = [];
	const opts = [];
	const answer = (line) => {
		if (line === 'node --version') return { code: 0, stdout: `${nodeVersion}\n` };
		const hit = responses.find(([re]) => re.test(line));
		return { code: 0, stdout: '', ...(hit ? hit[1] : {}) };
	};
	return {
		calls,
		opts,
		run(argv, options = {}) {
			const line = argv.join(' ');
			calls.push(line);
			opts.push(options);
			return answer(line);
		},
		shell(command) {
			calls.push(`sh: ${command}`);
			return answer(`sh: ${command}`);
		},
		async portFree(port) {
			calls.push(`portFree ${port}`);
			return !busyPorts.includes(String(port));
		},
		async sleep() {},
	};
}

/** A context for runSteps with a fake system; `reports` collects [step, result]. */
export function context(manifest, sys = fakeSystem(), options = {}) {
	const reports = [];
	const lines = [];
	return {
		// Never the real ~/.cache: a fresh dir per context.
		cacheDir: mkdtempSync(path.join(tmpdir(), 'superstart-cache-')),
		manifest,
		sys,
		options,
		dbTries: 2,
		reports,
		lines,
		log: (line) => lines.push(line),
		report: (name, result) => reports.push([name, result.status, result.note]),
	};
}
