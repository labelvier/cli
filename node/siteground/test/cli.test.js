import { ROOT, PKG_DIR, tokenExpiringIn } from './helpers.js'; // first: sandbox + fetch guard
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The CLI runs on import, so every case is a child process with its own empty SG_STATE_DIR and HOME.
// test/fixtures/fake-api.mjs is preloaded: canned SiteGround answers + local DNS, no network.
// `login` is never run (it opens a browser).

const CLI = path.join(PKG_DIR, 'src', 'cli.js');
const FAKE_API = path.join(PKG_DIR, 'test', 'fixtures', 'fake-api.mjs');
const HELP_FIRST_LINE = 'Usage: labelvier siteground <command> [options]';

let sandbox, stateDir, home, fetchLog;
beforeEach(() => {
	sandbox = mkdtempSync(path.join(ROOT, 'cli-'));
	stateDir = path.join(sandbox, 'state');
	home = path.join(sandbox, 'home');
	fetchLog = path.join(sandbox, 'fetch.log');
	mkdirSync(home);
});

/** Run the CLI; resolves { code, stdout, stderr }. stdin gets `input` (default: closed at once). */
function run(args, { input = '', env = {} } = {}) {
	return new Promise((resolve) => {
		const child = execFile(
			process.execPath,
			['--import', FAKE_API, CLI, ...args],
			{
				cwd: PKG_DIR,
				env: { PATH: process.env.PATH, HOME: home, SG_STATE_DIR: stateDir, SG_TEST_FETCH_LOG: fetchLog, NO_COLOR: '1', TZ: 'UTC', LANG: 'en_US.UTF-8', ...env },
				timeout: 30_000,
			},
			(error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
		);
		child.stdin.end(input);
	});
}

/** Environment of a logged-in user: tokens from the environment (SG_REFRESH_TOKEN wins over the file). */
const loggedIn = () => ({ SG_TOKEN: tokenExpiringIn(3600), SG_REFRESH_TOKEN: tokenExpiringIn(86400) });
const requests = () => (existsSync(fetchLog) ? readFileSync(fetchLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const requested = () => requests().map((r) => `${r.method} ${r.url.replace(/^https:\/\/[^/]+(\/v1|\/api-sgcp\/v00)/, '')}`);

// --- help / dispatch -------------------------------------------------------------------

test('no arguments: help on stdout, exit 0', async () => {
	const r = await run([]);
	assert.equal(r.code, 0);
	assert.equal(r.stderr, '');
	assert.ok(r.stdout.startsWith(HELP_FIRST_LINE));
	assert.match(r.stdout, /\n  create-site \[--domain <domain>\]/);
});

test('--help (and -h) print the help, also with a command', async () => {
	for (const args of [['--help'], ['-h'], ['accounts', '--help']]) {
		const r = await run(args);
		assert.equal(r.code, 0, args.join(' '));
		assert.ok(r.stdout.startsWith(HELP_FIRST_LINE));
	}
	assert.deepEqual(requests(), [], 'help never talks to the API');
});

test('unknown command: "✗ Unknown command: x" on stderr, help on stdout, exit 1', async () => {
	const r = await run(['frobnicate']);
	assert.equal(r.code, 1);
	assert.equal(r.stderr, '\x1b[31m✗\x1b[0m Unknown command: frobnicate\n');
	assert.ok(r.stdout.startsWith(HELP_FIRST_LINE));
});

test('an unknown option is a parseArgs error (exit 1)', async () => {
	const r = await run(['accounts', '--bogus']);
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Unknown option '--bogus'/);
});

// --- session commands (no client needed) -----------------------------------------------------

test('logout with nothing stored: "Nothing to remove", exit 0', async () => {
	const r = await run(['logout']);
	assert.equal(r.code, 0);
	assert.equal(r.stdout, 'Nothing to remove: not logged in.\n');
	assert.equal(existsSync(stateDir), false);
});

test('logout removes the session and browser profile, --forget also .env', async () => {
	mkdirSync(path.join(stateDir, '.browser-profile'), { recursive: true });
	writeFileSync(path.join(stateDir, '.session.json'), '{}');
	writeFileSync(path.join(stateDir, '.env'), 'SG_LOGIN_EMAIL=x@example.com\n');
	const r = await run(['logout']);
	assert.equal(r.code, 0);
	assert.equal(r.stdout, `Removed ${path.join(stateDir, '.session.json')}\nRemoved ${path.join(stateDir, '.browser-profile')}\nLogged out. Credentials in .env are kept (use --forget to remove them too).\n`);
	assert.equal(existsSync(path.join(stateDir, '.env')), true);
	const r2 = await run(['logout', '--forget']);
	assert.equal(r2.stdout, `Removed ${path.join(stateDir, '.env')}\nLogged out, credentials forgotten.\n`);
});

test('session:status without a session: "No session found" error naming the file, exit 1', async () => {
	const r = await run(['session:status']);
	assert.equal(r.code, 1);
	assert.equal(r.stdout, '');
	assert.equal(r.stderr, `Error: No session found. Run "labelvier siteground login" first (expected ${path.join(stateDir, '.session.json')}).\n`);
});

test('session:import reads JSON from stdin, writes .session.json (0600) and prints the expiry', async () => {
	const token = tokenExpiringIn(3600);
	const refreshToken = tokenExpiringIn(86400);
	const r = await run(['session:import'], { input: JSON.stringify({ token, refreshToken, other: 1 }) });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /^Session stored, refresh token valid until \S+/);
	const file = path.join(stateDir, '.session.json');
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { token, refreshToken });
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(statSync(stateDir).mode & 0o777, 0o700);

	const status = await run(['session:status']);
	assert.equal(status.code, 0, status.stderr);
	assert.match(status.stdout, /^access token  until \S+.*\nrefresh token until \S+/);

	const noAccess = await run(['session:import'], { input: JSON.stringify({ refreshToken }) });
	assert.equal(noAccess.code, 0, noAccess.stderr);
	const status2 = await run(['session:status']);
	assert.match(status2.stdout, /^access token  until -\n/, 'no access token shows as -');
});

