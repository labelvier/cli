import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, readFileSync, utimesSync, mkdirSync, writeFileSync } from 'node:fs';
import { runSteps, StepError, EXIT } from '../src/steps.js';
import { envComments, missingSecrets } from '../src/env.js';
import { project, fakeSystem, context } from './helpers.js';

const WP_TEMPLATE = '# ports\nHTTP_PORT=8080\nDB_PORT=3391\n\n# Ask a colleague or make your own test key\nMOLLIE_API_KEY=\nDEEPL_API_KEY=\n';

function wp(files = {}, manifest = {}) {
	const p = project({ 'example.env': WP_TEMPLATE, ...files });
	return { ...p, manifest: { name: 'site', type: 'wordpress', root: p.root, ...manifest } };
}

const status = (ctx) => ctx.reports.map(([name, s]) => `${name}:${s}`);

test('envComments takes the comment lines right above a key', () => {
	assert.deepEqual(envComments('# a\n# b\nX=1\n\nY=2\n# c\nZ=\n'), { X: 'a b', Z: 'c' });
});

test('missingSecrets lists empty and absent required keys with their hint', () => {
	const p = project({ '.env': 'MOLLIE_API_KEY=\nOTHER=1\n', 'example.env': WP_TEMPLATE });
	const missing = missingSecrets(path.join(p.root, '.env'), path.join(p.root, 'example.env'), ['MOLLIE_API_KEY', 'DEEPL_API_KEY', 'OTHER']);
	p.cleanup();
	assert.deepEqual(missing, [
		{ key: 'MOLLIE_API_KEY', hint: 'Ask a colleague or make your own test key' },
		{ key: 'DEEPL_API_KEY', hint: null },
	]);
});

test('doctor: wrong node, Docker down and missing composer are reported together', async () => {
	const p = wp({ '.nvmrc': 'v22\n', 'composer.json': '{}' });
	const sys = fakeSystem({ nodeVersion: 'v20.1.0', responses: [[/^docker info/, { code: 1 }], [/^composer/, { code: 127 }]] });
	const ctx = context(p.manifest, sys);
	await assert.rejects(runSteps(ctx, ['doctor']), (err) => {
		assert.match(err.message, /node 22 is needed \(from \.nvmrc\), found v20\.1\.0/);
		assert.match(err.message, /Docker is not running/);
		assert.match(err.message, /composer is not installed/);
		return err instanceof StepError;
	});
	p.cleanup();
});

test('doctor: a busy port in an existing .env names the container that holds it', async () => {
	const p = wp({ '.env': 'HTTP_PORT=8080\n' });
	const sys = fakeSystem({ busyPorts: ['8080'], responses: [[/^docker ps --filter publish=8080/, { stdout: 'other-wordpress-1\n' }]] });
	const ctx = context(p.manifest, sys);
	await assert.rejects(runSteps(ctx, ['doctor']), /port 8080 \(HTTP_PORT\) is in use: container other-wordpress-1 holds it.*change HTTP_PORT in \.env/s);
	p.cleanup();
});

test('first run: busy template ports are moved to free ones in the new .env, the URL follows', async () => {
	const p = wp({ 'example.env': 'DEV_HOST=http://localhost\nHTTP_PORT=80\nDB_PORT=3390\nBROWSERSYNC_PORT=3000\n' });
	const ctx = context(p.manifest, fakeSystem({ busyPorts: ['80', '8080', '3390'] }));
	await runSteps(ctx, ['doctor', 'env']);
	const env = readFileSync(path.join(p.root, '.env'), 'utf8');
	assert.match(env, /^HTTP_PORT=8081$/m);
	assert.match(env, /^DB_PORT=3391$/m);
	assert.match(env, /^BROWSERSYNC_PORT=3000$/m);
	assert.match(env, /^DEV_HOST=http:\/\/localhost:8081$/m);
	assert.match(ctx.reports[1][2], /free ports picked: HTTP_PORT 80 → 8081, DB_PORT 3390 → 3391/);
	p.cleanup();
});

