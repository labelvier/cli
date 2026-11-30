import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { runSteps } from '../src/steps.js';
import { proxyConf, pagesResult, PROXY_CONF } from '../src/post.js';
import { wpArgv } from '../src/data.js';
import { project, fakeSystem, context } from './helpers.js';

const WP = 'docker compose exec -T wordpress';
const PAGES_JSON = '{"blocks":{"id":5,"url":"http://localhost:8080/superstart-blokken/","rows":7,"layouts":3,"gutenberg":1,"acf":true},"gutenberg":{"id":6,"url":"http://localhost:8080/superstart-gutenberg/"}}';

function wp(manifest = {}) {
	const p = project({ 'docker-compose.yml': 'services: {}', '.env': 'DEV_HOST=http://localhost\n' });
	return { ...p, manifest: { name: 'site', type: 'wordpress', root: p.root, ...manifest } };
}

test('proxyConf sends missing uploads to staging, keeps local files', () => {
	const conf = proxyConf('https://staging.example.nl/');
	assert.match(conf, /<Directory "\/var\/www\/html\/wp-content\/uploads">/);
	assert.match(conf, /RewriteCond %\{REQUEST_FILENAME\} !-f/);
	assert.match(conf, /RewriteRule \^\(\.\*\)\$ https:\/\/staging\.example\.nl\/wp-content\/uploads\/\$1 \[R=302,L\]/);
});

test('pagesResult takes the JSON line between PHP notices', () => {
	assert.deepEqual(pagesResult(`Deprecated: x\n${PAGES_JSON}\n`).blocks.rows, 7);
	assert.equal(pagesResult('Fatal error'), null);
});

test('post: makes both pages, reports them and adds their links to the summary', async () => {
	const p = wp();
	const sys = fakeSystem({ responses: [[/eval-file/, { stdout: `Notice\n${PAGES_JSON}\n` }]] });
	const ctx = { ...context(p.manifest, sys), cacheDir: path.join(p.root, '.cache') };
	await runSteps(ctx, ['post']);
	assert.ok(sys.calls.some((c) => /^docker compose cp .*\/php wordpress:\/tmp\/superstart-php$/.test(c)));
	assert.ok(sys.calls.includes([WP, ...wpArgv(['eval-file', '/tmp/superstart-php/pages.php', 'blocks', 'gutenberg'])].join(' ')));
	assert.deepEqual(ctx.reports, [['post', 'done', 'blocks overview: 3 layouts in 7 rows, 1 Gutenberg blocks, Gutenberg test page']]);
	assert.deepEqual(ctx.links, [['Blocks overview', 'http://localhost:8080/superstart-blokken/'], ['Gutenberg test page', 'http://localhost:8080/superstart-gutenberg/']]);
	p.cleanup();
});

test('post: content false in the manifest leaves a page out, both false runs no script', async () => {
	const p = wp({ content: { blocks_page: false, gutenberg_page: false } });
	const ctx = context(p.manifest);
	await runSteps(ctx, ['post']);
	assert.ok(!ctx.sys.calls.some((c) => c.includes('eval-file')));
	assert.deepEqual(ctx.reports, [['post', 'skipped', 'nothing configured']]);
	p.cleanup();
});

