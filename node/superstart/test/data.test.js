import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runSteps } from '../src/steps.js';
import { tableCount, artisan, FIXTURES_COMPOSER, contentNote, wpArgv } from '../src/data.js';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { project, fakeSystem, context } from './helpers.js';

const WP_ENV = 'DEV_HOST=http://localhost\nHTTP_PORT=8080\nTHEME_FOLDER_NAME=mytheme\nSUPERSTART_ADMIN_PASSWORD=secret123\n';
const WP = ['docker', 'compose', 'exec', '-T', 'wordpress', ...wpArgv([])].join(' ');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Content generation is tested on its own below; the install tests leave it out.
function wp(manifest = {}, files = {}) {
	const p = project({ 'docker-compose.yml': 'services: {}', '.env': WP_ENV, 'wp-content/themes/mytheme/style.css': '', ...files });
	return { ...p, manifest: { name: 'site', type: 'wordpress', root: p.root, ...manifest, data: { generate: false, ...manifest.data } } };
}

const notInstalled = [new RegExp(`^${escape(WP)} core is-installed`), { code: 1 }];
const wpCalls = (sys) => sys.calls.filter((c) => c.startsWith(WP)).map((c) => c.slice(WP.length + 1));

test('WordPress: an empty database gets an install with admin, theme, plugins and permalinks', async () => {
	const p = wp({ admin: { user: 'beheer', email: 'dev@example.com' } });
	const sys = fakeSystem({ responses: [notInstalled] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['data']);
	assert.deepEqual(wpCalls(sys), [
		'core is-installed',
		'core install --url=http://localhost:8080 --title=site --admin_user=beheer --admin_password=secret123 --admin_email=dev@example.com --skip-email',
		'theme activate mytheme',
		'plugin activate --all',
		'plugin activate --all',
		'option update permalink_structure /%postname%/',
		'rewrite flush',
	]);
	assert.deepEqual(ctx.reports, [['data', 'done', 'WordPress installed, theme mytheme, plugins active']]);
	p.cleanup();
});

test('WordPress: an installed site is left alone, fresh empties it first', async () => {
	const p = wp();
	let ctx = context(p.manifest);
	await runSteps(ctx, ['data']);
	assert.equal(ctx.reports[0][1], 'skipped');
	assert.deepEqual(wpCalls(ctx.sys), ['core is-installed']);

	ctx = context(p.manifest, fakeSystem(), { fresh: true });
	await runSteps(ctx, ['data']);
	assert.match(wpCalls(ctx.sys)[1], /^eval --skip-plugins --skip-themes global \$wpdb; .*FOREIGN_KEY_CHECKS=0.*DROP TABLE/);
	assert.deepEqual([wpCalls(ctx.sys)[0], wpCalls(ctx.sys)[2]], ['core is-installed', 'core install --url=http://localhost:8080 --title=site --admin_user=admin --admin_password=secret123 --admin_email=admin@example.com --skip-email']);
	p.cleanup();
});

test('WordPress: waits for wp-config.php before using WP-CLI', async () => {
	const p = wp();
	let tries = 0;
	const sys = fakeSystem({ responses: [notInstalled] });
	const run = sys.run.bind(sys);
	sys.run = (argv, o) => (argv.includes('test') ? (run(argv, o), { code: tries++ < 2 ? 1 : 0, stdout: '' }) : run(argv, o));
	await runSteps(context(p.manifest, sys), ['data']);
	assert.equal(sys.calls.filter((c) => c.includes('test -f /var/www/html/wp-config.php')).length, 3);
	p.cleanup();
});

test('WordPress: multisite config gets multisite-install, subdomains when set', async () => {
	const p = wp();
	const config = "define( 'MULTISITE', true );\ndefine( 'SUBDOMAIN_INSTALL', true );";
	const sys = fakeSystem({ responses: [notInstalled, [/printenv WORDPRESS_CONFIG_EXTRA/, { stdout: config }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['data']);
	assert.match(wpCalls(sys)[1], /^core multisite-install .* --subdomains$/);
	assert.match(ctx.reports[0][2], /^WordPress multisite installed/);
	p.cleanup();
});

test('WordPress: a plugin that will not activate does not stop the run, a failing install does', async () => {
	const p = wp();
	let ctx = context(p.manifest, fakeSystem({ responses: [notInstalled, [/plugin activate/, { code: 1 }]] }));
	await runSteps(ctx, ['data']);
	assert.match(ctx.reports[0][2], /some plugins did not activate/);

	ctx = context(p.manifest, fakeSystem({ responses: [notInstalled, [/core install/, { code: 1 }]] }));
	await assert.rejects(runSteps(ctx, ['data']), /Installing WordPress failed/);
	p.cleanup();
});

test('WordPress: fixtures build wp-cli-fixtures once with Composer, copy it in and load with --require', async () => {
	const p = wp({ data: { strategy: 'fixtures', fixtures: 'dev/fixtures.yml' } }, { 'dev/fixtures.yml': 'x: 1' });
	const cache = path.join(p.root, '.cache');
	const sys = fakeSystem({ responses: [notInstalled] });
	const run = sys.run.bind(sys);
	// The fake composer leaves the autoload.php a real one would.
	sys.run = (argv, o) => {
		if (argv[0] === 'composer') { mkdirSync(path.join(o.cwd, 'vendor'), { recursive: true }); writeFileSync(path.join(o.cwd, 'vendor/autoload.php'), ''); }
		return run(argv, o);
	};
	let ctx = { ...context(p.manifest, sys), cacheDir: cache };
	await runSteps(ctx, ['data']);
	const dir = path.join(cache, 'wp-cli-fixtures');
	assert.ok(sys.calls.includes(`docker compose exec -T wordpress rm -rf /tmp/superstart-fixtures-pkg`));
	assert.ok(sys.calls.includes('composer update --no-dev --prefer-dist --no-interaction --no-progress'));
	assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'composer.json'), 'utf8')), FIXTURES_COMPOSER);
	assert.ok(sys.calls.includes(`docker compose cp ${path.join(dir, 'vendor')} wordpress:/tmp/superstart-fixtures-pkg`));
	assert.ok(sys.calls.includes(`docker compose cp ${path.join(p.root, 'dev/fixtures.yml')} wordpress:/tmp/superstart-fixtures.yml`));
	assert.ok(wpCalls(sys).includes('--require=/tmp/superstart-fixtures-pkg/autoload.php fixtures load --file=/tmp/superstart-fixtures.yml'));
	assert.match(ctx.reports[0][2], /fixtures from dev\/fixtures\.yml$/);

	const again = fakeSystem({ responses: [notInstalled] });
	ctx = { ...context(p.manifest, again), cacheDir: cache };
	await runSteps(ctx, ['data']);
	assert.ok(!again.calls.some((c) => c.startsWith('composer')));
	p.cleanup();
});