test('first run: a URL behind a local proxy keeps its name, an existing .env is never touched', async () => {
	const p = wp({ 'example.env': 'DEV_HOST=https://peek.test\nHTTP_PORT=80\n' });
	const ctx = context(p.manifest, fakeSystem({ busyPorts: ['80'] }));
	await runSteps(ctx, ['env']);
	assert.match(readFileSync(path.join(p.root, '.env'), 'utf8'), /^DEV_HOST=https:\/\/peek\.test$/m);
	p.cleanup();

	const own = wp({ '.env': 'HTTP_PORT=80\n' });
	await runSteps(context(own.manifest, fakeSystem({ busyPorts: ['80'] })), ['env']);
	assert.match(readFileSync(path.join(own.root, '.env'), 'utf8'), /^HTTP_PORT=80$/m);
	own.cleanup();
});

test('first run: Laravel ports compose falls back to are checked too, APP_URL follows APP_PORT', async () => {
	const p = project({ '.env.example': 'APP_URL=http://localhost\nAPP_KEY=\n' });
	const ctx = context({ name: 'app', type: 'laravel', root: p.root }, fakeSystem({ busyPorts: ['80', '8080'] }));
	await runSteps(ctx, ['env']);
	const env = readFileSync(path.join(p.root, '.env'), 'utf8');
	assert.match(env, /^APP_PORT=8081$/m);
	assert.match(env, /^APP_URL=http:\/\/localhost:8081$/m);
	p.cleanup();
});

