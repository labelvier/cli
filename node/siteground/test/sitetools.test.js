import { jsonResponse, jwt, now } from './helpers.js'; // first: sets HOME/SG_STATE_DIR, guards fetch
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SiteToolsClient, SiteToolsError, TaskTimeoutError } from '../src/sitetools.js';

const API_URL = 'c1103939.sgvps.net';
const BASE = `https://${API_URL}/api-sgcp/v00`;

/** Site token as uapi hands it out: claims api_url, cts (issued at) and vsec (lifetime). */
const siteToken = ({ ageSeconds = 0, vsec = 3600, apiUrl = API_URL } = {}) => jwt({ ...(apiUrl ? { api_url: apiUrl } : {}), cts: now() - ageSeconds, vsec });

/** Fake uapi client: only `get` is used by SiteToolsClient. */
function fakeSg(responses = {}) {
	return {
		get: mock.fn(async (path) => {
			if (!(path in responses)) throw new Error(`fakeSg: no response for ${path}`);
			return responses[path];
		}),
	};
}

/** Mock fetch against the Site Tools API. routes: { 'METHOD /endpoint': data | (init, n) => Response }. */
function mockSiteTools(t, routes) {
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
		const method = init.method || 'GET';
		assert.ok(url.startsWith(BASE), `unexpected url ${url}`);
		const endpoint = url.slice(BASE.length);
		calls.push({ method, endpoint, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
		const route = routes[`${method} ${endpoint}`];
		if (route === undefined) throw new Error(`No fake route for ${method} ${endpoint}`);
		return typeof route === 'function' ? route(init, calls.length) : jsonResponse({ status: 200, data: route });
	});
	return calls;
}

function client(t, routes, { token = siteToken(), sgResponses = {} } = {}) {
	const sg = fakeSg({ '/auth/sites/S1/token': { site_token: token }, ...sgResponses });
	const st = new SiteToolsClient(sg, 'S1');
	const calls = mockSiteTools(t, routes);
	return { st, sg, calls };
}

// --- auth --------------------------------------------------------------------

test('auth(): fetches the site token from uapi, takes api_url from the token, reuses it while valid', async () => {
	const token = siteToken();
	const sg = fakeSg({ '/auth/sites/S1/token': { site_token: token } });
	const st = new SiteToolsClient(sg, 'S1');
	await st.auth();
	assert.equal(st.siteToken, token);
	assert.equal(st.apiUrl, API_URL);
	await st.auth();
	assert.equal(sg.get.mock.callCount(), 1);
	assert.deepEqual(sg.get.mock.calls[0].arguments, ['/auth/sites/S1/token']);
});

test('auth(): renews the token when less than a quarter of its lifetime is left', async () => {
	const stale = siteToken({ ageSeconds: 3000, vsec: 3600 }); // 600 s left < 900
	const fresh = siteToken();
	let n = 0;
	const sg = { get: mock.fn(async () => ({ site_token: n++ === 0 ? stale : fresh })) };
	const st = new SiteToolsClient(sg, 'S1');
	await st.auth();
	assert.equal(st.siteToken, stale);
	await st.auth();
	assert.equal(st.siteToken, fresh);
	assert.equal(sg.get.mock.callCount(), 2);

	// Still over a quarter left: kept.
	const st2 = new SiteToolsClient(fakeSg({ '/auth/sites/S1/token': { site_token: siteToken({ ageSeconds: 2600, vsec: 3600 }) } }), 'S1');
	await st2.auth();
	await st2.auth();
	assert.equal(st2.sg.get.mock.callCount(), 1);
});

test('auth(): falls back to GET /sites for api_url when the token has none', async () => {
	const sg = fakeSg({
		'/auth/sites/S1/token': { site_token: siteToken({ apiUrl: null }) },
		'/sites': [{ id: 'S0', api_url: 'other.sgvps.net' }, { id: 'S1', api_url: 'fallback.sgvps.net' }],
	});
	const st = new SiteToolsClient(sg, 'S1');
	await st.auth();
	assert.equal(st.apiUrl, 'fallback.sgvps.net');
	assert.deepEqual(sg.get.mock.calls.map((c) => c.arguments[0]), ['/auth/sites/S1/token', '/sites']);
});

// --- request -----------------------------------------------------------------

