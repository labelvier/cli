import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readEnvFile } from '../../lib/env.js';
import { RUNNERS, composeFile } from './runners.js';
import { StepError } from './errors.js';

/**
 * 5. Data: fill an empty local database from code, never from staging or live.
 * Runs only when the database is empty, or always with ctx.options.fresh (`superstart fresh` / `db`).
 * Returns { status, note } like every step; throws StepError.
 */
export async function data(ctx) {
	const { manifest } = ctx;
	if (manifest.data?.strategy === 'baseline') {
		throw new StepError('data.strategy baseline is not built yet. Use fixtures (or leave data out) for now.');
	}
	if (manifest.type === 'wordpress') return wordpress(ctx);
	if (manifest.type === 'laravel') return laravel(ctx);
	return { status: 'skipped', note: 'no database for this stack' };
}

async function waitFor(ctx, check, message) {
	const tries = ctx.dbTries ?? 60;
	for (let i = 0; ; i++) {
		if (check()) return;
		if (i >= tries) throw new StepError(message);
		await ctx.sys.sleep(1000);
	}
}

// --- WordPress: WP-CLI in the wordpress container -------------------------------------------

export const WP_SERVICE = 'wordpress';

/**
 * WP-CLI in the container with room to breathe: PHP's default 128M runs out on a site with many
 * plugins (WooCommerce, Gravity Forms, update checkers) during an install or a rewrite flush.
 * Avoid commands that start a second WP-CLI process (`rewrite structure`): that one gets PHP's
 * default limit again, whatever this process was given.
 */
export function wpArgv(args) {
	return ['sh', '-c', 'exec php -d memory_limit=1024M "$(command -v wp)" --allow-root "$@"', 'wp', ...args];
}
const FIXTURES_IN_CONTAINER = '/tmp/superstart-fixtures.yml';
const FIXTURES_PKG_IN_CONTAINER = '/tmp/superstart-fixtures-pkg';

/**
 * wp-cli-fixtures, built with Composer on this machine instead of `wp package install`: that needs
 * git or the GitHub API in the container, and pulls Symfony 8 (symfony/type-info), whose
 * psr/container 2 signatures crash against the psr/container 1 inside older wp-cli.phar files the
 * projects ship. The conflict keeps Symfony on a line that works with both. PHP 8.1 as platform so
 * the build runs on every container PHP we use.
 */
export const FIXTURES_COMPOSER = {
	require: { 'hellonico/wp-cli-fixtures': '^0.5' },
	conflict: { 'symfony/type-info': '*' },
	config: { platform: { php: '8.1.0' } },
};

export function cacheDir() {
	return process.env.SUPERSTART_CACHE_DIR || path.join(homedir(), '.cache', 'labelvier', 'superstart');
}

/** Build (once, or when the recipe changed) the fixtures package. Returns its vendor dir. */
function fixturesPackage(ctx) {
	const dir = path.join(ctx.cacheDir ?? cacheDir(), 'wp-cli-fixtures');
	const recipe = JSON.stringify(FIXTURES_COMPOSER, null, 2) + '\n';
	const file = path.join(dir, 'composer.json');
	const fresh = existsSync(path.join(dir, 'vendor', 'autoload.php')) && existsSync(file) && readFileSync(file, 'utf8') === recipe;
	if (!fresh) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, recipe);
		const argv = ['composer', 'update', '--no-dev', '--prefer-dist', '--no-interaction', '--no-progress'];
		if (ctx.sys.run(argv, { cwd: dir, inherit: true }).code !== 0) {
			throw new StepError(`Building wp-cli-fixtures with Composer failed in ${dir}, see the output above.`);
		}
	}
	return path.join(dir, 'vendor');
}
const PHP_DIR = fileURLToPath(new URL('../php', import.meta.url));
export const PHP_IN_CONTAINER = '/tmp/superstart-php';

/** docker compose cp into the wordpress service; a directory replaces what was there. */
export function copyIn(ctx, from, to, what) {
	const { sys, manifest } = ctx;
	sys.run(['docker', 'compose', 'exec', '-T', WP_SERVICE, 'rm', '-rf', to], { cwd: manifest.root });
	if (sys.run(['docker', 'compose', 'cp', from, `${WP_SERVICE}:${to}`], { cwd: manifest.root }).code !== 0) {
		throw new StepError(`Copying ${what} into the ${WP_SERVICE} container failed.`);
	}
}

/** The superstart PHP scripts (lib.php, content.php, pages.php) in the container. */
export function copyPhp(ctx) {
	copyIn(ctx, PHP_DIR, PHP_IN_CONTAINER, 'the superstart PHP scripts');
}

