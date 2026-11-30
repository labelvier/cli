import { existsSync, readFileSync, statSync, copyFileSync, realpathSync, readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readEnvFile } from '../../lib/env.js';
import { RUNNERS, envTemplate, composeFile } from './runners.js';
import { missingSecrets, fillEmpty, setValues, missingNpmTokens, emptyKeys } from './env.js';
import { homedir } from 'node:os';

import { StepError, EXIT } from './errors.js';
import { data as fillData, adminOf } from './data.js';
import { post as postStep } from './post.js';

export { StepError, EXIT };

const done = (note) => ({ status: 'done', note });
const skipped = (note) => ({ status: 'skipped', note });

function file(ctx, name) {
	return path.join(ctx.manifest.root, name);
}

const FAILED_BUILD = '.superstart-build-failed';

/** Latest change time of the files in a theme, without its dependencies and build output. */
function newestChange(dir) {
	let newest = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (['node_modules', 'dist', 'build', '.git'].includes(entry.name)) continue;
		const full = path.join(dir, entry.name);
		newest = Math.max(newest, entry.isDirectory() ? newestChange(full) : statSync(full).mtimeMs);
	}
	return newest;
}

/** Newer-than check for "is this install still up to date". */
function newer(a, b) {
	return statSync(a).mtimeMs > statSync(b).mtimeMs;
}

function nodeMajorWanted(ctx) {
	const source = ctx.manifest.node ?? (existsSync(file(ctx, '.nvmrc')) ? '.nvmrc' : null);
	if (!source) return null;
	const match = readFileSync(file(ctx, source), 'utf8').trim().match(/^v?(\d+)/);
	return match ? { major: Number(match[1]), source } : null;
}

function composeRunning(ctx) {
	const { code, stdout } = ctx.sys.run(['docker', 'compose', 'ps', '--status', 'running', '-q'], { cwd: ctx.manifest.root });
	return code === 0 && stdout.trim() !== '';
}

function realpath(dir) {
	try {
		return realpathSync(dir);
	} catch {
		return dir;
	}
}

/**
 * Docker Compose names a project after its folder (or COMPOSE_PROJECT_NAME). Two folders with the
 * same name share containers and volumes: starting or emptying one hits the other's database.
 * Returns the other folder that owns this project name, or null.
 */
export function composeOwner(ctx) {
	const { sys, manifest } = ctx;
	const config = sys.run(['docker', 'compose', 'config', '--format', 'json'], { cwd: manifest.root });
	let name;
	try {
		name = JSON.parse(config.stdout).name;
	} catch {
		return null;
	}
	if (!name) return null;
	const { stdout } = sys.run(['docker', 'ps', '-a', '--filter', `label=com.docker.compose.project=${name}`, '--format', '{{.Label "com.docker.compose.project.working_dir"}}']);
	const here = realpath(manifest.root);
	const other = stdout.split('\n').map((l) => l.trim()).find((dir) => dir && dir !== manifest.root && realpath(dir) !== here);
	return other ? { name, dir: other } : null;
}