test('request(): builds the URL with query params, sends Bearer site token and JSON body', async (t) => {
	const { st, calls } = client(t, { 'GET /domain-all?x=1&y=a+b': [{ id: 1 }], 'POST /ssh': { id: 9 } });
	assert.deepEqual(await st.get('/domain-all', { x: 1, y: 'a b' }), [{ id: 1 }]);
	assert.equal(calls[0].headers.accept, 'application/json');
	assert.equal(calls[0].headers.authorization, `Bearer ${st.siteToken}`);
	assert.equal(calls[0].headers['content-type'], undefined);

	const res = await st.post('/ssh', { key_pub: 'k' });
	assert.deepEqual(res, { status: 200, data: { id: 9 } }, 'post returns the whole envelope');
	assert.equal(calls[1].headers['content-type'], 'application/json');
	assert.deepEqual(calls[1].body, { key_pub: 'k' });
});

test('request(): a 401 drops the site token, re-authenticates and retries once', async (t) => {
	let n = 0;
	let always401 = false;
	const { st, sg, calls } = client(t, { 'GET /ssl': () => (++n === 1 || always401 ? jsonResponse({ status: 401 }, 401) : jsonResponse({ status: 200, data: [] })) });
	assert.deepEqual(await st.certificates(), []);
	assert.equal(calls.length, 2);
	assert.equal(sg.get.mock.callCount(), 2, 'token fetched again after the 401');

	always401 = true;
	await assert.rejects(st.certificates(), (err) => err instanceof SiteToolsError && err.status === 401);
});

test('request(): errors carry status, "METHOD /endpoint" and the message or err_message', async (t) => {
	const { st } = client(t, {
		'GET /a': () => jsonResponse({ status: 400, message: 'Unsupported input field' }, 400),
		'GET /b': () => jsonResponse({ status: 500, err_message: 'boom' }, 200),
		'GET /c': () => new Response('nope', { status: 503 }),
	});
	await assert.rejects(st.get('/a'), (err) => {
		assert.ok(err instanceof SiteToolsError);
		assert.equal(err.status, 400);
		assert.equal(err.message, '400 GET /a: Unsupported input field');
		return true;
	});
	await assert.rejects(st.get('/b'), /^Error: 500 GET \/b: boom$/, 'envelope status wins over HTTP 200');
	await assert.rejects(st.get('/c'), (err) => err.status === 503 && err.body === null);
});

test('request(): a 202 hands the task id to waitForTask', async (t) => {
	const { st, calls } = client(t, { 'POST /ssl-le': () => jsonResponse({ status: 202, task_id: 'T1' }, 202), 'GET /uservice': [], 'POST /uservice': { task_id: 'T2' } });
	const waited = [];
	st.waitForTask = async (id, initial) => {
		waited.push([id, initial]);
		return { done: id };
	};
	assert.deepEqual(await st.installLetsEncrypt(1), { done: 'T1' });
	assert.deepEqual(waited[0], ['T1', { status: 202, task_id: 'T1' }]);
	// A 200 with a task_id is returned as is (only 202 polls).
	assert.deepEqual(await st.enableMemcached(), { status: 200, data: { task_id: 'T2' } });
	assert.equal(waited.length, 1);
	assert.deepEqual(calls.at(-1).body, { type: 'memcached', settings: {} });
});

test('waitForTask(): polls /task/{id} until completed, throws on err_code != 0, times out', async (t) => {
	let n = 0;
	const { st, calls } = client(t, {
		'GET /task/T1': () => jsonResponse({ status: 200, data: ++n < 3 ? { options: { completed: 0 } } : { options: { completed: 1 }, response: { err_code: '0' } } }),
		'GET /task/T2': () => jsonResponse({ status: 200, data: { options: { completed: 1 }, response: { err_code: 17, err_message: 'exists' } } }),
		'GET /task/T3': () => jsonResponse({ status: 200, data: { options: { completed: 0 } } }),
	});
	const task = await st.waitForTask('T1', null, { intervalMs: 0 });
	assert.deepEqual(task, { options: { completed: 1 }, response: { err_code: '0' } });
	assert.equal(calls.filter((c) => c.endpoint === '/task/T1').length, 3);

	await assert.rejects(st.waitForTask('T2', null, { intervalMs: 0 }), /^Error: 17 task T2: exists$/);
	await assert.rejects(st.waitForTask('T3', null, { intervalMs: 0, attempts: 2 }), /^Error: Task T3 did not finish in time$/);
	assert.deepEqual(await st.waitForTask(undefined, { initial: true }), { initial: true }, 'no task id: initial response');
});

