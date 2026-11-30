import { existsSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { MANIFEST_FILE } from './manifest.js';
import { RUNNERS } from './runners.js';
import { StepError } from './errors.js';

/** Guess the project type from the files in its root. */
export function detectType(root) {
	const has = (f) => existsSync(path.join(root, f));
	if (has('wp-content')) return 'wordpress';
	if (has('artisan')) return 'laravel';
	if (has('angular.json')) return 'angular';
	return null;
}

export function slug(name) {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
}

/** The text of a starter manifest for this root: only what was detected, the rest as comments. */
export function manifestFor(root, type) {
	const has = (f) => existsSync(path.join(root, f));
	const template = RUNNERS[type].envTemplates.find(has);
	const lines = [
		`# Superstart manifest: what this project needs to run locally. No secrets in here.`,
		`# The contract (every key, per stack): docs/superstart.md in github.com/labelvier/cli`,
		`name: ${slug(path.basename(root))}`,
		`type: ${type}`,
	];
	if (has('.nvmrc')) lines.push('node: .nvmrc');
	if (template) {
		lines.push('env:', `  template: ${template}`, '  required: []   # secrets you fill in yourself, e.g. [MOLLIE_API_KEY]');
	}
	lines.push(
		...(type === 'wordpress' ? ['# uploads:', '#   proxy: https://staging.example.nl   # missing uploads come from here'] : []),
		'# start: npm run dev',
		'# hooks:',
		'#   after_infra:',
		'#     - echo "runs after docker compose is up"',
	);
	return lines.join('\n') + '\n';
}

/** Write a manifest in root. Returns its path; throws when one exists or the type is unknown. */
export function init(root, { type } = {}) {
	const target = path.join(root, MANIFEST_FILE);
	if (existsSync(target)) throw new StepError(`${MANIFEST_FILE} already exists in ${root}`);
	const projectType = type ?? detectType(root);
	if (!projectType || !RUNNERS[projectType]) {
		throw new StepError(`Cannot tell the project type. Pass it: --type ${Object.keys(RUNNERS).join('|')}`);
	}
	writeFileSync(target, manifestFor(root, projectType));
	return { file: target, unignored: unignore(root) };
}

/**
 * Many projects ignore every dotfile (`.*` in .gitignore). Then the manifest could never be
 * committed: add `!.starterkit.yml` to the .gitignore. Returns true when it did.
 */
export function unignore(root) {
	const ignored = spawnSync('git', ['check-ignore', '-q', MANIFEST_FILE], { cwd: root }).status === 0;
	if (!ignored) return false;
	const gitignore = path.join(root, '.gitignore');
	const current = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
	appendFileSync(gitignore, `${current && !current.endsWith('\n') ? '\n' : ''}\n# Superstart manifest (labelvier superstart)\n!${MANIFEST_FILE}\n`);
	return spawnSync('git', ['check-ignore', '-q', MANIFEST_FILE], { cwd: root }).status !== 0;
}