// 1. Doctor: everything that would otherwise break halfway, checked up front.
async function doctor(ctx) {
	const { manifest, sys } = ctx;
	const runner = RUNNERS[manifest.type];
	const problems = [];

	const wanted = nodeMajorWanted(ctx);
	if (wanted) {
		const { code, stdout } = sys.run(['node', '--version']);
		const have = Number((stdout.match(/^v(\d+)/) || [])[1]);
		if (code !== 0) problems.push('node is not installed. Run: nvm install');
		else if (have !== wanted.major) problems.push(`node ${wanted.major} is needed (from ${wanted.source}), found ${stdout.trim()}. Run: nvm install && nvm use`);
	}

	const compose = composeFile(manifest.root);
	if (runner.needsDocker || compose) {
		if (sys.run(['docker', 'info']).code !== 0) problems.push('Docker is not running. Start Docker Desktop and try again.');
		else if (compose) {
			const owner = composeOwner(ctx);
			if (owner) {
				problems.push(`Docker project "${owner.name}" already belongs to ${owner.dir}. Starting here would take over its containers and its database. Set another COMPOSE_PROJECT_NAME in .env (e.g. ${owner.name}-2), or rename this folder.`);
			}
		}
	}

	const needsComposer = existsSync(file(ctx, 'composer.json')) || (manifest.type === 'wordpress' && manifest.data?.fixtures);
	if (needsComposer && !existsSync(file(ctx, 'composer.json'))) {
		if (sys.run(['composer', '--version']).code !== 0) problems.push('composer is not installed (data.fixtures needs it to build wp-cli-fixtures). Run: brew install composer');
	}
	if (existsSync(file(ctx, 'composer.json'))) {
		if (sys.run(['composer', '--version']).code !== 0) {
			problems.push('composer is not installed. Run: brew install composer');
		} else if (existsSync(file(ctx, 'composer.lock'))) {
			// The PHP on this machine must fit the locked packages, or composer install fails halfway.
			const { code, stdout } = sys.run(['composer', 'check-platform-reqs', '--lock', '--no-interaction'], { cwd: manifest.root });
			if (code !== 0) {
				const failed = stdout.split('\n').filter((l) => /failed|missing/.test(l)).map((l) => l.replace(/\s+/g, ' ').trim());
				problems.push(`the PHP on this machine does not fit composer.lock (install the PHP version the project uses, e.g. brew install php@8.3, and put it first on PATH):\n${failed.map((l) => `      ${l}`).join('\n')}`);
			}
		}
	}

	// On a first run there is no .env yet: the template holds the values it will get.
	const template = envTemplate(manifest);
	const envFrom = existsSync(file(ctx, '.env')) ? '.env' : template;
	const envValues = envFrom ? readEnvFile(file(ctx, envFrom)) : {};
	for (const problem of runner.doctor?.(envValues, manifest.root, envFrom) ?? []) problems.push(problem);

	// Ports only matter when the project's own containers are not already holding them. Without a
	// .env the env step makes one and picks free ports itself, so only an existing .env is checked.
	const portsFrom = existsSync(file(ctx, '.env')) ? '.env' : null;
	if (!problems.length && portsFrom && !(compose && composeRunning(ctx))) {
		const env = envValues;
		for (const key of runner.ports) {
			if (env[key] && !(await sys.portFree(env[key]))) {
				const { stdout } = sys.run(['docker', 'ps', '--filter', `publish=${env[key]}`, '--format', '{{.Names}}']);
				const holder = stdout.trim().split('\n')[0];
				const fix = holder
					? `container ${holder} holds it (another project?). Stop that project, e.g.: docker stop ${holder}`
					: 'stop what uses it';
				problems.push(`port ${env[key]} (${key}) is in use: ${fix}, or change ${key} in .env.`);
			}
		}
	}

	if (problems.length) throw new StepError(`Fix these first:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
	return done('Node, Docker and ports are fine');
}

/**
 * A fresh .env gets the template's ports. When one is taken (another project runs on it), move it
 * to the next free port, and the local URL with it. Only for a .env superstart just made.
 */
async function freePorts(ctx, envFile) {
	const runner = RUNNERS[ctx.manifest.type];
	const env = { ...(runner.portDefaults ?? {}), ...readEnvFile(envFile) };
	const taken = new Set();
	const changes = {};
	const moved = [];
	for (const key of runner.ports) {
		const wanted = Number(env[key]);
		if (!wanted) continue;
		let port = wanted;
		while (taken.has(port) || !(await ctx.sys.portFree(port))) {
			port = port === 80 ? 8080 : port + 1;
			if (port - wanted > 200 && wanted !== 80) throw new StepError(`No free port found near ${wanted} for ${key}. Set ${key} in .env yourself.`);
		}
		taken.add(port);
		if (port !== wanted) {
			changes[key] = String(port);
			moved.push(`${key} ${wanted} → ${port}`);
		}
	}
	const httpPort = runner.httpPortKey && changes[runner.httpPortKey];
	const url = runner.urlKey && env[runner.urlKey];
	// Only a URL on this machine follows the port; a name behind a local proxy (https://peek.test) does not.
	if (httpPort && url && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(url)) {
		changes[runner.urlKey] = `${url.replace(/(:\d+)?\/?$/, '')}:${httpPort}`;
	}
	if (Object.keys(changes).length) setValues(envFile, changes);
	return moved;
}

// 2. Env: .env from the template, then stop when a secret is still empty.
async function env(ctx) {
	const { manifest } = ctx;
	const template = envTemplate(manifest);
	const envFile = file(ctx, '.env');
	let note;

	// npm packages from a private registry need a token: a secret like the ones in .env.
	const tokens = missingNpmTokens(manifest.root, ['.', ...(RUNNERS[manifest.type].packageDirs?.(readEnvFile(file(ctx, existsSync(envFile) ? '.env' : template ?? '.env'))) ?? [])], ctx.home ?? homedir());
	if (tokens.length) {
		const how = tokens.map((t) => `  ${t.name} (${t.dirs.join(', ')}): add these two lines to ~/.npmrc, once for every project:\n${t.lines.map((l) => `      ${l}`).join('\n')}`).join('\n');
		throw new StepError(`This project uses packages that need a token you get from a colleague:\n${how}\nThen run the command again.`, EXIT.secrets);
	}

	if (existsSync(envFile)) {
		note = '.env exists';
	} else if (template) {
		copyFileSync(file(ctx, template), envFile);
		note = `.env created from ${template}`;
		const moved = await freePorts(ctx, envFile);
		if (moved.length) note += `, free ports picked: ${moved.join(', ')}`;
	} else {
		return skipped('no env template in this project');
	}

	const filled = fillEmpty(envFile, RUNNERS[manifest.type].generated);
	if (filled.length) note += `, generated ${filled.join(', ')}`;

	const missing = missingSecrets(envFile, template ? file(ctx, template) : null, manifest.env?.required);
	if (missing.length) {
		const list = missing.map((m) => `  - ${m.key}${m.hint ? `: ${m.hint}` : ''}`).join('\n');
		throw new StepError(
			`${note}. Fill in these values in .env yourself (local test keys only, never production keys):\n${list}\nThen run the command again.`,
			EXIT.secrets,
		);
	}
	return done(note);
}

function hasNpmDeps(packageFile) {
	try {
		const pkg = JSON.parse(readFileSync(packageFile, 'utf8'));
		return Boolean(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length);
	} catch {
		return true;
	}
}

/**
 * Directories with npm packages to install, relative to the root. A root package.json without
 * dependencies never gets a node_modules, so checking it would reinstall on every run: it only
 * counts when nothing else does. The runner adds its own (the WordPress theme).
 */
function npmDirs(ctx) {
	const env = readEnvFile(file(ctx, '.env'));
	const extra = (RUNNERS[ctx.manifest.type].packageDirs?.(env) ?? []).filter((d) => existsSync(file(ctx, `${d}/package.json`)));
	const root = existsSync(file(ctx, 'package.json')) && (hasNpmDeps(file(ctx, 'package.json')) || !extra.length);
	return [...(root ? ['.'] : []), ...extra];
}

// 3. Dependencies: npm and composer, only when the lockfile changed since the last install.
async function dependencies(ctx) {
	const { sys, manifest } = ctx;
	const ran = [];

	// A fresh clone has empty submodule directories (a plugin, a shared package).
	if (existsSync(file(ctx, '.gitmodules'))) {
		const { code, stdout, stderr = '' } = sys.run(['git', 'submodule', 'status'], { cwd: manifest.root });
		if (code !== 0) {
			// A broken submodule setup in the project (a gitlink without a .gitmodules entry, say):
			// say so, the rest may still work. Fixing it belongs in the project.
			const why = stderr.trim().split('\n')[0] || `exit code ${code}`;
			ran.push(`⚠ submodules not fetched, the project's submodule setup is broken (${why})`);
		} else if (stdout.split('\n').some((l) => l.startsWith('-'))) {
			if (sys.run(['git', 'submodule', 'update', '--init', '--recursive'], { cwd: manifest.root, inherit: true }).code !== 0) {
				throw new StepError('git submodule update failed, see the output above. Do you have access to the submodule repository?');
			}
			ran.push('git submodules');
		}
	}

	// Root first: its install script may install the theme too (WordPress starter kit), so each
	// directory is checked again right before its own install.
	for (const dir of npmDirs(ctx)) {
		const at = (name) => path.join(manifest.root, dir, name);
		const lock = at('package-lock.json');
		const marker = at('node_modules/.package-lock.json');
		const upToDate = existsSync(marker) && (!existsSync(lock) || !newer(lock, marker));
		if (upToDate) continue;
		const argv = existsSync(lock) ? ['npm', 'ci'] : ['npm', 'install'];
		const label = `${argv.join(' ')}${dir === '.' ? '' : ` (${dir})`}`;
		if (sys.run(argv, { cwd: path.join(manifest.root, dir), inherit: true }).code !== 0) throw new StepError(`${label} failed, see the output above.`);
		ran.push(label);
	}

	// A starter kit theme has no style.css until its first build, and WordPress will not activate
	// a theme without one (nor load its ACF fields): build it once.
	const themeBuild = RUNNERS[manifest.type].themeBuild?.(readEnvFile(file(ctx, '.env')), manifest.root);
	if (themeBuild) {
		const themeDir = path.join(manifest.root, themeBuild);
		// A build that failed is not tried again on every run, only when the theme changed (or fresh):
		// the same wall of errors each time helps nobody.
		const failedMark = path.join(themeDir, 'node_modules', FAILED_BUILD);
		if (!ctx.options?.fresh && existsSync(failedMark) && newestChange(themeDir) <= statSync(failedMark).mtimeMs) {
			ran.push(`⚠ theme build failed before and the theme did not change since, the theme cannot be activated (try again: labelvier superstart fresh)`);
		} else {
			if (sys.run(['npm', 'run', 'build'], { cwd: themeDir, inherit: true }).code !== 0) {
				throw new StepError(`npm run build failed in ${themeBuild}, see the output above.`);
			}
			// Some build tools report success after a failed task; style.css is the proof.
			if (existsSync(path.join(themeDir, 'style.css'))) {
				rmSync(failedMark, { force: true });
				ran.push(`theme build (${themeBuild})`);
			} else {
				mkdirSync(path.dirname(failedMark), { recursive: true });
				writeFileSync(failedMark, `${new Date().toISOString()}\n`);
				ran.push(`⚠ theme build made no style.css (see the build errors above), the theme cannot be activated`);
			}
		}
	}

	if (existsSync(file(ctx, 'composer.json'))) {
		const lock = file(ctx, 'composer.lock');
		const marker = file(ctx, 'vendor/composer/installed.json');
		const upToDate = existsSync(marker) && (!existsSync(lock) || !newer(lock, marker));
		if (!upToDate) {
			if (sys.run(['composer', 'install'], { cwd: manifest.root, inherit: true }).code !== 0) throw new StepError('composer install failed, see the output above.');
			ran.push('composer install');
		}
	}

	return ran.length ? done(ran.join(', ')) : skipped('up to date');
}