test('baseline is refused with a clear message until it is built', async () => {
	const p = wp({ data: { strategy: 'baseline', baseline: 'x' } });
	await assert.rejects(runSteps(context(p.manifest), ['data']), /baseline is not built yet/);
	p.cleanup();
});

test('tableCount reads db:show --json, also with noise before it', () => {
	assert.equal(tableCount('{"platform":{},"tables":[]}'), 0);
	assert.equal(tableCount('Warning: x\n{"tables":[{"table":"users"},{"table":"jobs"}]}'), 2);
	assert.equal(tableCount('not json'), null);
	assert.equal(tableCount('{"tables":"x"}'), null);
});

test('artisan runs in the Sail container as sail, otherwise on this machine', () => {
	const sail = project({ 'compose.yaml': '', artisan: '' });
	let ctx = context({ name: 'a', type: 'laravel', root: sail.root }, fakeSystem({ responses: [[/config --services/, { stdout: 'laravel.test\nmysql\n' }]] }));
	assert.deepEqual(artisan(ctx), ['docker', 'compose', 'exec', '-T', '-u', 'sail', 'laravel.test', 'php', 'artisan']);
	sail.cleanup();
	const plain = project({ artisan: '' });
	ctx = context({ name: 'a', type: 'laravel', root: plain.root });
	assert.deepEqual(artisan(ctx), ['php', 'artisan']);
	plain.cleanup();
});

test('Laravel: waits for the database, migrates and seeds an empty one, leaves a filled one alone', async () => {
	const p = project({ artisan: '' });
	const manifest = { name: 'a', type: 'laravel', root: p.root };
	let shows = 0;
	const sys = fakeSystem();
	const run = sys.run.bind(sys);
	sys.run = (argv, o) => {
		const r = run(argv, o);
		if (argv.includes('db:show')) return shows++ < 1 ? { code: 1, stdout: '' } : { code: 0, stdout: '{"tables":[]}' };
		return r;
	};
	let ctx = context(manifest, sys);
	await runSteps(ctx, ['data']);
	assert.ok(sys.calls.includes('php artisan migrate:fresh --seed --force'));
	assert.deepEqual(ctx.reports, [['data', 'done', 'migrate:fresh --seed']]);

	ctx = context(manifest, fakeSystem({ responses: [[/db:show/, { stdout: '{"tables":[{"table":"users"}]}' }]] }));
	await runSteps(ctx, ['data']);
	assert.ok(!ctx.sys.calls.some((c) => c.includes('migrate')));
	assert.match(ctx.reports[0][2], /database has 1 tables/);

	ctx = context(manifest, fakeSystem({ responses: [[/db:show/, { stdout: '{"tables":[{"table":"users"}]}' }]] }), { fresh: true });
	await runSteps(ctx, ['data']);
	assert.ok(ctx.sys.calls.includes('php artisan migrate:fresh --seed --force'));
	p.cleanup();
});