/** Faker (and wp-cli-fixtures) in the container; returns the --require flag that loads them. */
function fakerInContainer(ctx) {
	if (!ctx.fakerCopied) {
		copyIn(ctx, fixturesPackage(ctx), FIXTURES_PKG_IN_CONTAINER, 'wp-cli-fixtures');
		ctx.fakerCopied = true;
	}
	return `--require=${FIXTURES_PKG_IN_CONTAINER}/autoload.php`;
}

/** The JSON line a superstart PHP script prints, from output that may hold PHP notices around it. */
export function jsonLine(stdout) {
	const line = stdout.split('\n').reverse().find((l) => l.trim().startsWith('{'));
	try {
		return line ? JSON.parse(line) : null;
	} catch {
		return null;
	}
}

/** "6 post, 6 vacature, 8 terms, 3 pages, 2 menus" from content.php's result. */
export function contentNote(result) {
	const parts = Object.entries(result.posts ?? {}).map(([type, n]) => `${n} ${type}`);
	if (result.terms) parts.push(`${result.terms} terms`);
	if (result.pages) parts.push(`${result.pages} pages`);
	if (result.menus) parts.push(`${result.menus} menus`);
	if (result.acf) parts.push(`${result.acf} ACF fields`);
	return parts.length ? `generated ${parts.join(', ')}${result.faker ? '' : ' (without Faker)'}` : 'nothing to generate (all post types have content)';
}

// Foreign key checks off: plugin tables that point at each other (Pronamic) refuse to go one by one.
const DROP_TABLES = 'global $wpdb; $wpdb->query("SET FOREIGN_KEY_CHECKS=0"); foreach ($wpdb->get_col("SHOW TABLES") as $t) { $wpdb->query("DROP TABLE `$t`"); } $wpdb->query("SET FOREIGN_KEY_CHECKS=1");';