test('session:import without a refreshToken fails', async () => {
	const r = await run(['session:import'], { input: '{"token":"x"}' });
	assert.equal(r.code, 1);
	assert.equal(r.stderr, 'Error: Input JSON needs a "refreshToken" field\n');
	assert.equal(existsSync(stateDir), false);
});

test('session:import rejects a refreshToken or token that is not a JWT, and non-JSON input', async () => {
	const bad = await run(['session:import'], { input: JSON.stringify({ refreshToken: 'not-a-jwt' }) });
	assert.equal(bad.code, 1);
	assert.match(bad.stderr, /^Error: refreshToken is not a valid JWT \(Not a JWT: .*\)/);
	assert.equal(existsSync(stateDir), false, 'nothing stored');

	const badAccess = await run(['session:import'], { input: JSON.stringify({ token: 'nope', refreshToken: tokenExpiringIn(86400) }) });
	assert.equal(badAccess.code, 1);
	assert.match(badAccess.stderr, /^Error: token is not a valid JWT \(Not a JWT: .*\)/);
	assert.equal(existsSync(stateDir), false, 'nothing stored');

	const notJson = await run(['session:import'], { input: 'garbage' });
	assert.equal(notJson.code, 1);
	assert.match(notJson.stderr, /^Error: Input is not valid JSON: /);
});

test('session:status with a non-JWT token in the session file prints a clear error instead of crashing', async () => {
	mkdirSync(stateDir, { recursive: true });
	writeFileSync(path.join(stateDir, '.session.json'), JSON.stringify({ token: 'garbage', refreshToken: tokenExpiringIn(86400) }));
	const r = await run(['session:status']);
	assert.equal(r.code, 1);
	assert.equal(r.stdout, '');
	assert.match(r.stderr, /^Error: token is not a valid JWT \(Not a JWT: [^)]+\)\. Run "labelvier siteground login" again/);
	assert.doesNotMatch(r.stderr, /Buffer|TypeError|at .*\.js/);
});

test('session:status with a corrupt (non-JSON) session file prints a clear error naming the file', async () => {
	mkdirSync(stateDir, { recursive: true });
	const file = path.join(stateDir, '.session.json');
	writeFileSync(file, '{not json');
	const r = await run(['session:status']);
	assert.equal(r.code, 1);
	assert.equal(r.stderr, `Error: Session file is corrupt (not valid JSON): ${file}. Run "labelvier siteground login" again.\n`);

	writeFileSync(file, 'null');
	const r2 = await run(['session:status']);
	assert.equal(r2.code, 1);
	assert.equal(r2.stderr, `Error: Session file is corrupt: ${file}. Run "labelvier siteground login" again.\n`);
});

test('setup without a terminal: "Missing Email (no terminal …)", nothing written', async () => {
	const r = await run(['setup']);
	assert.equal(r.code, 1);
	assert.equal(r.stdout, `Credentials for the automatic login go to ${path.join(stateDir, '.env')} (chmod 600).\n`);
	assert.equal(r.stderr, 'Error: Missing Email (no terminal to ask it in; pass it as option)\n');
	assert.equal(existsSync(stateDir), false);
});

// --- commands that need a client ----------------------------------------------------------------

test('a client command without a session fails before any request', async () => {
	const r = await run(['accounts']);
	assert.equal(r.code, 1);
	assert.match(r.stderr, /^Error: No session found/);
	assert.deepEqual(requests(), []);
});