test('Laravel: an unreachable database and failing seeders stop the run', async () => {
	const p = project({ artisan: '' });
	const manifest = { name: 'a', type: 'laravel', root: p.root };
	await assert.rejects(runSteps(context(manifest, fakeSystem({ responses: [[/db:show/, { code: 1 }]] })), ['data']), /not reachable within a minute/);
	const failing = fakeSystem({ responses: [[/db:show/, { stdout: '{"tables":[]}' }], [/migrate:fresh/, { code: 1 }]] });
	await assert.rejects(runSteps(context(manifest, failing), ['data']), /migrate:fresh --seed failed/);
	p.cleanup();
});

test('Angular has no data step', async () => {
	const p = project();
	const ctx = context({ name: 'a', type: 'angular', root: p.root });
	await runSteps(ctx, ['data']);
	assert.deepEqual(ctx.reports, [['data', 'skipped', 'no database for this stack']]);
	p.cleanup();
});

test('doctor: refuses when the Docker project name belongs to another folder', async () => {
	const p = wp();
	const sys = fakeSystem({
		responses: [
			[/compose config --format json/, { stdout: '{"name":"site"}' }],
			[/docker ps -a --filter label=com.docker.compose.project=site/, { stdout: '/Users/someone/projects/site\n' }],
		],
	});
	await assert.rejects(runSteps(context(p.manifest, sys), ['doctor']), /Docker project "site" already belongs to \/Users\/someone\/projects\/site.*COMPOSE_PROJECT_NAME/s);

	const own = fakeSystem({ responses: [[/compose config --format json/, { stdout: '{"name":"site"}' }], [/docker ps -a/, { stdout: `${p.root}\n` }]] });
	await runSteps(context(p.manifest, own), ['doctor']);
	p.cleanup();
});

test('run shows the WordPress login with the generated password', async () => {
	const p = wp();
	const ctx = context(p.manifest, fakeSystem(), { noRun: true });
	await runSteps(ctx, ['run']);
	assert.ok(ctx.lines.some((l) => l.includes('http://localhost:8080/wp-admin  admin / secret123')));
	p.cleanup();
});

test('WordPress: a theme without style.css (not built yet) is skipped with a hint, not an error', async () => {
	const p = project({ 'docker-compose.yml': 'services: {}', '.env': WP_ENV, 'wp-content/themes/mytheme/functions.php': '' });
	const ctx = context({ name: 'site', type: 'wordpress', root: p.root, data: { generate: false } }, fakeSystem({ responses: [notInstalled] }));
	await runSteps(ctx, ['data']);
	assert.ok(!wpCalls(ctx.sys).includes('theme activate mytheme'));
	assert.match(ctx.reports[0][2], /theme mytheme not active yet: it has no style\.css/);
	p.cleanup();
});

test('WordPress: a failure after the install says how to retry', async () => {
	const p = wp({ data: { strategy: 'fixtures', fixtures: 'dev/fixtures.yml' } }, { 'dev/fixtures.yml': 'x: 1', '.cache/wp-cli-fixtures/vendor/autoload.php': '', '.cache/wp-cli-fixtures/composer.json': JSON.stringify(FIXTURES_COMPOSER, null, 2) + '\n' });
	const ctx = { ...context(p.manifest, fakeSystem({ responses: [notInstalled, [/fixtures load/, { code: 255 }]] })), cacheDir: path.join(p.root, '.cache') };
	await assert.rejects(runSteps(ctx, ['data']), /Loading the fixtures failed.*labelvier superstart db/s);
	p.cleanup();
});

test('WordPress: generates content from what the project registers, with Faker loaded', async () => {
	const p = wp({ data: { generate: true } });
	const result = '{"posts":{"post":6,"vacature":6},"terms":8,"pages":3,"menus":2,"acf":40,"faker":true}';
	const sys = fakeSystem({ responses: [notInstalled, [/eval-file \/tmp\/superstart-php\/content\.php/, { stdout: `Deprecated: x\n${result}\n` }]] });
	const ctx = context(p.manifest, sys);
	await runSteps(ctx, ['data']);
	assert.ok(sys.calls.some((c) => /^docker compose cp .*\/php wordpress:\/tmp\/superstart-php$/.test(c)));
	assert.ok(wpCalls(sys).includes('--require=/tmp/superstart-fixtures-pkg/autoload.php eval-file /tmp/superstart-php/content.php'));
	assert.match(ctx.reports[0][2], /generated 6 post, 6 vacature, 8 terms, 3 pages, 2 menus, 40 ACF fields$/);
	p.cleanup();
});

test('WordPress: generation runs by default and a failure says how to retry', async () => {
	const p = project({ 'docker-compose.yml': 'services: {}', '.env': WP_ENV });
	const ctx = context({ name: 'site', type: 'wordpress', root: p.root }, fakeSystem({ responses: [notInstalled, [/content\.php/, { code: 255, stdout: 'Fatal' }]] }));
	await assert.rejects(runSteps(ctx, ['data']), /Generating test content failed.*labelvier superstart db/s);
	p.cleanup();
});

test('contentNote', () => {
	assert.equal(contentNote({ posts: {}, faker: true }), 'nothing to generate (all post types have content)');
	assert.equal(contentNote({ posts: { post: 6 }, terms: 4, faker: false }), 'generated 6 post, 4 terms (without Faker)');
});
