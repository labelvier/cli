import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export const MANIFEST_FILE = '.starterkit.yml';
export const TYPES = ['wordpress', 'laravel', 'angular'];
export const DATA_STRATEGIES = ['fixtures', 'baseline'];
export const HOOKS = ['after_env', 'after_dependencies', 'after_infra', 'after_data', 'after_post'];

/**
 * The manifest contract. Every key a manifest may hold, with its type; anything else is an error.
 * `only` limits a key to some project types, `path` means the value is a file that must exist
 * (relative to the project root), `values` lists the allowed strings.
 * docs/superstart.md documents the same contract for humans: keep both in step.
 */
export const SCHEMA = {
	name: { type: 'string', required: true, pattern: /^[a-z0-9][a-z0-9-]*$/, hint: 'lowercase letters, digits and dashes' },
	type: { type: 'string', required: true, values: TYPES },
	node: { type: 'string', path: true },
	env: {
		type: 'object',
		keys: {
			template: { type: 'string', path: true },
			required: { type: 'list', of: 'string', pattern: /^[A-Z_][A-Z0-9_]*$/, hint: 'env variable names in CAPS' },
		},
	},
	data: {
		type: 'object',
		keys: {
			strategy: { type: 'string', values: DATA_STRATEGIES },
			fixtures: { type: 'string', path: true },
			generate: { type: 'boolean' },
			baseline: { type: 'string' },
		},
	},
	content: {
		type: 'object',
		only: ['wordpress'],
		keys: {
			blocks_page: { type: 'boolean' },
			gutenberg_page: { type: 'boolean' },
		},
	},
	uploads: {
		type: 'object',
		only: ['wordpress'],
		keys: {
			proxy: { type: 'string', pattern: /^https?:\/\/\S+$/, hint: 'a full http(s) URL' },
		},
	},
	admin: {
		type: 'object',
		keys: {
			user: { type: 'string' },
			email: { type: 'string', pattern: /^\S+@\S+\.\S+$/, hint: 'an email address' },
		},
	},
	hooks: {
		type: 'object',
		keys: Object.fromEntries(HOOKS.map((h) => [h, { type: 'list', of: 'string' }])),
	},
	start: { type: 'string' },
	depends_on: {
		type: 'list',
		of: 'object',
		keys: {
			repo: { type: 'string', required: true },
			path: { type: 'string', required: true },
		},
	},
};

/** Walk up from `dir` to the first directory with a manifest. Returns its path, or null. */
export function findManifest(dir) {
	let current = path.resolve(dir);
	for (;;) {
		const file = path.join(current, MANIFEST_FILE);
		if (existsSync(file)) return file;
		const parent = path.dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

export class ManifestError extends Error {
	constructor(file, errors) {
		super(`${file} is not valid:\n${errors.map((e) => `  - ${e}`).join('\n')}`);
		this.errors = errors;
	}
}

/** Read, parse and validate a manifest. Throws ManifestError with every problem at once. */
export function loadManifest(file) {
	let data;
	try {
		data = parse(readFileSync(file, 'utf8'));
	} catch (err) {
		throw new ManifestError(file, [`YAML does not parse: ${err.message.split('\n')[0]}`]);
	}
	const errors = validateManifest(data, path.dirname(file));
	if (errors.length) throw new ManifestError(file, errors);
	return { ...data, root: path.dirname(file), file };
}

function typeOf(value) {
	if (Array.isArray(value)) return 'list';
	if (value === null) return 'null';
	return typeof value;
}

/** Returns a list of readable problems; empty when the manifest keeps the contract. */
export function validateManifest(data, root) {
	if (typeOf(data) !== 'object') return ['the file must hold a YAML mapping (key: value lines)'];
	const errors = [];
	checkKeys(data, SCHEMA, '', data.type, root, errors);
	const strategy = data.data?.strategy;
	if (strategy && typeOf(data.data) === 'object' && data.data[strategy] === undefined) {
		errors.push(`data.${strategy}: required when data.strategy is ${strategy}`);
	}
	return errors;
}

function checkKeys(obj, schema, prefix, projectType, root, errors) {
	for (const key of Object.keys(obj)) {
		if (!schema[key]) errors.push(`${prefix}${key}: unknown key (allowed: ${Object.keys(schema).join(', ')})`);
	}
	for (const [key, rule] of Object.entries(schema)) {
		const name = `${prefix}${key}`;
		if (obj[key] === undefined || obj[key] === null) {
			if (rule.required) errors.push(`${name}: required`);
			continue;
		}
		if (rule.only && TYPES.includes(projectType) && !rule.only.includes(projectType)) {
			errors.push(`${name}: only for type ${rule.only.join(' or ')}, this project is ${projectType}`);
			continue;
		}
		checkValue(obj[key], rule, name, projectType, root, errors);
	}
}

function checkValue(value, rule, name, projectType, root, errors) {
	const actual = typeOf(value);
	if (actual !== rule.type) {
		errors.push(`${name}: must be a ${rule.type}, got ${actual}`);
		return;
	}
	if (rule.type === 'object') {
		checkKeys(value, rule.keys, `${name}.`, projectType, root, errors);
		return;
	}
	if (rule.type === 'list') {
		value.forEach((item, i) => {
			const itemRule = { ...rule, type: rule.of };
			if (rule.of === 'object') {
				if (typeOf(item) !== 'object') errors.push(`${name}[${i}]: must be a object, got ${typeOf(item)}`);
				else checkKeys(item, rule.keys, `${name}[${i}].`, projectType, root, errors);
			} else {
				checkValue(item, itemRule, `${name}[${i}]`, projectType, root, errors);
			}
		});
		return;
	}
	if (rule.values && !rule.values.includes(value)) {
		errors.push(`${name}: "${value}" is not allowed (use one of: ${rule.values.join(', ')})`);
	}
	if (rule.pattern && typeof value === 'string' && !rule.pattern.test(value)) {
		errors.push(`${name}: "${value}" is not valid (${rule.hint})`);
	}
	if (rule.path && root && !existsSync(path.resolve(root, value))) {
		errors.push(`${name}: file "${value}" does not exist`);
	}
}