test('post: an empty overview says why', async () => {
	const p = wp({ content: { gutenberg_page: false } });
	const sys = fakeSystem({ responses: [[/eval-file/, { stdout: '{"blocks":{"id":5,"url":"u","rows":0,"layouts":0,"gutenberg":0,"acf":false}}' }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['post']);
	assert.match(ctx.reports[0][2], /blocks overview is empty: no ACF flexible content or theme blocks found \(ACF is not active\)/);
	p.cleanup();
});

test('post: a failing script stops with the command to retry', async () => {
	const p = wp();
	await assert.rejects(runSteps(context(p.manifest, fakeSystem({ responses: [[/eval-file/, { code: 255, stdout: 'Fatal' }]] })), ['post']), /Making the blocks overview failed/);
	p.cleanup();
});

test('post: installs the uploads proxy once and reloads Apache, leaves it when it is in place', async () => {
	const p = wp({ uploads: { proxy: 'https://staging.example.nl' }, content: { blocks_page: false, gutenberg_page: false } });
	const cache = path.join(p.root, '.cache');
	let ctx = { ...context(p.manifest), cacheDir: cache };
	await runSteps(ctx, ['post']);
	const local = path.join(cache, 'uploads-proxy', 'site.conf');
	assert.equal(readFileSync(local, 'utf8'), proxyConf('https://staging.example.nl'));
	assert.ok(ctx.sys.calls.includes(`docker compose cp ${local} wordpress:${PROXY_CONF}`));
	assert.ok(ctx.sys.calls.includes(`${WP} apache2ctl -k graceful`));
	assert.deepEqual(ctx.reports, [['post', 'done', 'uploads from https://staging.example.nl']]);

	const inPlace = fakeSystem({ responses: [[new RegExp(`cat ${PROXY_CONF}`), { stdout: proxyConf('https://staging.example.nl') }]] });
	ctx = { ...context(p.manifest, inPlace), cacheDir: cache };
	await runSteps(ctx, ['post']);
	assert.ok(!inPlace.calls.some((c) => c.includes('graceful')));
	p.cleanup();
});

test('post: skipped when WordPress is not installed', async () => {
	const p = wp();
	const ctx = context(p.manifest, fakeSystem({ responses: [[/core is-installed/, { code: 1 }]] }));
	await runSteps(ctx, ['post']);
	assert.deepEqual(ctx.reports, [['post', 'skipped', 'WordPress is not installed']]);
	p.cleanup();
});

test('post: Laravel links storage once', async () => {
	const p = project({ artisan: '', 'storage/app/public/.gitignore': '' });
	const manifest = { name: 'a', type: 'laravel', root: p.root };
	let ctx = context(manifest);
	await runSteps(ctx, ['post']);
	assert.ok(ctx.sys.calls.includes('php artisan storage:link'));
	const linked = project({ artisan: '', 'storage/app/public/.gitignore': '', 'public/storage/.keep': '' });
	ctx = context({ ...manifest, root: linked.root });
	await runSteps(ctx, ['post']);
	assert.deepEqual(ctx.reports, [['post', 'skipped', 'storage link and build in place']]);
	p.cleanup();
	linked.cleanup();
});

test('dependencies: builds a WordPress theme once when it has no style.css yet', async () => {
	const theme = 'wp-content/themes/mytheme';
	const files = { '.env': 'THEME_FOLDER_NAME=mytheme\n', [`${theme}/package.json`]: '{"scripts":{"build":"l4 build --prod"}}', [`${theme}/node_modules/.package-lock.json`]: '{}' };
	const p = project(files);
	const sys = fakeSystem();
	const run = sys.run.bind(sys);
	// The fake build leaves the style.css a real one would.
	sys.run = (argv, o) => {
		if (argv.join(' ') === 'npm run build') writeFileSync(path.join(o.cwd, 'style.css'), '');
		return run(argv, o);
	};
	let ctx = context({ name: 'site', type: 'wordpress', root: p.root }, sys);
	await runSteps(ctx, ['dependencies']);
	assert.ok(ctx.sys.calls.includes('npm run build'));
	assert.deepEqual(ctx.reports, [['dependencies', 'done', `theme build (${theme})`]]);
	p.cleanup();
	const built = project({ ...files, [`${theme}/style.css`]: '' });
	ctx = context({ name: 'site', type: 'wordpress', root: built.root });
	await runSteps(ctx, ['dependencies']);
	assert.ok(!ctx.sys.calls.includes('npm run build'));
	built.cleanup();
});

test('post: Laravel builds Vite once when there is no manifest', async () => {
	const p = project({ artisan: '', 'vite.config.js': '', 'package.json': '{"scripts":{"build":"vite build"}}' });
	let ctx = context({ name: 'a', type: 'laravel', root: p.root });
	await runSteps(ctx, ['post']);
	assert.ok(ctx.sys.calls.includes('npm run build'));
	assert.deepEqual(ctx.reports, [['post', 'done', 'vite build']]);
	p.cleanup();
});

test('dependencies: a failed theme build is not retried until the theme changes, or with fresh', async () => {
	const { utimesSync, existsSync } = await import('node:fs');
	const theme = 'wp-content/themes/mytheme';
	const p = project({ '.env': 'THEME_FOLDER_NAME=mytheme\n', [`${theme}/package.json`]: '{"scripts":{"build":"l4 build"}}', [`${theme}/node_modules/.package-lock.json`]: '{}', [`${theme}/src/style.scss`]: '' });
	const old = new Date('2020-01-01');
	utimesSync(path.join(p.root, theme, 'src/style.scss'), old, old);
	utimesSync(path.join(p.root, theme, 'package.json'), old, old);
	const manifest = { name: 'site', type: 'wordpress', root: p.root };
	const builds = (ctx) => ctx.sys.calls.filter((c) => c === 'npm run build').length;

	let ctx = context(manifest);
	await runSteps(ctx, ['dependencies']);
	assert.equal(builds(ctx), 1);
	assert.ok(existsSync(path.join(p.root, theme, 'node_modules/.superstart-build-failed')));

	ctx = context(manifest);
	await runSteps(ctx, ['dependencies']);
	assert.equal(builds(ctx), 0);
	assert.match(ctx.reports[0][2], /⚠ theme build failed before and the theme did not change since/);

	ctx = context(manifest, fakeSystem(), { fresh: true });
	await runSteps(ctx, ['dependencies']);
	assert.equal(builds(ctx), 1);

	writeFileSync(path.join(p.root, theme, 'src/style.scss'), 'changed');
	const future = new Date(Date.now() + 60000);
	utimesSync(path.join(p.root, theme, 'src/style.scss'), future, future);
	ctx = context(manifest);
	await runSteps(ctx, ['dependencies']);
	assert.equal(builds(ctx), 1);
	p.cleanup();
});

test('post: warns when WP_DEBUG puts notices on the page', async () => {
	const p = wp({ content: { blocks_page: false, gutenberg_page: false } });
	let ctx = context(p.manifest, fakeSystem({ responses: [[/WP_DEBUG_DISPLAY/, { stdout: 'Notice: x\non' }]] }));
	await runSteps(ctx, ['post']);
	assert.match(ctx.reports[0][2], /⚠ WP_DEBUG shows PHP notices on the page.*WP_DEBUG=0/);
	ctx = context(p.manifest, fakeSystem({ responses: [[/WP_DEBUG_DISPLAY/, { stdout: 'off' }]] }));
	await runSteps(ctx, ['post']);
	assert.deepEqual(ctx.reports, [['post', 'skipped', 'nothing configured']]);
	p.cleanup();
});