test('accounts: plans with site count and disk usage (spinner lines on stderr)', async () => {
	const r = await run(['accounts'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stderr, '… Getting hosting plans…\n✔ 2 hosting plans\n');
	assert.equal(r.stdout, [
		'Develop - Hamerkop       1 sites  10/40 GB (25%), 30 GB free         GoGeek  Amsterdam  35.214.252.94',
		'Basis - Albatros         1 sites  30/40 GB (75%), 10 GB free         GrowBig  Amsterdam  35.214.165.2',
		'',
	].join('\n'));
	assert.deepEqual(requested().sort(), [
		'GET /account/TFE3L1oza01JUT09/stats/disk',
		'GET /account/TFFEeVkzOEZJQT09/stats/disk',
		'GET /accounts?sort_field=created&sort_order=DESC',
		'GET /sites/list',
	]);
	assert.equal(existsSync(path.join(stateDir, '.session.json')), false, 'a session from the environment is never written');
});

test('accounts --json prints the enriched accounts as JSON', async () => {
	const r = await run(['accounts', '--json'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	const accounts = JSON.parse(r.stdout);
	assert.equal(accounts[0].name, 'Develop - Hamerkop');
	assert.equal(accounts[0].siteCount, 1);
	assert.equal(accounts[0].diskLimitGb, 40);
});

test('accounts --demo: made-up bird plans only, real names and ids masked', async () => {
	const r = await run(['accounts', '--demo'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stdout, ['Start - Roodborst', 'Basis - Grutto', 'Basis - Kievit', 'Basis - Tureluur', 'Compleet - Lepelaar', 'Compleet - Ooievaar', 'Develop - Kraanvogel', 'Develop - Reiger', ''].join('\n'));
	assert.equal(r.stderr, '… Getting hosting plans…\n✔ 8 hosting plans\n');
	const json = await run(['accounts', '--demo', '--json'], { env: { ...loggedIn(), SG_DEMO: '1' } });
	assert.doesNotMatch(json.stdout, /Hamerkop|Albatros|TFFEeVkzOEZJQT09|35\.214\./, 'masked on the way out');
	assert.match(json.stdout, /"name": "Develop - Reiger"/);
	assert.match(json.stdout, /"ip": "•••\.•••\.•••\.•••"/);
});

test('sites: list, filtered on --account, --json', async () => {
	const all = await run(['sites'], { env: loggedIn() });
	assert.equal(all.code, 0, all.stderr);
	assert.equal(all.stdout, [
		'SmczellITUpKZz09  analytics.labelvier.dev                  35.214.252.94    wordpress  active         Develop - Hamerkop',
		'TXpBd05EZz09  yoni.care                                35.214.165.2     wordpress  active         Basis - Albatros',
		'',
	].join('\n'));
	const filtered = await run(['sites', '--account', 'albatros'], { env: loggedIn() });
	assert.equal(filtered.stdout, 'TXpBd05EZz09  yoni.care                                35.214.165.2     wordpress  active         Basis - Albatros\n');
	const json = await run(['sites', '--json', '--account', 'TFFEeVkzOEZJQT09'], { env: loggedIn() });
	assert.deepEqual(JSON.parse(json.stdout).map((s) => [s.domain, s.ip]), [['analytics.labelvier.dev', '35.214.252.94']]);
	const none = await run(['sites', '--account', 'nope'], { env: loggedIn() });
	assert.equal(none.code, 1);
	assert.match(none.stderr, /matched 0 accounts/);
});

test('site:info without a domain, site:stats --days validation, account:stats without a plan', async () => {
	const info = await run(['site:info'], { env: loggedIn() });
	assert.equal(info.code, 1);
	assert.equal(info.stderr, 'Error: Domain is required, e.g. labelvier siteground site:info example.com\n');
	const days = await run(['site:stats', 'yoni.care', '--days', 'x'], { env: loggedIn() });
	assert.equal(days.stderr, 'Error: --days needs a positive whole number\n');
	const stats = await run(['account:stats'], { env: loggedIn() });
	assert.match(stats.stderr, /^Error: Hosting plan is required/);
	const sort = await run(['account:stats', 'Hamerkop', '--sort', 'ram'], { env: loggedIn() });
	assert.equal(sort.stderr, 'Error: --sort must be cpu or exec\n');
	const cron = await run(['site:cron', 'yoni.care', '--add', 'x', '--remove', '1'], { env: loggedIn() });
	assert.equal(cron.stderr, 'Error: Use either --add or --remove, not both\n');
	const at = await run(['site:cron', 'yoni.care', '--add', 'x', '--at', 'nope'], { env: loggedIn() });
	assert.match(at.stderr, /^Error: Invalid schedule "nope"/);
	const backupName = await run(['site:backup', 'analytics.labelvier.dev', '--name', 'x'], { env: loggedIn() });
	assert.equal(backupName.stderr, 'Error: --name only works together with --create\n');
	const backupEmpty = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', ' '], { env: loggedIn() });
	assert.equal(backupEmpty.stderr, 'Error: --name needs a label\n');
	assert.deepEqual(requests(), [], 'all of these fail before the first request');
});

test('site:backup: without a domain, unknown domain', async () => {
	const none = await run(['site:backup'], { env: loggedIn() });
	assert.equal(none.code, 1);
	assert.equal(none.stderr, 'Error: Domain is required, e.g. labelvier siteground site:info example.com\n');
	const unknown = await run(['site:backup', 'nope.example'], { env: loggedIn() });
	assert.equal(unknown.code, 1);
	assert.match(unknown.stderr, /Error: /);
	assert.ok(!requested().includes('GET /backup'));
});

test('site:backup --help prints one description line and runs nothing', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--help'], { env: loggedIn() });
	assert.equal(r.code, 0);
	assert.equal(r.stdout.trimEnd().split('\n').length, 1);
	assert.match(r.stdout, /--create/);
	assert.deepEqual(requests(), []);
});

test('site:backup: lists backups, newest first', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stdout, ['#12       2026-01-02 00:00  manual  voor-release', '#11       2026-01-01 00:00  system'].join('\n') + '\n');
	assert.deepEqual(requested().filter((x) => x.includes('/backup')), ['GET /backup']);
});

test('site:backup --create --name: posts the label, waits for the task, then lists', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'voor-release'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /Creating backup "voor-release"…/);
	assert.match(r.stderr, /✔ Backup "voor-release" created/);
	const post = requests().find((q) => q.method === 'POST' && q.url.endsWith('/backup'));
	assert.deepEqual(post.body, { instant_label: 'voor-release' });
	assert.deepEqual(requested().filter((x) => x.includes('/backup') || x.includes('/task/')), ['POST /backup', 'GET /task/BK1', 'GET /backup']);
});