test('enableMemcached() on an already enabled service makes no write', async (t) => {
	const { st, calls } = client(t, { 'GET /uservice': [{ id: 3, type: 'apache' }, { id: 4, type: 'memcached' }] });
	assert.deepEqual(await st.memcached(), { id: 4, type: 'memcached' });
	assert.deepEqual(await st.enableMemcached(), { alreadyEnabled: true });
	assert.ok(calls.every((c) => c.method === 'GET'));
	const { st: st2 } = client(t, { 'GET /uservice': [null, { type: 'apache' }] });
	assert.equal(await st2.memcached(), null);
});

// --- domains / SSL -------------------------------------------------------------

test('mainDomain(): the domain with main === 1, else the first one', async (t) => {
	const { st } = client(t, { 'GET /domain-all': [{ id: 2, name: 'www.x.nl', main: 0 }, { id: 1, name: 'x.nl', main: 1 }] });
	assert.equal((await st.mainDomain()).id, 1);
	const { st: st2 } = client(t, { 'GET /domain-all': [{ id: 7, main: 0 }] });
	assert.equal((await st2.mainDomain()).id, 7);
});

test('enforceHttps(): PUT /domain-all/{id} keeping https_rewrite_links', async (t) => {
	const { st, calls } = client(t, { 'PUT /domain-all/5': {} });
	await st.enforceHttps({ id: 5, settings: { https_rewrite_links: 1 } });
	assert.deepEqual(calls[0].body, { settings: { https_enforce: 1, https_rewrite_links: 1 } });
	await st.enforceHttps({ id: 5 }, false);
	assert.deepEqual(calls[1].body, { settings: { https_enforce: 0, https_rewrite_links: 0 } });
});

test("installLetsEncrypt(): POST /ssl-le with the domain id only (no 'generate' field)", async (t) => {
	const { st, calls } = client(t, { 'POST /ssl-le': {} });
	await st.installLetsEncrypt(1);
	assert.deepEqual(calls[0].body, { domain_id: 1 });
});

// --- PHP -------------------------------------------------------------------------

test('phpVersion() / setPhpVersion() on Ultrafast PHP: apache uservice settings; managed = empty settings', async (t) => {
	const { st, calls } = client(t, { 'GET /uservice': [{ id: 11, type: 'apache', settings: { php_version: 83 } }], 'PUT /uservice/11': {} });
	assert.equal(await st.phpVersion(), 83);
	await st.setPhpVersion(82);
	assert.deepEqual(calls.at(-1).body, { settings: { php_version: 82 } });
	await st.setPhpVersion(null);
	assert.deepEqual(calls.at(-1).body, { settings: {} });
	assert.ok(calls.every((c) => c.method !== 'POST'), 'already Ultrafast: no switch');

	const { st: st2 } = client(t, { 'GET /uservice': [{ id: 11, type: 'apache', settings: {} }] });
	assert.equal(await st2.phpVersion(), null);
});

test('standard PHP (no apache uservice): reads the main domain php_version, setting switches to Ultrafast first', async (t) => {
	const domains = [{ id: 7, name: 'www.x.nl', main: 0, php_version: 81 }, { id: 5, name: 'x.nl', main: 1, php_version: 82 }];
	let services = [{ id: 4, type: 'memcached' }];
	const { st, calls } = client(t, {
		'GET /uservice': () => jsonResponse({ status: 200, data: services }),
		'GET /domain': domains,
		'POST /uservice': () => {
			services = [...services, { id: 12, type: 'apache', settings: {} }];
			return jsonResponse({ status: 200, data: {} });
		},
		'PUT /uservice/12': {},
	});
	assert.equal(await st.phpVersion(), 82);
	await st.setPhpVersion(84);
	const writes = calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.endpoint, c.body]);
	assert.deepEqual(writes, [['POST', '/uservice', { type: 'apache' }], ['PUT', '/uservice/12', { settings: { php_version: 84 } }]]);

	const { st: st2 } = client(t, { 'GET /uservice': [], 'GET /domain': [{ id: 5, domain_type: 'main_domain', php_version: 0 }], 'POST /uservice': {} });
	assert.equal(await st2.phpVersion(), null, '0 = managed');
	await assert.rejects(st2.setPhpVersion(83), /Switching to Ultrafast PHP failed/);
});