// 4. Infra: docker compose up, then wait for the database.
async function infra(ctx) {
	const { sys, manifest } = ctx;
	if (!composeFile(manifest.root)) return skipped('no docker compose file');

	let note = 'containers already running';
	if (!composeRunning(ctx)) {
		const env = RUNNERS[manifest.type].composeEnv?.(readEnvFile(file(ctx, '.env')));
		if (sys.run(['docker', 'compose', 'up', '-d'], { cwd: manifest.root, inherit: true, env }).code !== 0) {
			throw new StepError('docker compose up failed, see the output above.');
		}
		note = 'containers started';
	}

	const ready = RUNNERS[manifest.type].dbReady;
	if (ready) {
		const tries = ctx.dbTries ?? 60;
		for (let i = 0; ; i++) {
			if (sys.run(ready, { cwd: manifest.root }).code === 0) break;
			if (i >= tries) throw new StepError('The database did not come up within a minute. Check: docker compose logs db');
			await sys.sleep(1000);
		}
		note += ', database ready';
	}
	return done(note);
}

// 5. Data: see data.js.
async function data(ctx) {
	return fillData(ctx);
}

// 6. Post: see post.js.
async function post(ctx) {
	return postStep(ctx);
}

// 7. Run: show where the site is, then start the dev server.
async function run(ctx) {
	const { manifest, sys } = ctx;
	const runner = RUNNERS[manifest.type];
	const env = readEnvFile(file(ctx, '.env'));
	const start = manifest.start ?? runner.start;

	ctx.log('');
	ctx.log(`  ${manifest.name} runs at ${runner.url(env)}`);
	if (manifest.type === 'wordpress' && env.SUPERSTART_ADMIN_PASSWORD) {
		const admin = adminOf(manifest, env);
		ctx.log(`  Login: ${runner.url(env)}/wp-admin  ${admin.user} / ${admin.password}  (SUPERSTART_ADMIN_PASSWORD in .env)`);
	} else if (manifest.admin?.user) {
		ctx.log(`  Login: ${manifest.admin.user}`);
	}
	for (const [label, url] of ctx.links ?? []) ctx.log(`  ${label}: ${url}`);
	const compose = composeFile(manifest.root);
	const empty = emptyKeys(file(ctx, '.env'), compose ? readFileSync(file(ctx, compose), 'utf8') : '');
	if (empty.length) ctx.log(`  Empty in .env (secrets from a colleague? fill in what you need): ${empty.join(', ')}`);
	ctx.log(`  Dev server: ${start}`);
	ctx.log('  Again later: labelvier superstart  (safe to repeat, skips what is done)');
	ctx.log('');

	if (ctx.options.noRun) return skipped('--no-run');
	const { code } = sys.shell(start, { cwd: manifest.root });
	if (code !== 0 && code !== 130) throw new StepError(`${start} stopped with exit code ${code}.`);
	return done(start);
}

export const STEPS = [
	{ name: 'doctor', run: doctor },
	{ name: 'env', run: env },
	{ name: 'dependencies', run: dependencies },
	{ name: 'infra', run: infra },
	{ name: 'data', run: data },
	{ name: 'post', run: post },
	{ name: 'run', run: run },
];

/**
 * Run steps in order. After a step that did work, the manifest's after_<step> hooks run.
 * Throws StepError on the first failure; earlier steps stay done, so a rerun picks up there.
 */
export async function runSteps(ctx, names = STEPS.map((s) => s.name)) {
	for (const step of STEPS.filter((s) => names.includes(s.name))) {
		const result = await step.run(ctx);
		ctx.report(step.name, result);
		if (result.status !== 'done') continue;
		for (const command of ctx.manifest.hooks?.[`after_${step.name}`] ?? []) {
			ctx.log(`  hook: ${command}`);
			if (ctx.sys.shell(command, { cwd: ctx.manifest.root }).code !== 0) {
				throw new StepError(`Hook after_${step.name} failed: ${command}`);
			}
		}
	}
}
