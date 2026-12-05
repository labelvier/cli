import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { validateManifest, loadManifest, findManifest, ManifestError } from '../src/manifest.js';
import { project } from './helpers.js';

test('a minimal manifest is valid', () => {
	assert.deepEqual(validateManifest({ name: 'klant-site', type: 'wordpress' }), []);
});

test('the full example from the plan is valid', () => {
	const p = project({ '.nvmrc': 'v22', '.env.example': '', 'dev/fixtures.yml': '' });
	const errors = validateManifest(
		{
			name: 'klantnaam-website',
			type: 'wordpress',
			node: '.nvmrc',
			env: { template: '.env.example', required: ['DEEPL_API_KEY', 'MOLLIE_API_KEY'] },
			data: { strategy: 'fixtures', fixtures: 'dev/fixtures.yml' },
			content: { blocks_page: true, gutenberg_page: true },
			uploads: { proxy: 'https://staging.klantnaam.nl' },
			admin: { user: 'admin', email: 'dev@labelvier.nl' },
			hooks: { after_data: ['wp language core install nl_NL --activate'] },
			start: 'npm run dev',
			depends_on: [{ repo: 'git@github.com:labelvier/example-backend.git', path: '../example-backend' }],
		},
		p.root,
	);
	p.cleanup();
	assert.deepEqual(errors, []);
});

test('name and type are required', () => {
	assert.deepEqual(validateManifest({}), ['name: required', 'type: required']);
});

test('not a mapping', () => {
	assert.match(validateManifest(['a'])[0], /YAML mapping/);
	assert.match(validateManifest(null)[0], /YAML mapping/);
});

test('unknown keys are errors, at every level', () => {
	const errors = validateManifest({ name: 'a', type: 'laravel', foo: 1, env: { secrets: [] } });
	assert.ok(errors.some((e) => e.startsWith('foo: unknown key')));
	assert.ok(errors.some((e) => e.startsWith('env.secrets: unknown key')));
});

test('wrong values and types get a readable error', () => {
	const errors = validateManifest({
		name: 'Bad Name',
		type: 'drupal',
		env: { required: ['lower_case', 3] },
		admin: { email: 'nope' },
		uploads: 'x',
	});
	assert.ok(errors.includes('name: "Bad Name" is not valid (lowercase letters, digits and dashes)'));
	assert.ok(errors.includes('type: "drupal" is not allowed (use one of: wordpress, laravel, angular)'));
	assert.ok(errors.includes('env.required[0]: "lower_case" is not valid (env variable names in CAPS)'));
	assert.ok(errors.includes('env.required[1]: must be a string, got number'));
	assert.ok(errors.includes('admin.email: "nope" is not valid (an email address)'));
	assert.ok(errors.includes('uploads: must be a object, got string'));
});

test('WordPress-only keys are refused for other stacks', () => {
	const errors = validateManifest({ name: 'a', type: 'laravel', content: { blocks_page: true }, uploads: { proxy: 'https://x.nl' } });
	assert.deepEqual(errors, [
		'content: only for type wordpress, this project is laravel',
		'uploads: only for type wordpress, this project is laravel',
	]);
});

test('paths must exist relative to the project root', () => {
	const p = project({ '.nvmrc': '22' });
	const errors = validateManifest({ name: 'a', type: 'angular', node: '.nvmrc', env: { template: '.env.missing' } }, p.root);
	p.cleanup();
	assert.deepEqual(errors, ['env.template: file ".env.missing" does not exist']);
});

test('the chosen data strategy needs its own key', () => {
	assert.deepEqual(validateManifest({ name: 'a', type: 'wordpress', data: { strategy: 'baseline' } }), [
		'data.baseline: required when data.strategy is baseline',
	]);
});

test('depends_on items need repo and path', () => {
	assert.deepEqual(validateManifest({ name: 'a', type: 'angular', depends_on: [{ repo: 'x' }, 'y'] }), [
		'depends_on[0].path: required',
		'depends_on[1]: must be a object, got string',
	]);
});

test('loadManifest reports every problem at once, and broken YAML', () => {
	const p = project({ '.starterkit.yml': 'name: Bad\ntype: nope\n', 'broken/.starterkit.yml': 'name: [' });
	assert.throws(() => loadManifest(path.join(p.root, '.starterkit.yml')), (err) => err instanceof ManifestError && err.errors.length === 2);
	assert.throws(() => loadManifest(path.join(p.root, 'broken/.starterkit.yml')), /YAML does not parse/);
	p.cleanup();
});

test('loadManifest adds root and file', () => {
	const p = project({ '.starterkit.yml': 'name: a\ntype: angular\n' });
	const m = loadManifest(path.join(p.root, '.starterkit.yml'));
	assert.equal(m.root, p.root);
	assert.equal(m.type, 'angular');
	p.cleanup();
});

test('findManifest walks up from a subdirectory, null when there is none', () => {
	const p = project({ '.starterkit.yml': 'name: a\ntype: angular\n' });
	mkdirSync(path.join(p.root, 'wp-content/themes/x'), { recursive: true });
	assert.equal(findManifest(path.join(p.root, 'wp-content/themes/x')), path.join(p.root, '.starterkit.yml'));
	p.cleanup();
	const empty = project();
	assert.equal(findManifest(empty.root), null);
	empty.cleanup();
});