// --- SSH / MySQL / cron payloads -----------------------------------------------------

test('SSH: importSshKey trims the key, generateSshKey and sshCredentials shapes', async (t) => {
	const { st, calls } = client(t, { 'POST /ssh': {}, 'POST /ssh-key': {}, 'GET /ssh-key': () => jsonResponse({ status: 404 }, 404) });
	await st.importSshKey('  ssh-ed25519 AAAA eric@mac \n', 'eric@mac');
	assert.deepEqual(calls[0].body, { key_pub: 'ssh-ed25519 AAAA eric@mac', comment: 'eric@mac' });
	await st.generateSshKey('c', 'pw');
	assert.deepEqual(calls[1].body, { comment: 'c', password: 'pw' });
	assert.equal(await st.sshCredentials(), null, 'errors are swallowed');
});

test('MySQL: createDatabase, createDbUser, grantAll payloads', async (t) => {
	const { st, calls } = client(t, { 'POST /db-mysql_db': { id: 1, name: 'dbabc' }, 'POST /db-mysql_user': { id: 2, name: 'uabc' }, 'POST /db-mysql_grant': {} });
	assert.deepEqual((await st.createDatabase('shop')).data, { id: 1, name: 'dbabc' });
	assert.deepEqual((await st.createDbUser('shop', 'pw')).data, { id: 2, name: 'uabc' });
	await st.grantAll(1, 2);
	assert.deepEqual(calls.map((c) => c.body), [{ label: 'shop' }, { label: 'shop', password: 'pw' }, { db_id: 1, dbuser_id: 2, grants: { all: 1 } }]);
});

test('MySQL: setDbUserPassword sends PUT /db-mysql_user/<id> with only the password', async (t) => {
	const { st, calls } = client(t, { 'PUT /db-mysql_user/1': {} });
	await st.setDbUserPassword(1, 'pw');
	assert.deepEqual(calls[0], { ...calls[0], method: 'PUT', endpoint: '/db-mysql_user/1', body: { password: 'pw' } });
});

test('Cron: create/update/delete payloads, day-of-week 7 is sent as 0', async (t) => {
	const { st, calls } = client(t, { 'POST /cron': {}, 'PUT /cron/4': {}, 'DELETE /cron/4': {} });
	const schedule = { min: '0', hour: '3', day: '*', mon: '*', dow: '7' };
	await st.createCronJob('php cron.php', schedule);
	assert.deepEqual(calls[0].body, { cmd: 'php cron.php', min: '0', hour: '3', day: '*', mon: '*', dow: '0' });
	await st.updateCronJob(4, 'x', { ...schedule, dow: '1' });
	assert.deepEqual(calls[1], { ...calls[1], method: 'PUT', endpoint: '/cron/4', body: { cmd: 'x', min: '0', hour: '3', day: '*', mon: '*', dow: '1' } });
	await st.deleteCronJob(4);
	assert.equal(calls[2].method, 'DELETE');
	assert.equal(calls[2].body, undefined);
});

test('Backups: backups() lists GET /backup, createBackup() posts instant_label', async (t) => {
	const list = [{ id: 1, ts_start: 1767225600, instant_backup: 1, instant_label: 'x' }];
	const { st, calls } = client(t, { 'GET /backup': list, 'POST /backup': {} });
	assert.deepEqual(await st.backups(), list);
	await st.createBackup({ name: 'voor-release' });
	assert.deepEqual(calls.map((c) => [c.method, c.endpoint, c.body]), [['GET', '/backup', undefined], ['POST', '/backup', { instant_label: 'voor-release' }]]);
});

test('Backups: createBackup() keeps polling past the default attempts and throws TaskTimeoutError when it runs out', async (t) => {
	const { st, calls } = client(t, {
		'POST /backup': () => jsonResponse({ status: 202, task_id: 'T9' }, 202),
		'GET /task/T9': { options: { completed: 0 } },
	});
	await assert.rejects(st.createBackup({ name: 'x', wait: { attempts: 3, intervalMs: 1 } }), (err) => err instanceof TaskTimeoutError && err.taskId === 'T9');
	assert.equal(calls.filter((c) => c.endpoint === '/task/T9').length, 3);
});