test('site:backup --create without --name uses a generated label', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	const post = requests().find((q) => q.method === 'POST' && q.url.endsWith('/backup'));
	assert.match(post.body.instant_label, /^cli-\d{4}-\d{2}-\d{2}-\d{4}$/);
});

test('site:backup --create: a failed task is reported and the list is not shown', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'fail'], { env: loggedIn() });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Error: SiteGround could not create backup "fail" \(No free backup slots\)\. No backup was made; try again/);
	assert.doesNotMatch(r.stderr, /task BKFAIL/);
	assert.equal(r.stdout, '');
	assert.ok(!requested().includes('GET /backup'));
});

test('site:backup --create: a failing status poll is not reported as "no backup made"', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'poll'], { env: { ...loggedIn(), SG_TEST_TASK_STATUS: '500', SG_TASK_INTERVAL_MS: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Backup "poll" was started, but its status could not be fetched \(HTTP 500: Task service unavailable\)/);
	assert.match(r.stderr, /do not run --create again/);
	assert.doesNotMatch(r.stderr, /Could not create a backup|No backup was made|Try again/);
	assert.equal(r.stdout, '');
	assert.equal(requested().filter((x) => x === 'POST /backup').length, 1);
});

test('site:backup --create: a task that keeps running is reported as still running, not as failed', async () => {
	const env = { ...loggedIn(), SG_TASK_ATTEMPTS: '2', SG_TASK_INTERVAL_MS: '1' };
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'slow'], { env });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Backup "slow" is still running \(task BKSLOW\)/);
	assert.match(r.stderr, /do not run --create again/);
	assert.equal(requested().filter((x) => x === 'POST /backup').length, 1);
	assert.ok(!requested().includes('GET /backup'));
});

test('site:backup --create: a failing API call names the domain, status and next step', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'apierror'], { env: loggedIn() });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Error: Could not create a backup for analytics\.labelvier\.dev \(HTTP 500: Internal error\)\. Try again; check "site:backup analytics\.labelvier\.dev"/);
	assert.doesNotMatch(r.stderr, /POST \/backup/);
	assert.equal(r.stdout, '');
	assert.ok(!requested().includes('GET /backup'));
});

test('site:backup --create: a 403 without message falls back on the error code and points to login', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'denied'], { env: loggedIn() });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Error: Could not create a backup for analytics\.labelvier\.dev \(HTTP 403: error code 403\)\. .*"labelvier siteground login"/);
	assert.doesNotMatch(r.stderr, /undefined/);
});

test('site:backup: a failing list call names the domain, status and next step', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev'], { env: { ...loggedIn(), SG_TEST_BACKUP_LIST_STATUS: '500' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Error: Could not list backups for analytics\.labelvier\.dev \(HTTP 500: Backup service unavailable\)\. Try again/);
	assert.equal(r.stdout, '');
	const denied = await run(['site:backup', 'analytics.labelvier.dev'], { env: { ...loggedIn(), SG_TEST_BACKUP_LIST_STATUS: '403' } });
	assert.equal(denied.code, 1);
	assert.match(denied.stderr, /HTTP 403.*"labelvier siteground login"/);
});

test('site:backup --create: a network error while polling warns that the backup may be running', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'poll'], { env: { ...loggedIn(), SG_TEST_NETWORK_ERROR: 'GET /task/BK1', SG_TASK_INTERVAL_MS: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Backup "poll" was started, but its status could not be fetched \(network error: fetch failed, ENOTFOUND\)/);
	assert.match(r.stderr, /Check with "site:backup analytics\.labelvier\.dev" and do not run --create again/);
	assert.equal(r.stdout, '');
	assert.equal(requested().filter((x) => x === 'POST /backup').length, 1);
});

test('site:backup --create: a network error on the create call names the domain and next step', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'net'], { env: { ...loggedIn(), SG_TEST_NETWORK_ERROR: 'POST /backup' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /^Error: Could not reach SiteGround to create a backup for analytics\.labelvier\.dev \(network error: fetch failed, ENOTFOUND\)\. The backup may have been started anyway: check "site:backup analytics\.labelvier\.dev" before you run --create again\./m);
	assert.equal(r.stdout, '');
});

test('site:backup --create: any other error while polling still warns that the backup may be running', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'poll'], { env: { ...loggedIn(), SG_TEST_TASK_THROW: 'Refresh token expired', SG_TASK_INTERVAL_MS: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Backup "poll" was started, but its status could not be fetched \(Refresh token expired\)\./);
	assert.match(r.stderr, /do not run --create again/);
});

test('site:backup: a network error on the list call names the domain and next step', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev'], { env: { ...loggedIn(), SG_TEST_NETWORK_ERROR: 'GET /backup' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /^Error: Could not reach SiteGround to list backups for analytics\.labelvier\.dev \(network error: fetch failed, ENOTFOUND\)/m);
	assert.doesNotMatch(r.stderr, /^Error: fetch failed$/m);
});

test('site:backup --create: an expired session while polling points to login', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--create', '--name', 'poll'], { env: { ...loggedIn(), SG_TEST_TASK_STATUS: '403', SG_TASK_INTERVAL_MS: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Backup "poll" was started, but its status could not be fetched \(HTTP 403: Task service unavailable\)\. .*"labelvier siteground login" first\./);
	assert.match(r.stderr, /do not run --create again/);
});

