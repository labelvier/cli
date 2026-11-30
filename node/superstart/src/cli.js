#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MANIFEST_FILE, findManifest, loadManifest, ManifestError } from './manifest.js';
import { runSteps, StepError, STEPS } from './steps.js';
import { init, detectType, slug } from './init.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { system } from './system.js';
import { confirm, closePrompt, interactive } from '../../lib/prompt.js';

const HELP = `Usage: labelvier superstart [command] [options]

Run a Label Vier project locally with one command. A ${MANIFEST_FILE} in the root says where a
project differs from the defaults; without one the stack is detected.
Every step checks whether it is already done and skips itself, so running it again is safe.

Commands
  (none)                 All steps: ${STEPS.map((s) => s.name).join(', ')}
  doctor                 Only check Node, Docker, Composer, free ports and the manifest
  validate               Only check ${MANIFEST_FILE} against the contract
  init [--type <type>]   Write a starter ${MANIFEST_FILE} for this project (wordpress|laravel|angular)
  fresh [--yes]          All steps, but empty the local database first and fill it again
  db [--yes]             Only empty the local database and fill it again (containers up, data step)

Options
  --no-run               Do everything but start the dev server
  --yes, -y              Do not ask before emptying the local database (fresh, db)
  --help, -h             This help

Exit codes: 0 ok, 1 failed, 3 a secret in .env still needs a value.`;

const color = !process.env.NO_COLOR && process.stdout.isTTY;
const paint = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const green = paint('0;32');
const red = paint('0;31');
const bold = paint('1');

const reporter = (log) => (name, result) => {
	const mark = result.status === 'done' ? green('✓') : '–';
	log(`${mark} ${bold(name.padEnd(13))}${result.note ?? ''}`);
};

/** The project root without a manifest: the nearest folder with a .git, else cwd. */
function projectRoot(cwd) {
	for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
		if (existsSync(path.join(dir, '.git'))) return dir;
		if (path.dirname(dir) === dir) return path.resolve(cwd);
	}
}

/**
 * The project's manifest, or, when it has none yet, one made from what superstart detects (stack
 * from wp-content / artisan / angular.json, defaults for the rest). A first clone then works with
 * one command; `superstart init` writes the manifest to commit.
 */
function requireManifest(cwd, log = () => {}) {
	const file = findManifest(cwd);
	if (file) return loadManifest(file);
	const root = projectRoot(cwd);
	const type = detectType(root);
	if (!type) {
		throw new StepError(`No ${MANIFEST_FILE} in ${cwd} or a parent directory, and the stack is not recognisable (no wp-content, artisan or angular.json).\nCreate one with: labelvier superstart init --type wordpress|laravel|angular`);
	}
	log(`No ${MANIFEST_FILE} yet: running as ${/^[aeiou]/.test(type) ? "an" : "a"} ${type} project with the defaults. To commit them: labelvier superstart init`);
	return { name: slug(path.basename(root)), type, root, file: null, detected: true };
}

/** fresh and db throw away the local database: ask first, unless --yes. */
async function confirmEmpty(manifest, yes, ask) {
	if (yes) return;
	if (!interactive && ask === confirm) throw new StepError('This empties the local database. Pass --yes to confirm without a terminal.');
	const ok = await ask(`This empties the LOCAL database of ${manifest.name} (${manifest.root}) and fills it again. Continue?`, { defaultValue: false });
	closePrompt();
	if (!ok) throw new StepError('Stopped, nothing was changed.');
}

export async function main(argv, { cwd = process.cwd(), sys = system, log = console.log, ask = confirm } = {}) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			'no-run': { type: 'boolean' },
			yes: { type: 'boolean', short: 'y' },
			type: { type: 'string' },
			help: { type: 'boolean', short: 'h' },
		},
	});
	const [command, ...rest] = positionals;
	if (values.help || command === 'help') {
		log(HELP);
		return 0;
	}
	if (rest.length) throw new StepError(`Too many arguments: ${rest.join(' ')}`);

	const ctx = (manifest, extra = {}) => ({ manifest, sys, log, report: reporter(log), options: { noRun: values['no-run'], ...extra } });

	switch (command) {
		case undefined: {
			const manifest = requireManifest(cwd, log);
			log(`${bold('Superstart')} ${manifest.name} (${manifest.type})`);
			await runSteps(ctx(manifest));
			return 0;
		}
		case 'doctor':
			await runSteps(ctx(requireManifest(cwd, log)), ['doctor']);
			return 0;
		case 'validate': {
			if (!findManifest(cwd)) throw new StepError(`No ${MANIFEST_FILE} to validate. Create one with: labelvier superstart init`);
			const manifest = requireManifest(cwd);
			log(`${green('✓')} ${manifest.file} keeps the contract`);
			return 0;
		}
		case 'init': {
			const { file, unignored } = init(cwd, { type: values.type });
			log(`${green('✓')} Wrote ${file}. Check it, add the secrets under env.required and commit it.`);
			if (unignored) log(`${green('✓')} Added !${MANIFEST_FILE} to .gitignore: it ignored dotfiles, so the manifest could not be committed.`);
			return 0;
		}
		case 'fresh':
		case 'db': {
			const manifest = requireManifest(cwd, log);
			await confirmEmpty(manifest, values.yes, ask);
			log(`${bold('Superstart')} ${manifest.name} (${manifest.type}), ${command === 'fresh' ? 'fresh database' : 'database only'}`);
			await runSteps(ctx(manifest, { fresh: true }), command === 'fresh' ? undefined : ['doctor', 'infra', 'data']);
			return 0;
		}
		default:
			log(`${red('✗')} Unknown command: ${bold(command)}\n`);
			log(HELP);
			return 1;
	}
}

// Run when executed directly (not when a test imports main).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (err) {
		if (err instanceof StepError || err instanceof ManifestError || err.code?.startsWith?.('ERR_PARSE_ARGS')) {
			console.error(`${red('✗')} ${err.message}`);
			process.exitCode = err.exitCode ?? 1;
		} else {
			throw err;
		}
	}
}
