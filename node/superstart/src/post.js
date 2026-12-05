import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { composeFile } from './runners.js';
import { StepError } from './errors.js';
import { WP_SERVICE, wpArgv, artisan, cacheDir, copyPhp, jsonLine, PHP_IN_CONTAINER } from './data.js';

export const PROXY_CONF = '/etc/apache2/conf-enabled/superstart-uploads-proxy.conf';

/**
 * 6. Post: what makes a filled site pleasant to work on. Runs on every superstart, and every part
 * checks itself, so it is cheap to repeat.
 *   WordPress: uploads proxy to staging, blocks overview page, Gutenberg test page.
 *   Laravel: storage:link.
 */
export async function post(ctx) {
	if (ctx.manifest.type === 'wordpress') return wordpress(ctx);
	if (ctx.manifest.type === 'laravel') return laravel(ctx);
	return { status: 'skipped', note: 'nothing to do for this stack' };
}

/**
 * Apache rules that send a request for a missing file under wp-content/uploads to staging, so
 * images work without copying gigabytes. Files that do exist locally are served as usual.
 */
export function proxyConf(target) {
	const base = target.replace(/\/+$/, '');
	return [
		'# Written by labelvier superstart: missing uploads come from staging.',
		'<Directory "/var/www/html/wp-content/uploads">',
		'\tRewriteEngine On',
		'\tRewriteCond %{REQUEST_FILENAME} !-f',
		`\tRewriteRule ^(.*)$ ${base}/wp-content/uploads/$1 [R=302,L]`,
		'</Directory>',
		'',
	].join('\n');
}

export const pagesResult = jsonLine;

async function wordpress(ctx) {
	const { manifest, sys } = ctx;
	const root = manifest.root;
	if (!composeFile(root)) return { status: 'skipped', note: 'no docker compose file' };

	const exec = (argv, opts = {}) => sys.run(['docker', 'compose', 'exec', '-T', WP_SERVICE, ...argv], { cwd: root, ...opts });
	const wp = (args, opts) => exec(wpArgv(args), opts);
	const copy = (from, to, what) => {
		if (sys.run(['docker', 'compose', 'cp', from, `${WP_SERVICE}:${to}`], { cwd: root }).code !== 0) {
			throw new StepError(`Copying ${what} into the ${WP_SERVICE} container failed.`);
		}
	};
	if (wp(['core', 'is-installed']).code !== 0) return { status: 'skipped', note: 'WordPress is not installed' };
	const notes = [];

	// WP_DEBUG with display on puts every plugin notice on the page, before the headers: redirects
	// (the login) then break with "headers already sent". Say so; the setting is the project's.
	const display = wp(['eval', 'echo (defined("WP_DEBUG") && WP_DEBUG && (!defined("WP_DEBUG_DISPLAY") || WP_DEBUG_DISPLAY)) ? "on" : "off";']).stdout;
	if (/\bon\s*$/.test(display)) {
		notes.push('⚠ WP_DEBUG shows PHP notices on the page, which can break the login ("headers already sent"): set WP_DEBUG=0 in .env and run docker compose up -d, or define WP_DEBUG_DISPLAY false in the project');
	}

	// Uploads proxy. The container loses it when it is recreated; the next superstart puts it back.
	if (manifest.uploads?.proxy) {
		const conf = proxyConf(manifest.uploads.proxy);
		if (exec(['cat', PROXY_CONF]).stdout !== conf) {
			const local = path.join(ctx.cacheDir ?? cacheDir(), 'uploads-proxy', `${manifest.name}.conf`);
			mkdirSync(path.dirname(local), { recursive: true });
			writeFileSync(local, conf);
			copy(local, PROXY_CONF, 'the uploads proxy rules');
			if (exec(['apache2ctl', '-k', 'graceful']).code !== 0) throw new StepError('Reloading Apache for the uploads proxy failed.');
		}
		notes.push(`uploads from ${manifest.uploads.proxy}`);
	}

	const wanted = [];
	if (manifest.content?.blocks_page !== false) wanted.push('blocks');
	if (manifest.content?.gutenberg_page !== false) wanted.push('gutenberg');
	if (wanted.length) {
		copyPhp(ctx);
		const pages = `${PHP_IN_CONTAINER}/pages.php`;
		const { code, stdout } = wp(['eval-file', pages, ...wanted]);
		const result = pagesResult(stdout);
		if (code !== 0 || !result) throw new StepError(`Making the blocks overview failed. Try: npm run wp -- eval-file ${pages} ${wanted.join(' ')}`);
		ctx.links ??= [];
		if (result.blocks) {
			const { rows, layouts, gutenberg, url } = result.blocks;
			if (!rows && !gutenberg) {
				notes.push(`blocks overview is empty: no ACF flexible content or theme blocks found${result.blocks.acf ? '' : ' (ACF is not active)'}`);
			} else {
				notes.push(`blocks overview: ${layouts} layouts in ${rows} rows${gutenberg ? `, ${gutenberg} Gutenberg blocks` : ''}`);
			}
			ctx.links.push(['Blocks overview', url]);
		}
		if (result.gutenberg) {
			notes.push('Gutenberg test page');
			ctx.links.push(['Gutenberg test page', result.gutenberg.url]);
		}
	}
	return notes.length ? { status: 'done', note: notes.join(', ') } : { status: 'skipped', note: 'nothing configured' };
}

async function laravel(ctx) {
	const { manifest, sys } = ctx;
	const root = manifest.root;
	if (!existsSync(path.join(root, 'artisan'))) return { status: 'skipped', note: 'no artisan in this project' };
	const notes = [];
	if (!existsSync(path.join(root, 'public', 'storage')) && existsSync(path.join(root, 'storage', 'app', 'public'))) {
		if (sys.run([...artisan(ctx), 'storage:link'], { cwd: root, inherit: true }).code !== 0) {
			throw new StepError('php artisan storage:link failed, see the output above.');
		}
		notes.push('storage:link');
	}
	// Without a Vite build (or a running dev server) every page is a 500: build once.
	if (!existsSync(path.join(root, 'public', 'build', 'manifest.json')) && hasScript(root, 'build') && existsSync(path.join(root, 'vite.config.js'))) {
		if (sys.run(['npm', 'run', 'build'], { cwd: root, inherit: true }).code !== 0) {
			throw new StepError('npm run build failed, see the output above.');
		}
		notes.push('vite build');
	}
	return notes.length ? { status: 'done', note: notes.join(', ') } : { status: 'skipped', note: 'storage link and build in place' };
}

function hasScript(root, name) {
	try {
		return Boolean(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts?.[name]);
	} catch {
		return false;
	}
}