test('an error without a message never prints an empty "Error: "', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev'], { env: { ...loggedIn(), SG_TEST_THROW_EMPTY: '1' } });
	assert.equal(r.code, 1);
	assert.notEqual(r.stderr.trim(), 'Error:');
	assert.match(r.stderr, /^Error: Unknown error/m);
});

test('site:backup lists times in local time', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev'], { env: { ...loggedIn(), TZ: 'Europe/Amsterdam' } });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /#12 +2026-01-02 01:00 +manual +voor-release/);
});

test('site:backup --json prints the raw list', async () => {
	const r = await run(['site:backup', 'analytics.labelvier.dev', '--json'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout)[1].instant_label, 'voor-release');
});

test('create-site --dry-run: walks every read step with the given options and creates nothing', async () => {
	const r = await run(
		['create-site', '--domain', 'New.labelvier.dev', '--account', 'Hamerkop', '--app', 'wordpress', '--wp-email', 'a@b.nl', '--php', '8.3', '--no-memcached', '--no-ssl', '--no-ssh-key', '--no-db', '--dry-run'],
		{ env: loggedIn() },
	);
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stderr, [
		'… Checking whether new.labelvier.dev already exists…',
		'✔ new.labelvier.dev is not in use yet',
		'… Getting hosting plans and disk usage…',
		'✔ 2 hosting plans',
		'… Checking domain and DNS for new.labelvier.dev…',
		'✔ new.labelvier.dev points to 35.214.252.94',
		'… Getting PHP versions…',
		'✔ PHP 8.2, 8.3 available',
		'',
	].join('\n'));
	assert.equal(r.stdout, [
		'',
		'Domain      new.labelvier.dev (registered: yes, DNS -> 35.214.252.94: yes)',
		'Plan        Develop - Hamerkop (Amsterdam)',
		'App         WordPress, admin a@b.nl',
		'PHP         PHP 8.3.35',
		'Memcached   no',
		'SSL         no',
		'SSH key     no',
		'Database    created by installer',
		'Autoupdate  SiteGround autoupdate off (our own update process)',
		'',
		'Dry run: nothing created.',
		'',
	].join('\n'));
	const calls = requested();
	assert.ok(calls.every((c) => c.startsWith('GET ')), `only reads: ${calls.join(', ')}`);
	assert.ok(calls.includes('GET /domain/checkexisting/TFFEeVkzOEZJQT09/new.labelvier.dev'));
	assert.ok(calls.includes('GET /auth/sites/SmczellITUpKZz09/token'), 'PHP versions come from an existing site on the plan');
	assert.ok(calls.includes('GET /php-version'));
	assert.equal(existsSync(path.join(stateDir, '.credentials')), false);
});

test('create-site: validation of --domain, --app and --php, existing domain refused', async () => {
	const domain = await run(['create-site', '--domain', 'not a domain'], { env: loggedIn() });
	assert.equal(domain.stderr, 'Error: not a domain: not a valid domain\n');
	const app = await run(['create-site', '--domain', 'new.labelvier.dev', '--account', 'Hamerkop', '--app', 'drupal'], { env: loggedIn() });
	assert.match(app.stderr, /Error: --app must be one of: none, wordpress, woocommerce\n$/);
	const php = await run(['create-site', '--domain', 'new.labelvier.dev', '--account', 'Hamerkop', '--app', 'none', '--php', '5.6'], { env: loggedIn() });
	assert.match(php.stderr, /Error: Unknown PHP version "5\.6"\. Available: 8\.2, 8\.3, managed\n$/);
	const existing = await run(['create-site', '--domain', 'yoni.care'], { env: loggedIn() });
	assert.equal(existing.code, 1);
	assert.match(existing.stderr, /✖ Checking whether yoni\.care already exists failed\nError: Site yoni\.care already exists on Basis - Albatros \(TXpBd05EZz09\)\n$/);
	const missing = await run(['create-site'], { env: loggedIn() });
	assert.equal(missing.stderr, 'Error: Missing --domain (no terminal to ask it in; pass it as option)\n');
	assert.ok(requested().every((c) => c.startsWith('GET ')));
});

