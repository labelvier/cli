import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { main } from '../src/cli.js';
import { detectType, slug } from '../src/init.js';
import { validateManifest } from '../src/manifest.js';
import { parse } from 'yaml';
import { project, fakeSystem } from './helpers.js';

function run(argv, cwd, sys = fakeSystem()) {
	const lines = [];
	return main(argv, { cwd, sys, log: (l) => lines.push(l) }).then((code) => ({ code, out: lines.join('\n'), sys }));
}

test('--help and help print the usage', async () => {
	const p = project();
	for (const argv of [['--help'], ['help'], ['-h']]) {
		const { code, out } = await run(argv, p.root);
		assert.equal(code, 0);
		assert.match(out, /Usage: labelvier superstart/);
	}
	p.cleanup();
});

test('an unknown command says so and exits 1', async () => {
	const p = project();
	const { code, out } = await run(['nope'], p.root);
	assert.equal(code, 1);
	assert.match(out, /Unknown command: nope/);
	p.cleanup();
});

test('without a manifest it points to init', async () => {
	const p = project();
	await assert.rejects(run([], p.root), /No \.starterkit\.yml.*labelvier superstart init/s);
	p.cleanup();
});

test('validate passes a good manifest and lists every problem of a bad one', async () => {
	const p = project({ '.starterkit.yml': 'name: site\ntype: wordpress\n' });
	assert.equal((await run(['validate'], p.root)).code, 0);
	p.cleanup();
	const bad = project({ '.starterkit.yml': 'name: Site\ntype: x\n' });
	await assert.rejects(run(['validate'], bad.root), (err) => err.errors.length === 2);
	bad.cleanup();
});

test('doctor runs only the doctor step', async () => {
	const p = project({ '.starterkit.yml': 'name: app\ntype: angular\n' });
	const { sys } = await run(['doctor'], p.root);
	assert.ok(!sys.calls.some((c) => c.startsWith('npm')));
	p.cleanup();
});

test('init detects the stack and writes a manifest that keeps the contract', async () => {
	const p = project({ 'wp-content/.keep': '', '.nvmrc': '22', 'example.env': 'A=1\n' });
	const { code } = await run(['init'], p.root);
	assert.equal(code, 0);
	const data = parse(readFileSync(path.join(p.root, '.starterkit.yml'), 'utf8'));
	assert.equal(data.type, 'wordpress');
	assert.equal(data.env.template, 'example.env');
	assert.equal(data.node, '.nvmrc');
	assert.deepEqual(validateManifest(data, p.root), []);
	await assert.rejects(run(['init'], p.root), /already exists/);
	p.cleanup();
});

test('init needs --type when it cannot tell, and refuses an unknown one', async () => {
	const p = project();
	await assert.rejects(run(['init'], p.root), /--type wordpress\|laravel\|angular/);
	await assert.rejects(run(['init', '--type', 'drupal'], p.root), /Cannot tell/);
	assert.equal((await run(['init', '--type', 'angular'], p.root)).code, 0);
	p.cleanup();
});

test('detectType and slug', () => {
	const l = project({ artisan: '' });
	assert.equal(detectType(l.root), 'laravel');
	l.cleanup();
	const a = project({ 'angular.json': '{}' });
	assert.equal(detectType(a.root), 'angular');
	a.cleanup();
	assert.equal(slug('My App_2'), 'my-app-2');
	assert.equal(slug('---'), 'project');
});

test('init un-ignores the manifest when .gitignore ignores every dotfile', async () => {
	const { spawnSync } = await import('node:child_process');
	const p = project({ 'wp-content/.keep': '', '.gitignore': '.*\n!.gitignore\n' });
	spawnSync('git', ['init', '-q'], { cwd: p.root });
	const { out } = await run(['init'], p.root);
	assert.match(out, /Added !\.starterkit\.yml to \.gitignore/);
	assert.notEqual(spawnSync('git', ['check-ignore', '-q', '.starterkit.yml'], { cwd: p.root }).status, 0);
	p.cleanup();
});

test('fresh and db ask first, stop on no, and need --yes without a terminal', async () => {
	const p = project({ '.starterkit.yml': 'name: app\ntype: angular\n' });
	const lines = [];
	const no = () => Promise.resolve(false);
	await assert.rejects(main(['db'], { cwd: p.root, sys: fakeSystem(), log: (l) => lines.push(l), ask: no }), /Stopped, nothing was changed/);

	const sys = fakeSystem();
	const yes = () => Promise.resolve(true);
	assert.equal(await main(['db'], { cwd: p.root, sys, log: () => {}, ask: yes }), 0);

	let asked = false;
	const spy = () => { asked = true; return Promise.resolve(true); };
	assert.equal(await main(['fresh', '--yes', '--no-run'], { cwd: p.root, sys: fakeSystem(), log: () => {}, ask: spy }), 0);
	assert.equal(asked, false);
	p.cleanup();
});

test('without a manifest it runs with what it detects, from a subfolder too', async () => {
	const { mkdirSync } = await import('node:fs');
	const p = project({ 'angular.json': '{}', '.git/HEAD': '' });
	mkdirSync(path.join(p.root, 'src'));
	const lines = [];
	const code = await main(['--no-run'], { cwd: path.join(p.root, 'src'), sys: fakeSystem(), log: (l) => lines.push(l) });
	assert.equal(code, 0);
	assert.ok(lines.some((l) => /No \.starterkit\.yml yet: running as an angular project with the defaults/.test(l)));
	await assert.rejects(main(['validate'], { cwd: p.root, sys: fakeSystem(), log: () => {} }), /No \.starterkit\.yml to validate/);
	p.cleanup();
});