async function wordpress(ctx) {
	const { manifest, sys, options } = ctx;
	const root = manifest.root;
	if (!composeFile(root)) return { status: 'skipped', note: 'no docker compose file' };

	const exec = (argv, opts = {}) => sys.run(['docker', 'compose', 'exec', '-T', WP_SERVICE, ...argv], { cwd: root, ...opts });
	const wp = (args, opts) => exec(wpArgv(args), opts);
	const must = (args, what) => {
		if (wp(args, { inherit: true }).code !== 0) throw new StepError(`${what} failed: wp ${args.join(' ')}. See the output above.`);
	};

	// The image writes wp-config.php when the container starts; WP-CLI needs it.
	await waitFor(ctx, () => exec(['test', '-f', '/var/www/html/wp-config.php']).code === 0,
		`wp-config.php did not appear in the ${WP_SERVICE} container. Check: docker compose logs ${WP_SERVICE}`);

	const installed = wp(['core', 'is-installed']).code === 0;
	if (installed && !options.fresh) return { status: 'skipped', note: 'site is installed (fill it again: labelvier superstart fresh)' };
	// `wp db reset` needs a mysql client, which the wordpress image does not have: drop through $wpdb.
	if (installed) must(['eval', '--skip-plugins', '--skip-themes', DROP_TABLES], 'Emptying the database');

	const env = readEnvFile(path.join(root, '.env'));
	const admin = adminOf(manifest, env);
	const config = exec(['printenv', 'WORDPRESS_CONFIG_EXTRA']).stdout;
	const multisite = /define\(\s*['"]MULTISITE['"]\s*,\s*true\s*\)/i.test(config);
	const install = [
		multisite ? 'multisite-install' : 'install',
		`--url=${RUNNERS.wordpress.url(env)}`,
		`--title=${manifest.name}`,
		`--admin_user=${admin.user}`,
		`--admin_password=${admin.password}`,
		`--admin_email=${admin.email}`,
		'--skip-email',
	];
	if (multisite && /define\(\s*['"]SUBDOMAIN_INSTALL['"]\s*,\s*true\s*\)/i.test(config)) install.push('--subdomains');
	must(['core', ...install], 'Installing WordPress');
	const notes = [multisite ? 'WordPress multisite installed' : 'WordPress installed'];
	try {
		afterInstall({ ctx, root, env, wp, must, notes });
	} catch (err) {
		// The site is installed now, so a plain rerun would skip the data step: say how to retry.
		err.message += '\nWordPress itself is installed. After fixing this, fill it again with: labelvier superstart db';
		throw err;
	}
	return { status: 'done', note: notes.join(', ') };
}

function afterInstall({ ctx, root, env, wp, must, notes }) {
	const { manifest, sys } = ctx;

	// A starter kit theme gets its style.css from the first build, so a fresh clone cannot activate it yet.
	const theme = env.THEME_FOLDER_NAME;
	if (theme) {
		if (!existsSync(path.join(root, 'wp-content/themes', theme, 'style.css'))) {
			notes.push(`theme ${theme} not active yet: it has no style.css before the first build (npm run dev), then run labelvier superstart fresh or npm run wp -- theme activate ${theme}`);
		} else {
			must(['theme', 'activate', theme], 'Activating the theme');
			notes.push(`theme ${theme}`);
		}
	}
	// A plugin that needs a licence or a missing secret may refuse; that should not stop the site.
	// Two rounds: activate --all goes alphabetically, so an add-on that needs WooCommerce comes before
	// WooCommerce itself and refuses. The second round picks those up; its output is the one shown.
	wp(['plugin', 'activate', '--all']);
	notes.push(wp(['plugin', 'activate', '--all'], { inherit: true }).code === 0 ? 'plugins active' : 'some plugins did not activate (see above)');
	// Not `rewrite structure`: it flushes in a second process without our memory limit.
	must(['option', 'update', 'permalink_structure', '/%postname%/'], 'Setting permalinks');
	must(['rewrite', 'flush'], 'Flushing the permalinks');

	if (manifest.data?.fixtures) {
		const require = fakerInContainer(ctx);
		copyIn(ctx, path.join(root, manifest.data.fixtures), FIXTURES_IN_CONTAINER, manifest.data.fixtures);
		must([require, 'fixtures', 'load', `--file=${FIXTURES_IN_CONTAINER}`], 'Loading the fixtures');
		notes.push(`fixtures from ${manifest.data.fixtures}`);
	}

	// Test content from what the project registers (post types, taxonomies, ACF, menus). After the
	// fixtures: a post type they already filled is left alone.
	if (manifest.data?.generate !== false) {
		const require = fakerInContainer(ctx);
		copyPhp(ctx);
		const { code, stdout } = wp([require, 'eval-file', `${PHP_IN_CONTAINER}/content.php`]);
		const result = jsonLine(stdout);
		if (code !== 0 || !result) {
			throw new StepError(`Generating test content failed. Try: npm run wp -- ${require} eval-file ${PHP_IN_CONTAINER}/content.php`);
		}
		notes.push(contentNote(result));
	}
}

/** The admin login a WordPress install gets: manifest values, password from the .env. */
export function adminOf(manifest, env) {
	return {
		user: manifest.admin?.user ?? 'admin',
		email: manifest.admin?.email ?? 'admin@example.com',
		password: env.SUPERSTART_ADMIN_PASSWORD,
	};
}

// --- Laravel: artisan in the Sail container, or on this machine -----------------------------

export function artisan(ctx) {
	const root = ctx.manifest.root;
	if (composeFile(root)) {
		const services = ctx.sys.run(['docker', 'compose', 'config', '--services'], { cwd: root }).stdout.split('\n').map((s) => s.trim());
		// Sail runs artisan as its own user, so files it writes (logs, cache) stay yours.
		if (services.includes('laravel.test')) return ['docker', 'compose', 'exec', '-T', '-u', 'sail', 'laravel.test', 'php', 'artisan'];
	}
	return ['php', 'artisan'];
}

/** Table count from `artisan db:show --json`, or null when the output is not that. */
export function tableCount(stdout) {
	const start = stdout.indexOf('{');
	if (start === -1) return null;
	try {
		const tables = JSON.parse(stdout.slice(start)).tables;
		return Array.isArray(tables) ? tables.length : null;
	} catch {
		return null;
	}
}

async function laravel(ctx) {
	const { manifest, sys, options } = ctx;
	const root = manifest.root;
	if (!existsSync(path.join(root, 'artisan'))) return { status: 'skipped', note: 'no artisan in this project' };
	const cmd = artisan(ctx);

	let shown = { code: 1, stdout: '' };
	await waitFor(ctx, () => (shown = sys.run([...cmd, 'db:show', '--json'], { cwd: root })).code === 0,
		`The database is not reachable within a minute. Check: ${cmd.join(' ')} db:show`);

	const tables = tableCount(shown.stdout);
	if (!options.fresh && tables !== 0) {
		return { status: 'skipped', note: tables === null ? 'database state unknown, left alone (fill it again: labelvier superstart fresh)' : `database has ${tables} tables (fill it again: labelvier superstart fresh)` };
	}
	if (sys.run([...cmd, 'migrate:fresh', '--seed', '--force'], { cwd: root, inherit: true }).code !== 0) {
		throw new StepError('migrate:fresh --seed failed, see the output above. Do the seeders run on an empty database?');
	}
	return { status: 'done', note: 'migrate:fresh --seed' };
}
