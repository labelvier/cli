import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * What differs per stack. The steps in steps.js are generic and ask the runner for these.
 * Everything here is a default: the manifest only says where a project differs.
 *
 *   envTemplates  candidates for env.template, first existing one wins
 *   ports         .env keys holding host ports the project binds (checked by doctor)
 *   urlKey, httpPortKey  (optional) the URL in .env that follows the HTTP port when superstart moves it
 *   portDefaults  (optional) ports compose uses when the .env leaves the key out
 *   needsDocker   whether doctor requires a running Docker
 *   dbReady       command (argv) that exits 0 once the database accepts connections, or null
 *   start         default dev-server command
 *   packageDirs   (optional) extra npm package dirs, relative to the root, from the .env
 *   doctor(env, root, envFrom)  (optional) extra doctor problems, from the .env or template values
 *   generated     (optional) { KEY: () => value } filled in .env when the key is empty there
 *   themeBuild(env, root)  (optional) a dir to `npm run build` in once, or null
 *   composeEnv(env)  (optional) extra environment for docker compose up
 *   url(env)      the local URL to show in the summary
 */
export const RUNNERS = {
	wordpress: {
		envTemplates: ['.env.example', 'example.env'],
		ports: ['HTTP_PORT', 'DB_PORT', 'BROWSERSYNC_PORT'],
		// The URL key that carries HTTP_PORT, so a moved port moves the URL with it.
		urlKey: 'DEV_HOST',
		httpPortKey: 'HTTP_PORT',
		needsDocker: true,
		// Over TCP: on its first start the image runs a temporary server without networking, which
		// answers a socket ping while WordPress still cannot connect.
		dbReady: ['docker', 'compose', 'exec', '-T', 'db', 'sh', '-c', 'mariadb-admin ping -h 127.0.0.1 --protocol=tcp --silent 2>/dev/null || mysqladmin ping -h 127.0.0.1 --protocol=tcp --silent'],
		start: 'npm run dev',
		// The local admin password `superstart` installs WordPress with; only ever on this machine.
		generated: { SUPERSTART_ADMIN_PASSWORD: () => randomBytes(12).toString('base64url') },
		// The theme dir when it has a build script but no style.css yet, else null.
		themeBuild: (env, root) => {
			const dir = `wp-content/themes/${env.THEME_FOLDER_NAME || 'labelvier'}`;
			const pkg = path.join(root, dir, 'package.json');
			if (!existsSync(pkg) || existsSync(path.join(root, dir, 'style.css'))) return null;
			try {
				return JSON.parse(readFileSync(pkg, 'utf8')).scripts?.build ? dir : null;
			} catch {
				return null;
			}
		},
		packageDirs: (env) => [`wp-content/themes/${env.THEME_FOLDER_NAME || 'labelvier'}`],
		doctor: (env, root, envFrom) => {
			const theme = env.THEME_FOLDER_NAME;
			const themes = path.join(root, 'wp-content/themes');
			if (!theme || !existsSync(themes) || existsSync(path.join(themes, theme))) return [];
			const found = readdirSync(themes, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
			const where = envFrom === '.env' ? '.env' : `${envFrom} (fix it there, it is committed)`;
			return [`THEME_FOLDER_NAME=${theme} in ${where}, but wp-content/themes/${theme} does not exist. Themes here: ${found.join(', ') || 'none'}. Set THEME_FOLDER_NAME and DEV_THEME_PATH.`];
		},
		url: (env) => withPort(env.DEV_HOST || 'http://localhost', env.HTTP_PORT),
	},
	laravel: {
		envTemplates: ['.env.example'],
		ports: ['APP_PORT', 'FORWARD_DB_PORT', 'VITE_PORT'],
		// Sail's compose file falls back to these when the .env leaves the key out.
		portDefaults: { APP_PORT: '80', FORWARD_DB_PORT: '3306', VITE_PORT: '5173' },
		urlKey: 'APP_URL',
		httpPortKey: 'APP_PORT',
		needsDocker: true,
		dbReady: null,
		start: 'npm run dev',
		// What `php artisan key:generate` writes, without needing PHP before composer install ran.
		generated: { APP_KEY: () => `base64:${randomBytes(32).toString('base64')}` },
		// Laravel Sail builds its image with the host user and group; `sail up` sets these, plain compose does not.
		composeEnv: (env) => ({ WWWUSER: env.WWWUSER || String(process.getuid()), WWWGROUP: env.WWWGROUP || String(process.getgid()) }),
		url: (env) => env.APP_URL || 'http://localhost',
	},
	angular: {
		envTemplates: [],
		ports: [],
		needsDocker: false,
		dbReady: null,
		start: 'npm start',
		url: () => 'http://localhost:4200',
	},
};

function withPort(host, port) {
	if (!port || port === '80' || /:\d+$/.test(host)) return host;
	return `${host}:${port}`;
}

/** The env template of a project: the manifest's, else the first runner default that exists. */
export function envTemplate(manifest) {
	if (manifest.env?.template) return manifest.env.template;
	return RUNNERS[manifest.type].envTemplates.find((f) => existsSync(path.join(manifest.root, f))) ?? null;
}

export function composeFile(root) {
	return ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].find((f) => existsSync(path.join(root, f))) ?? null;
}