test('create-site --demo --dry-run: server details hidden, demo plan name shown', async () => {
	const r = await run(['create-site', '--demo', '--dry-run', '--domain', 'new.labelvier.dev', '--account', 'Hamerkop', '--app', 'none', '--php', 'managed', '--no-memcached', '--no-ssl', '--no-ssh-key', '--no-db'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /Domain      new\.labelvier\.dev \(registered: yes, DNS -> server: yes\)\nPlan        Develop - Reiger\n/);
	assert.match(r.stdout, /PHP         managed by SiteGround \(now PHP 8\.3\.35\)/);
	assert.doesNotMatch(r.stdout + r.stderr, /Hamerkop|35\.214|sgvps/);
	assert.match(r.stderr, /✔ new\.labelvier\.dev points to the server\n/);
	rmSync(sandbox, { recursive: true, force: true });
});

// --- parked domains ----------------------------------------------------------------------

test('site:ssl: main domain first, then parked domains without SSL only with --aliases', async () => {
	const plain = await run(['site:ssl', 'analytics.labelvier.dev'], { env: loggedIn() });
	assert.equal(plain.code, 0, plain.stderr);
	assert.match(plain.stdout, /Parked domains without SSL: park\.labelvier\.dev \(add --aliases to include them\)/);
	assert.ok(!requested().includes('POST /ssl-le'));

	const all = await run(['site:ssl', 'analytics.labelvier.dev', '--aliases'], { env: loggedIn() });
	assert.equal(all.code, 0, all.stderr);
	const sslPosts = requests().filter((r) => r.url.endsWith('/ssl-le'));
	assert.deepEqual(sslPosts.map((r) => r.body), [{ domain_id: 2 }]);
	assert.ok(requested().includes('PUT /domain-all/2'));

	const unknown = await run(['site:ssl', 'analytics.labelvier.dev', '--alias', 'nope.labelvier.dev'], { env: loggedIn() });
	assert.equal(unknown.code, 2);
	assert.match(unknown.stdout + unknown.stderr, /nope\.labelvier\.dev is not a domain of this site/);
});

test('site:alias: lists parked domains, --add parks a new one (existing one is left alone), --ssl secures it', async () => {
	const list = await run(['site:alias', 'analytics.labelvier.dev'], { env: loggedIn() });
	assert.equal(list.code, 0, list.stderr);
	assert.match(list.stdout, /park\.labelvier\.dev\s+SSL no/);

	const existing = await run(['site:alias', 'analytics.labelvier.dev', '--add', 'park.labelvier.dev'], { env: loggedIn() });
	assert.equal(existing.code, 0, existing.stderr);
	assert.ok(!requests().some((r) => r.url.includes('st.siteground.com')));

	const add = await run(['site:alias', 'analytics.labelvier.dev', '--add', 'Extra.labelvier.dev', '--ssl'], { env: loggedIn() });
	assert.equal(add.code, 0, add.stderr);
	const post = requests().find((r) => r.url.includes('st.siteground.com'));
	assert.deepEqual(post.body, { domain: 'extra.labelvier.dev', alias_to: 'analytics.labelvier.dev' });
	assert.deepEqual(requests().filter((r) => r.url.endsWith('/ssl-le')).map((r) => r.body), [{ domain_id: 3 }]);

	const bad = await run(['site:alias', 'analytics.labelvier.dev', '--add', 'not a domain'], { env: loggedIn() });
	assert.equal(bad.code, 1);
});

test('site:login: prints the one-time admin link when stdout is not a terminal, also from a URL', async () => {
	const r = await run(['site:login', 'https://www.analytics.labelvier.dev/wp-admin/'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stdout, 'http://analytics.labelvier.dev/wp_auto_login_abc.php\n');
	assert.match(r.stderr, /✔ 1 app\(s\) with an admin login/);
	assert.doesNotMatch(r.stderr, /wp_auto_login/, 'the link never shows up in the progress output');
	assert.doesNotMatch(r.stderr, /Could not pick the admin/);
	assert.deepEqual(requested().filter((c) => c.includes('/wordpress') || c.includes('/file')), [
		'GET /wordpress',
		'PUT /wordpress/3?auto_login=1',
		'GET /file?filename=%2Fanalytics.labelvier.dev%2Fpublic_html%2Fwp_auto_login_abc.php',
		'POST /file?filename=%2Fanalytics.labelvier.dev%2Fpublic_html%2Fwp_auto_login_abc.php',
	]);
	// --admin-domain any: SiteGround's own link, the script on the site is not touched
	const any = await run(['site:login', 'analytics.labelvier.dev', '--admin-domain', 'any'], { env: loggedIn() });
	assert.equal(any.code, 0, any.stderr);
	assert.equal(requested().filter((c) => c.includes('/file')).length, 2, 'no extra /file calls with --admin-domain any');
	const missing = await run(['site:login'], { env: loggedIn() });
	assert.equal(missing.stderr, 'Error: Domain is required, e.g. labelvier siteground site:info example.com\n');
});

test('site:db-password: refuses without --yes when there is no terminal; with --yes saves, then changes', async () => {
	const refused = await run(['site:db-password', 'analytics.labelvier.dev'], { env: loggedIn() });
	assert.equal(refused.code, 1);
	assert.match(refused.stderr, /A new password for uabc123 breaks the site until its config has it\. Add --yes to confirm\./);
	assert.ok(!requested().includes('PUT /db-mysql_user/4'));

	const r = await run(['site:db-password', 'analytics.labelvier.dev', '--yes'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	const put = requests().find((x) => x.method === 'PUT' && x.url.endsWith('/db-mysql_user/4'));
	const saved = JSON.parse(readFileSync(path.join(stateDir, '.credentials', 'analytics.labelvier.dev.json'), 'utf8')).database_user_uabc123;
	assert.equal(saved.password, put.body.password);
	assert.ok(saved.rotated_at && !saved.pending_since);
	assert.match(r.stdout, new RegExp(`user uabc123  password ${saved.password.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});


// --- site:autoupdate ---------------------------------------------------------------------------

const AUTOUPDATE_SHOWN = [
	'  https://analytics.labelvier.dev/',
	'    WordPress core       on           --core on|off             SiteGround installs new WordPress releases',
	'    Plugins              off          --plugins on|off          updated only together with a core update',
	'    Minor releases       on           --minor on|off            API only (not in Site Tools), set with core',
	'    Major release delay  24 hours     --major-delay 0|24|48|72  wait before a major release (5.x → 6.0)',
	'    Minor release delay  immediately  --minor-delay 0|24|48|72  wait before a minor release (6.0 → 6.0.1)',
];
const puts = () => requests().filter((q) => q.method === 'PUT');

test('site:autoupdate --help prints one description line and runs nothing', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--help'], { env: loggedIn() });
	assert.equal(r.code, 0);
	assert.equal(r.stdout.trimEnd().split('\n').length, 1);
	assert.match(r.stdout, /--core\/--plugins\/--minor on\|off/);
	assert.match(r.stdout, /--off/);
	assert.deepEqual(requests(), []);
});

test('site:autoupdate: shows every setting with its value, flag and meaning, and how to turn off exactly what is on', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stdout, [
		...AUTOUPDATE_SHOWN,
		'',
		'SiteGround autoupdate on: core, minor releases. Turn that off with:',
		'  labelvier siteground site:autoupdate analytics.labelvier.dev --core off --minor off',
		'',
	].join('\n'));
	assert.ok(requests().every((q) => q.method === 'GET'));
});

test('site:autoupdate: with every switch off it says so and gives no command', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev'], { env: { ...loggedIn(), SG_TEST_AUTOUPDATE_OFF: '1' } });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /^ {4}WordPress core {7}off /m);
	assert.match(r.stdout, /\nSiteGround autoupdate is off\.\n$/);
	assert.doesNotMatch(r.stdout, /Turn that off/);
});

test('site:autoupdate --core off --plugins on --major-delay 48: one PUT with only what differs, read back, before → after', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--core', 'off', '--plugins', 'on', '--minor', 'on', '--major-delay', '48'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /✔ SiteGround autoupdate changed \(https:\/\/analytics\.labelvier\.dev\/: core on → off, plugins off → on, major release delay 24 hours → 48 hours\)/);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_for_update: 0, scheduled_wp_plugins: 1, major_update_delay: 172800 }], 'minor was on already: not sent');
	assert.deepEqual(requested().filter((x) => x.includes('/wordpress') || x.includes('/app')), ['GET /wordpress', 'PUT /app/3', 'GET /wordpress']);
	assert.match(r.stdout, /^ {4}WordPress core {7}off /m);
	assert.match(r.stdout, /^ {4}Plugins {14}on /m);
	assert.match(r.stdout, /^ {4}Major release delay {2}48 hours /m);
});

test('site:autoupdate --core on --minor on --minor-delay 72: turns switches back on', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--core', 'on', '--minor', 'ON', '--minor-delay', '72'], { env: { ...loggedIn(), SG_TEST_AUTOUPDATE_OFF: '1' } });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /core off → on, minor releases off → on, minor release delay immediately → 72 hours/);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_for_update: 1, scheduled_minor: 1, minor_update_delay: 259200 }]);
});

test('site:autoupdate --off: every switch that is on goes off, delays stay', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--off'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /✔ SiteGround autoupdate changed \(https:\/\/analytics\.labelvier\.dev\/: core on → off, minor releases on → off\)/);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_for_update: 0, scheduled_minor: 0 }]);
	assert.match(r.stdout, /^ {4}Major release delay {2}24 hours /m);
});

test('site:autoupdate --off when it is already off: no PUT', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--off'], { env: { ...loggedIn(), SG_TEST_AUTOUPDATE_OFF: '1' } });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /✔ SiteGround autoupdate was already set like that, nothing changed/);
	assert.deepEqual(puts(), []);
});

test('site:autoupdate: a setting that did not change is an error naming the install and what it still is (exit 1)', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--off', '--major-delay', '0'], { env: { ...loggedIn(), SG_TEST_AUTOUPDATE_STUCK: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /Error: SiteGround autoupdate did not change as asked \(https:\/\/analytics\.labelvier\.dev\/: core still on, minor releases still on, major release delay still 24 hours\)/);
});

test('site:autoupdate: a wrong value or flag combination is refused before any request', async () => {
	for (const [args, error] of [
		[['--core', 'maybe'], /Error: --core takes on or off, not "maybe"/],
		[['--plugins', ''], /Error: --plugins takes on or off, not ""/],
		[['--major-delay', '12'], /Error: --major-delay takes 0, 24, 48, 72 \(hours, like Site Tools\), not "12"/],
		[['--minor-delay', 'soon'], /Error: --minor-delay takes 0, 24, 48, 72/],
		[['--off', '--core', 'on', '--minor', 'off'], /Error: --off already turns every switch off; leave out --core, --minor/],
		[['--install', ' '], /Error: --install needs the URL or id of a WordPress install/],
		[['--account', 'Hamerkop'], /Error: --account only works together with --all/],
	]) {
		const r = await run(['site:autoupdate', 'analytics.labelvier.dev', ...args], { env: loggedIn() });
		assert.equal(r.code, 1, args.join(' '));
		assert.match(r.stderr, error);
	}
	assert.deepEqual(requests(), []);
});

test('site:autoupdate --install: picks one install by URL (scheme and slash optional) or id; an unknown one lists the installs', async () => {
	const byUrl = await run(['site:autoupdate', 'analytics.labelvier.dev', '--install', 'analytics.labelvier.dev', '--plugins', 'on'], { env: loggedIn() });
	assert.equal(byUrl.code, 0, byUrl.stderr);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_wp_plugins: 1 }]);

	const show = await run(['site:autoupdate', 'analytics.labelvier.dev', '--install', '3'], { env: loggedIn() });
	assert.equal(show.code, 0, show.stderr);
	assert.match(show.stdout, /site:autoupdate analytics\.labelvier\.dev --install 3 --core off --minor off/);

	const unknown = await run(['site:autoupdate', 'analytics.labelvier.dev', '--install', 'staging.analytics.labelvier.dev', '--off'], { env: loggedIn() });
	assert.equal(unknown.code, 1);
	assert.match(unknown.stderr, /Error: No WordPress install "staging\.analytics\.labelvier\.dev" on this site\. Installs: https:\/\/analytics\.labelvier\.dev\/ \(3\)/);
	assert.equal(puts().length, 1, 'only the first run changed something');
});

test('site:autoupdate --json: every setting keyed on its flag, switches as booleans, delays in hours', async () => {
	const r = await run(['site:autoupdate', 'analytics.labelvier.dev', '--json'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(JSON.parse(r.stdout), [
		{ id: 3, app_url: 'https://analytics.labelvier.dev/', is_staging: 0, autoupdate: { core: true, plugins: false, minor: true, 'major-delay': 24, 'minor-delay': 0 } },
	]);
});

test('site:autoupdate --all: a domain, --install and --json with a change are refused before any request', async () => {
	for (const [args, error] of [
		[['analytics.labelvier.dev', '--all'], /Error: Use either a domain or --all, not both/],
		[['--all', '--install', '3'], /Error: --install only works with a domain, not with --all/],
		[['--all', '--off', '--yes', '--json'], /Error: --json does not work with --all and a change/],
		[['--all', '--core', 'nope'], /Error: --core takes on or off/],
	]) {
		const r = await run(['site:autoupdate', ...args], { env: loggedIn() });
		assert.equal(r.code, 1, args.join(' '));
		assert.match(r.stderr, error);
		assert.equal(r.stdout, '');
	}
	assert.deepEqual(requests(), []);
});

test('site:autoupdate --all: a table with every setting per site, a site that cannot be read is reported (exit 1), nothing changes', async () => {
	const r = await run(['site:autoupdate', '--all'], { env: loggedIn() });
	assert.equal(r.code, 1);
	assert.match(r.stdout, /^ {27}core {2}plugins {2}minor {2}major delay {2}minor delay$/m);
	assert.match(r.stdout, /^ {2}analytics\.labelvier\.dev {2}on {4}off {6}on {5}24 h {9}0 h$/m);
	assert.match(r.stdout, /^ {2}yoni\.care {16}could not read: /m);
	assert.match(r.stdout, /SiteGround autoupdate on: 1 of 2 sites, 1 could not be read\./);
	assert.match(r.stdout, /Turn it off with: labelvier siteground site:autoupdate --all --off \(every switch\), or per switch: --core off, --plugins off, --minor off/);
	assert.deepEqual(puts(), []);
});

test('site:autoupdate --all --account: only that plan; --json', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--json'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(JSON.parse(r.stdout), [
		{ domain: 'analytics.labelvier.dev', installs: [{ id: 3, app_url: 'https://analytics.labelvier.dev/', is_staging: 0, autoupdate: { core: true, plugins: false, minor: true, 'major-delay': 24, 'minor-delay': 0 } }] },
	]);
});

test('site:autoupdate --all --json: a site that cannot be read is in the JSON with its error, and the exit code is 1', async () => {
	const r = await run(['site:autoupdate', '--all', '--json'], { env: loggedIn() });
	assert.equal(r.code, 1);
	const rows = JSON.parse(r.stdout);
	assert.deepEqual(rows.map((x) => x.domain), ['analytics.labelvier.dev', 'yoni.care']);
	assert.equal(rows[0].error, undefined);
	assert.match(rows[1].error, /.+/);
	assert.equal(rows[1].installs, undefined);
});

test('site:autoupdate --all with a change: without a terminal it needs --yes and changes nothing', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--core', 'off'], { env: loggedIn() });
	assert.equal(r.code, 1);
	assert.match(r.stdout, /To change \(core off\) on 1 sites: analytics\.labelvier\.dev/);
	assert.match(r.stderr, /Error: Changing SiteGround autoupdate on 1 sites needs --yes when not run in a terminal/);
	assert.deepEqual(puts(), []);
});

test('site:autoupdate --all with a change that is already in place everywhere: nothing to change, no PUT', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--core', 'on', '--major-delay', '24'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stdout, /Nothing to change: core on, major release delay 24 hours everywhere already\./);
	assert.deepEqual(puts(), []);
});

test('site:autoupdate --all --off --yes: changes the sites that need it', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--off', '--yes'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.match(r.stderr, /✔ analytics\.labelvier\.dev: SiteGround autoupdate changed \(https:\/\/analytics\.labelvier\.dev\/: core on → off, minor releases on → off\)/);
	assert.match(r.stdout, /Done: changed on 1 sites \(core off, plugins off, minor releases off\)\./);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_for_update: 0, scheduled_minor: 0 }]);
});

test('site:autoupdate --all --plugins on --yes: turning a switch on works across sites too', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--plugins', 'on', '--yes'], { env: loggedIn() });
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(puts().map((q) => q.body), [{ id: 3, scheduled_wp_plugins: 1 }]);
});

test('site:autoupdate --all --off --yes: a failing site is reported, the exit code is 1', async () => {
	const r = await run(['site:autoupdate', '--all', '--account', 'Hamerkop', '--off', '--yes'], { env: { ...loggedIn(), SG_TEST_AUTOUPDATE_STUCK: '1' } });
	assert.equal(r.code, 1);
	assert.match(r.stderr, /analytics\.labelvier\.dev: SiteGround autoupdate did not change as asked/);
	assert.match(r.stdout, /Done, 1 of 1 sites failed/);
});