test('Email: emailAccounts lists /email, webmailLoginUrl trades the site token for a webmail link', async (t) => {
	const token = siteToken();
	const { st, sg } = client(t, { 'GET /email': [{ id: 8, name: 'info', domain_name: 'x.nl' }] }, { token });
	sg.post = mock.fn(async (path, body) => (body.email === 'info@x.nl' ? { web_app_token: 'a+b/c' } : {}));
	assert.deepEqual(await st.emailAccounts(), [{ id: 8, name: 'info', domain_name: 'x.nl' }]);
	assert.equal(await st.webmailLoginUrl('info@x.nl'), `https://${API_URL}/webmail/mail?token=a%2Bb%2Fc`);
	assert.deepEqual(sg.post.mock.calls[0].arguments, ['/auth/webapp-autologin', { email: 'info@x.nl', token, server_hostname: API_URL }]);
	await assert.rejects(st.webmailLoginUrl('nope@x.nl'), /No webmail login token returned for nope@x\.nl/);
});

test('WordPress: wordpressApps lists /wordpress, wpAutoLoginUrl PUTs auto_login=1 and returns the link', async (t) => {
	const { st, calls } = client(t, {
		'GET /wordpress': [{ id: 2, app: 'wordpress' }],
		'PUT /wordpress/2?auto_login=1': { autologin_url: 'http://x.labelvier.dev/wp_auto_login_abc.php' },
		'PUT /wordpress/3?auto_login=1': {},
	});
	assert.deepEqual(await st.wordpressApps(), [{ id: 2, app: 'wordpress' }]);
	assert.equal(await st.wpAutoLoginUrl(2), 'http://x.labelvier.dev/wp_auto_login_abc.php');
	assert.deepEqual(calls[1], { ...calls[1], method: 'PUT', endpoint: '/wordpress/2?auto_login=1', body: {} });
	await assert.rejects(st.wpAutoLoginUrl(3), /No auto-login link returned for WordPress install 3/);
});

test('File manager: readFile returns the raw text, writeFile posts a multipart "file" to /file?filename=', async (t) => {
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
		calls.push({ url: String(url), method: init.method, body: init.body });
		return init.method === 'POST' ? new Response(JSON.stringify({ status: 200 }), { status: 200 }) : new Response('<?php echo 1;', { status: 200 });
	});
	const st = new SiteToolsClient({}, 'site');
	st.auth = async () => {
		st.siteToken = 'tok';
		st.apiUrl = 'srv.sgvps.net';
	};
	assert.equal(await st.readFile('/x.dev/public_html/a b.php'), '<?php echo 1;');
	assert.equal(calls[0].url, 'https://srv.sgvps.net/api-sgcp/v00/file?filename=%2Fx.dev%2Fpublic_html%2Fa+b.php');
	await st.writeFile('/x.dev/public_html/a.php', 'new');
	assert.equal(calls[1].method, 'POST');
	assert.ok(calls[1].body instanceof FormData);
	assert.equal(await calls[1].body.get('file').text(), 'new');
	assert.equal(calls[1].body.get('file').name, 'a.php');
});

test('get() unwraps data; the list helpers hit their resources', async (t) => {
	const routes = Object.fromEntries(['/ssl', '/ssh', '/db-mysql_db', '/db-mysql_user', '/db-mysql_grant', '/cron', '/php-version'].map((e) => [`GET ${e}`, [e]]));
	const { st, calls } = client(t, routes);
	assert.deepEqual(await st.certificates(), ['/ssl']);
	assert.deepEqual(await st.sshKeys(), ['/ssh']);
	assert.deepEqual(await st.databases(), ['/db-mysql_db']);
	assert.deepEqual(await st.dbUsers(), ['/db-mysql_user']);
	assert.deepEqual(await st.dbGrants(), ['/db-mysql_grant']);
	assert.deepEqual(await st.cronJobs(), ['/cron']);
	assert.deepEqual(await st.phpVersions(), ['/php-version']);
	assert.equal(calls.length, 7);
});

test('SiteToolsError: detail is always a string and task marks polled-task failures', () => {
	const empty = new SiteToolsError(403, { status: 403 }, 'POST /backup');
	assert.equal(typeof empty.detail, 'string');
	assert.equal(empty.task, false);
	assert.equal(new SiteToolsError(500, null, 'GET /x').detail, 'error code 500');
	assert.equal(new SiteToolsError(17, { err_message: 'full' }, 'task T1', { task: true }).task, true);
});