test('doctor: ports are not checked when the project containers already run', async () => {
	const p = wp({ 'docker-compose.yml': 'services: {}' });
	const sys = fakeSystem({ busyPorts: ['8080'], responses: [[/compose ps --status running/, { stdout: 'abc\n' }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['doctor']);
	assert.ok(!sys.calls.some((c) => c.startsWith('portFree')));
	p.cleanup();
});

test('env: creates .env from the template and stops with exit 3 while a secret is empty', async () => {
	const p = wp({}, { env: { required: ['MOLLIE_API_KEY'] } });
	const ctx = context(p.manifest);
	await assert.rejects(runSteps(ctx, ['env']), (err) => {
		assert.equal(err.exitCode, EXIT.secrets);
		assert.match(err.message, /\.env created from example\.env/);
		assert.match(err.message, /MOLLIE_API_KEY: Ask a colleague/);
		return true;
	});
	const created = readFileSync(path.join(p.root, '.env'), 'utf8');
	assert.ok(created.startsWith(WP_TEMPLATE));
	assert.match(created, /^SUPERSTART_ADMIN_PASSWORD=[\w-]{16}$/m);
	p.cleanup();
});

test('env: an existing .env is never overwritten', async () => {
	const p = wp({ '.env': 'MOLLIE_API_KEY=test_1\nSUPERSTART_ADMIN_PASSWORD=mine\n' }, { env: { required: ['MOLLIE_API_KEY'] } });
	const ctx = context(p.manifest);
	await runSteps(ctx, ['env']);
	assert.deepEqual(ctx.reports, [['env', 'done', '.env exists']]);
	assert.equal(readFileSync(path.join(p.root, '.env'), 'utf8'), 'MOLLIE_API_KEY=test_1\nSUPERSTART_ADMIN_PASSWORD=mine\n');
	p.cleanup();
});

test('env: skipped when the project has no template', async () => {
	const p = project();
	const ctx = context({ name: 'app', type: 'angular', root: p.root });
	await runSteps(ctx, ['env']);
	assert.deepEqual(status(ctx), ['env:skipped']);
	assert.ok(!existsSync(path.join(p.root, '.env')));
	p.cleanup();
});

test('dependencies: npm ci with a lockfile, npm install without, composer install', async () => {
	const withLock = wp({ 'package.json': '{}', 'package-lock.json': '{}', 'composer.json': '{}' });
	let ctx = context(withLock.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.sys.calls, ['npm ci', 'composer install']);
	withLock.cleanup();

	const noLock = wp({ 'package.json': '{}' });
	ctx = context(noLock.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.sys.calls, ['npm install']);
	noLock.cleanup();
});

test('dependencies: skipped when installs are newer than the lockfiles, rerun when a lockfile changed', async () => {
	const p = wp({
		'package.json': '{}',
		'package-lock.json': '{}',
		'node_modules/.package-lock.json': '{}',
		'composer.json': '{}',
		'composer.lock': '{}',
		'vendor/composer/installed.json': '{}',
	});
	const old = new Date('2020-01-01');
	utimesSync(path.join(p.root, 'package-lock.json'), old, old);
	utimesSync(path.join(p.root, 'composer.lock'), old, old);
	let ctx = context(p.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.reports, [['dependencies', 'skipped', 'up to date']]);
	assert.deepEqual(ctx.sys.calls, []);

	utimesSync(path.join(p.root, 'node_modules/.package-lock.json'), old, new Date('2019-01-01'));
	ctx = context(p.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.sys.calls, ['npm ci']);
	p.cleanup();
});

test('dependencies: WordPress installs the theme; a root without dependencies does not count', async () => {
	const theme = 'wp-content/themes/mytheme';
	const p = wp({
		'.env': 'THEME_FOLDER_NAME=mytheme\n',
		'package.json': '{"scripts":{"install":"cd wp-content/themes/mytheme && npm install"}}',
		[`${theme}/package.json`]: '{"devDependencies":{"x":"1"}}',
		[`${theme}/package-lock.json`]: '{}',
	});
	let ctx = context(p.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.sys.calls, ['npm ci']);
	assert.deepEqual(ctx.reports, [['dependencies', 'done', `npm ci (${theme})`]]);

	mkdirSync(path.join(p.root, theme, 'node_modules'));
	writeFileSync(path.join(p.root, theme, 'node_modules/.package-lock.json'), '{}');
	ctx = context(p.manifest);
	await runSteps(ctx, ['dependencies']);
	assert.deepEqual(ctx.reports, [['dependencies', 'skipped', 'up to date']]);
	p.cleanup();
});

test('dependencies: a failing install stops the run', async () => {
	const p = wp({ 'package.json': '{}', 'package-lock.json': '{}' });
	const ctx = context(p.manifest, fakeSystem({ responses: [[/^npm ci/, { code: 1 }]] }));
	await assert.rejects(runSteps(ctx, ['dependencies']), /npm ci failed/);
	p.cleanup();
});

test('infra: starts containers and waits for the WordPress database', async () => {
	const p = wp({ 'docker-compose.yml': 'services: {}' });
	let pings = 0;
	const sys = fakeSystem();
	const run = sys.run;
	sys.run = (argv) => {
		const r = run(argv);
		if (argv.includes('db')) return { code: pings++ < 1 ? 1 : 0, stdout: '' };
		return r;
	};
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['infra']);
	assert.ok(sys.calls.includes('docker compose up -d'));
	assert.deepEqual(ctx.reports, [['infra', 'done', 'containers started, database ready']]);
	p.cleanup();
});

test('infra: leaves running containers alone, gives up on a database that never comes', async () => {
	const p = wp({ 'docker-compose.yml': 'services: {}' });
	const sys = fakeSystem({ responses: [[/compose ps --status running/, { stdout: 'abc\n' }], [/exec -T db/, { code: 1 }]] });
	const ctx = context(p.manifest, sys);
	await assert.rejects(runSteps(ctx, ['infra']), /database did not come up/);
	assert.ok(!sys.calls.includes('docker compose up -d'));
	p.cleanup();
});

test('infra: skipped without a compose file', async () => {
	const p = project();
	const ctx = context({ name: 'app', type: 'angular', root: p.root });
	await runSteps(ctx, ['infra']);
	assert.deepEqual(status(ctx), ['infra:skipped']);
	p.cleanup();
});

test('run: prints the URL and starts the manifest start command, or skips with --no-run', async () => {
	const p = wp({ '.env': 'DEV_HOST=http://localhost\nHTTP_PORT=8080\n' }, { start: 'npm run watch', admin: { user: 'admin' } });
	let ctx = context(p.manifest);
	await runSteps(ctx, ['run']);
	assert.ok(ctx.lines.includes('  site runs at http://localhost:8080'));
	assert.ok(ctx.lines.includes('  Login: admin'));
	assert.deepEqual(ctx.sys.calls, ['sh: npm run watch']);

	ctx = context(p.manifest, fakeSystem(), { noRun: true });
	await runSteps(ctx, ['run']);
	assert.deepEqual(ctx.sys.calls, []);
	assert.deepEqual(status(ctx), ['run:skipped']);
	p.cleanup();
});

test('hooks run after a step that did work, not after a skipped one; a failing hook stops', async () => {
	const p = wp({ 'docker-compose.yml': 'services: {}' }, { hooks: { after_env: ['echo env'], after_dependencies: ['echo deps'] } });
	writeFileSync(path.join(p.root, '.env'), 'X=1\n');
	const ctx = context(p.manifest);
	await runSteps(ctx, ['env', 'dependencies']);
	assert.ok(ctx.sys.calls.includes('sh: echo env'));
	assert.ok(!ctx.sys.calls.includes('sh: echo deps'));

	const failing = context(p.manifest, fakeSystem({ responses: [[/^sh: echo env/, { code: 2 }]] }));
	await assert.rejects(runSteps(failing, ['env']), /Hook after_env failed: echo env/);
	p.cleanup();
});

test('a full run on a fresh WordPress clone, then a second run that skips the work', async () => {
	const p = wp({ '.nvmrc': '22', 'package.json': '{}', 'package-lock.json': '{}', 'docker-compose.yml': 'services: {}' });
	const pages = [/eval-file/, { stdout: '{"blocks":{"id":5,"url":"http://x/superstart-blokken/","rows":3,"layouts":2,"gutenberg":0,"acf":true},"gutenberg":{"id":6,"url":"http://x/superstart-gutenberg/"}}\n' }];
	const ctx = context(p.manifest, fakeSystem({ responses: [pages] }), { noRun: true });
	await runSteps(ctx);
	assert.deepEqual(status(ctx), ['doctor:done', 'env:done', 'dependencies:done', 'infra:done', 'data:skipped', 'post:done', 'run:skipped']);
	assert.ok(ctx.lines.includes('  Blocks overview: http://x/superstart-blokken/'));

	mkdirSync(path.join(p.root, 'node_modules'));
	writeFileSync(path.join(p.root, 'node_modules/.package-lock.json'), '{}');
	const again = context(p.manifest, fakeSystem({ responses: [[/compose ps --status running/, { stdout: 'abc\n' }], pages] }), { noRun: true });
	await runSteps(again);
	assert.ok(!again.sys.calls.includes('npm ci'));
	assert.ok(!again.sys.calls.includes('docker compose up -d'));
	assert.deepEqual(again.reports[1], ['env', 'done', '.env exists']);
	p.cleanup();
});

test('doctor: PHP that does not fit composer.lock is reported with the failing packages', async () => {
	const p = wp({ 'composer.json': '{}', 'composer.lock': '{}' });
	const sys = fakeSystem({ responses: [[/check-platform-reqs/, { code: 2, stdout: 'php  8.5.7  vimeo/psalm 5.26.1 requires php (~8.3.0)  failed\next-json 8.5.7  success\n' }]] });
	await assert.rejects(runSteps(context(p.manifest, sys), ['doctor']), (err) => {
		assert.match(err.message, /does not fit composer\.lock/);
		assert.match(err.message, /vimeo\/psalm 5\.26\.1 requires php \(~8\.3\.0\) failed/);
		assert.doesNotMatch(err.message, /ext-json/);
		return true;
	});
	p.cleanup();
});

test('doctor: a THEME_FOLDER_NAME without a theme folder names the themes that do exist', async () => {
	const p = wp({ 'example.env': 'THEME_FOLDER_NAME=labelvier\n', 'wp-content/themes/cgk/style.css': '' });
	await assert.rejects(runSteps(context(p.manifest), ['doctor']), /THEME_FOLDER_NAME=labelvier in example\.env \(fix it there, it is committed\), but wp-content\/themes\/labelvier does not exist\. Themes here: cgk/);
	p.cleanup();
});

test('dependencies: initializes submodules a fresh clone does not have yet', async () => {
	const p = wp({ '.gitmodules': '[submodule "x"]' });
	const sys = fakeSystem({ responses: [[/^git submodule status/, { stdout: '-abc123 wp-content/plugins/x\n' }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['dependencies']);
	assert.ok(sys.calls.includes('git submodule update --init --recursive'));
	assert.deepEqual(ctx.reports, [['dependencies', 'done', 'git submodules']]);

	const ready = context(p.manifest, fakeSystem({ responses: [[/^git submodule status/, { stdout: ' abc123 wp-content/plugins/x (heads/main)\n' }]] }));
	await runSteps(ready, ['dependencies']);
	assert.ok(!ready.sys.calls.includes('git submodule update --init --recursive'));
	p.cleanup();
});

test('infra: Laravel gets WWWUSER and WWWGROUP for Sail, .env values win', async () => {
	const p = project({ 'compose.yaml': 'services: {}', '.env': 'WWWGROUP=1000\n' });
	const sys = fakeSystem();
	await runSteps(context({ name: 'app', type: 'laravel', root: p.root }, sys), ['infra']);
	const up = sys.opts[sys.calls.indexOf('docker compose up -d')];
	assert.deepEqual(up.env, { WWWUSER: String(process.getuid()), WWWGROUP: '1000' });
	p.cleanup();
});

test('env: Laravel gets an APP_KEY when it is empty, an existing key is kept', async () => {
	const p = project({ '.env.example': 'APP_NAME=x\nAPP_KEY=\nAPP_PORT=8200\n' });
	const manifest = { name: 'app', type: 'laravel', root: p.root };
	let ctx = context(manifest);
	await runSteps(ctx, ['env']);
	const first = readFileSync(path.join(p.root, '.env'), 'utf8');
	assert.match(first, /^APP_KEY=base64:[A-Za-z0-9+/]{43}=$/m);
	assert.match(first, /^APP_PORT=8200$/m);
	assert.deepEqual(ctx.reports, [['env', 'done', '.env created from .env.example, generated APP_KEY']]);

	ctx = context(manifest);
	await runSteps(ctx, ['env']);
	assert.equal(readFileSync(path.join(p.root, '.env'), 'utf8'), first);
	p.cleanup();
});

test('env: a FontAwesome Pro dependency without a token stops with exit 3 and how to add it', async () => {
	const home = project();
	const p = wp({ 'wp-content/themes/mytheme/package.json': '{"dependencies":{"@fortawesome/fontawesome-pro":"6.7.2"}}', '.env': 'THEME_FOLDER_NAME=mytheme\n' });
	const ctx = { ...context(p.manifest), home: home.root };
	await assert.rejects(runSteps(ctx, ['env']), (err) => {
		assert.equal(err.exitCode, EXIT.secrets);
		assert.match(err.message, /FontAwesome Pro \(wp-content\/themes\/mytheme\): add these two lines to ~\/\.npmrc/);
		assert.match(err.message, /\/\/npm\.fontawesome\.com\/:_authToken=<token from a colleague>/);
		return true;
	});
	writeFileSync(path.join(home.root, '.npmrc'), '//npm.fontawesome.com/:_authToken=abc\n');
	await runSteps({ ...context(p.manifest), home: home.root }, ['env']);
	p.cleanup();
	home.cleanup();
});

test('run lists keys that are empty in .env or that docker compose expects', async () => {
	const p = wp({ '.env': 'DEV_HOST=http://localhost\nMAPS_KEY=\nFILLED=x\n', 'docker-compose.yml': 'environment:\n  A: ${MAPBOXTOKEN}\n  B: ${FILLED}\n  C: ${WITH_DEFAULT:-1}\n' });
	const ctx = context(p.manifest, fakeSystem(), { noRun: true });
	await runSteps(ctx, ['run']);
	assert.ok(ctx.lines.includes('  Empty in .env (secrets from a colleague? fill in what you need): MAPBOXTOKEN, MAPS_KEY'));
	p.cleanup();
});

test('dependencies: a broken submodule setup and a build without style.css are warnings, not silent', async () => {
	const theme = 'wp-content/themes/mytheme';
	const p = wp({ '.gitmodules': '[submodule "x"]', '.env': 'THEME_FOLDER_NAME=mytheme\n', [`${theme}/package.json`]: '{"scripts":{"build":"l4 build"}}', [`${theme}/node_modules/.package-lock.json`]: '{}' });
	const sys = fakeSystem({ responses: [[/^git submodule status/, { code: 128, stderr: "fatal: no submodule mapping found in .gitmodules for path 'git'\n" }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['dependencies']);
	assert.match(ctx.reports[0][2], /⚠ submodules not fetched, the project's submodule setup is broken \(fatal: no submodule mapping found in \.gitmodules for path 'git'\)/);
	assert.match(ctx.reports[0][2], /⚠ theme build made no style\.css/);
	assert.ok(!sys.calls.includes('git submodule update --init --recursive'));
	p.cleanup();
});
