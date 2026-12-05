import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from '../../lib/env.js';

/**
 * The comment lines straight above each key in an env template, joined: that is where a project
 * explains a secret ("ask a colleague or make your own test key").
 */
export function envComments(text) {
	const comments = {};
	let pending = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('#')) {
			pending.push(line.replace(/^#+\s*/, ''));
			continue;
		}
		const eq = line.indexOf('=');
		if (eq > 0) {
			const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
			if (pending.length) comments[key] = pending.join(' ');
		}
		pending = [];
	}
	return comments;
}

/** Required keys that are missing or empty in the .env, each with the template's comment. */
export function missingSecrets(envFile, templateFile, required = []) {
	const env = parseEnv(readFileSync(envFile, 'utf8'));
	const comments = templateFile ? envComments(readFileSync(templateFile, 'utf8')) : {};
	return required.filter((key) => !env[key]).map((key) => ({ key, hint: comments[key] ?? null }));
}

/**
 * Fill keys that are empty in the .env (`KEY=` or absent) with generated values. A key that
 * already has a value is never touched. Returns the keys it filled.
 */
export function fillEmpty(envFile, generators = {}) {
	let text = readFileSync(envFile, 'utf8');
	const env = parseEnv(text);
	const filled = [];
	for (const [key, make] of Object.entries(generators)) {
		if (env[key]) continue;
		const line = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, 'm');
		const value = make();
		text = line.test(text) ? text.replace(line, (_, head) => head + value) : `${text}${text.endsWith('\n') || !text ? '' : '\n'}${key}=${value}\n`;
		filled.push(key);
	}
	if (filled.length) writeFileSync(envFile, text);
	return filled;
}

/** Set keys in the .env: replace their line, or append it. Other lines stay as they are. */
export function setValues(envFile, values) {
	let text = readFileSync(envFile, 'utf8');
	for (const [key, value] of Object.entries(values)) {
		const line = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, 'm');
		text = line.test(text) ? text.replace(line, (_, head) => head + value) : `${text}${text.endsWith('\n') || !text ? '' : '\n'}${key}=${value}\n`;
	}
	writeFileSync(envFile, text);
}

/**
 * Private npm registries a project needs a token for, keyed by the package that gives them away.
 * The token is a secret: it comes from a colleague and goes in ~/.npmrc once, for every project.
 */
export const NPM_TOKENS = [
	{
		test: (name) => /^@fortawesome\/.*pro/.test(name),
		host: 'npm.fontawesome.com',
		name: 'FontAwesome Pro',
		lines: ['@fortawesome:registry=https://npm.fontawesome.com/', '//npm.fontawesome.com/:_authToken=<token from a colleague>'],
	},
];

function npmrcHasToken(file, host) {
	if (!existsSync(file)) return false;
	const match = readFileSync(file, 'utf8').match(new RegExp(`//${host.replace(/\./g, '\\.')}/:_authToken=(.*)`));
	if (!match) return false;
	const value = match[1].trim();
	// A token from an environment variable: ${FONTAWESOME_NPM_AUTH_TOKEN}
	const fromEnv = value.match(/^\$\{(\w+)\}$/);
	return fromEnv ? Boolean(process.env[fromEnv[1]]) : value !== '';
}

/** Registries the package.json files in dirs need a token for that no .npmrc (project or ~) has. */
export function missingNpmTokens(root, dirs, home) {
	const missing = [];
	for (const registry of NPM_TOKENS) {
		const needing = dirs.filter((dir) => {
			try {
				const pkg = JSON.parse(readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
				return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some(registry.test);
			} catch {
				return false;
			}
		});
		if (!needing.length) continue;
		const npmrcs = [...new Set([...needing.map((d) => path.join(root, d, '.npmrc')), path.join(root, '.npmrc'), path.join(home, '.npmrc')])];
		if (!npmrcs.some((f) => npmrcHasToken(f, registry.host))) missing.push({ ...registry, dirs: needing });
	}
	return missing;
}

/**
 * Keys that are probably secrets still to fill in: empty in the .env, or used by the compose file
 * (`${KEY}` without a default) and missing from the .env. Only a hint: many are optional.
 */
export function emptyKeys(envFile, composeText = '') {
	const text = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
	const env = parseEnv(text);
	const empty = new Set(Object.keys(env).filter((key) => env[key] === '' && new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`, 'm').test(text)));
	for (const match of composeText.matchAll(/\$\{(\w+)\}/g)) {
		if (!env[match[1]]) empty.add(match[1]);
	}
	return [...empty].sort();
}
