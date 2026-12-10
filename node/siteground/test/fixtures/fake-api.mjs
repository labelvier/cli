/**
 * Preload for test/cli.test.js (`node --import <this file> src/cli.js …`): replaces global fetch
 * with a canned SiteGround (uapi + Site Tools) and answers DNS from a local stub, so the CLI runs
 * without network. Every request is appended as a JSON line to $SG_TEST_FETCH_LOG; anything
 * without a canned answer throws, which the CLI reports as "Error: …" (exit 1).
 */
import { appendFileSync } from 'node:fs';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64({ alg: 'HS256' })}.${b64(payload)}.sig`;
const now = Math.floor(Date.now() / 1000);

export const SERVER_IP = '35.214.252.94';
export const API_URL = 'c1103939.sgvps.net';

const accounts = [
	{ id: 'TFFEeVkzOEZJQT09', name: 'Develop - Hamerkop', status: 'active', can_create_sites: true, plan_description: 'GoGeek', server: { ip: SERVER_IP, location: 'Amsterdam' }, quota_info: { usage: 1 } },
	{ id: 'TFE3L1oza01JUT09', name: 'Basis - Albatros', status: 'active', can_create_sites: true, plan_description: 'GrowBig', server: { ip: '35.214.165.2', location: 'Amsterdam' }, quota_info: { usage: 1 } },
];
const websites = [
	{ id: 'SmczellITUpKZz09', domain: 'analytics.labelvier.dev', account_id: 'TFFEeVkzOEZJQT09', account_name: 'Develop - Hamerkop', cms: 'wordpress', status: 'active', server: API_URL },
	{ id: 'TXpBd05EZz09', domain: 'yoni.care', account_id: 'TFE3L1oza01JUT09', account_name: 'Basis - Albatros', cms: 'wordpress', status: 'active', server: 'c125667.sgvps.net' },
];

const uapi = {
	'GET /accounts?sort_field=created&sort_order=DESC': { accounts },
	'GET /sites/list': { websites },
	'GET /sites': websites.map((w) => ({ id: w.id, domain: w.domain, api_url: w.server })),
	'GET /account/TFFEeVkzOEZJQT09/stats/disk': { total: 10240, limit: 40960 },
	'GET /account/TFE3L1oza01JUT09/stats/disk': { total: 30720, limit: 40960 },
	'GET /domain/checkexisting/TFFEeVkzOEZJQT09/new.labelvier.dev': { registered: 1, client_is_owner_of_domain: true },
	'GET /auth/sites/SmczellITUpKZz09/token': { site_token: jwt({ api_url: API_URL, cts: now, vsec: 3600 }) },
	'POST /auth/refresh-client-token': { client_token: jwt({ exp: now + 3600, tokenType: 'access' }) },
};
// analytics.labelvier.dev: main domain with a certificate plus one parked domain without; parking adds to the list.
const domains = [
	{ id: 1, name: 'analytics.labelvier.dev', main: 1, domain_type: 'main_domain', cert_id: 5, settings: { https_enforce: 0, https_rewrite_links: 0 } },
	{ id: 2, name: 'park.labelvier.dev', main: 0, domain_type: 'alias', alias_to: 'analytics.labelvier.dev', cert_id: null, settings: { https_enforce: 0 } },
];
// The WordPress install of analytics.labelvier.dev, with SiteGround's autoupdate settings (PUT /app/3 changes them).
// SG_TEST_AUTOUPDATE_OFF starts with every switch off.
const wpApp = { id: 3, app: 'wordpress', app_url: 'https://analytics.labelvier.dev/', path: '/', domain_name: 'analytics.labelvier.dev', docroot: 'public_html', is_staging: 0, scheduled_for_update: 1, scheduled_minor: 1, scheduled_wp_plugins: 0, major_update_delay: 86400, minor_update_delay: 0 };
if (process.env.SG_TEST_AUTOUPDATE_OFF) Object.assign(wpApp, { scheduled_for_update: 0, scheduled_minor: 0, scheduled_wp_plugins: 0 });
const siteTools = {
	'GET /backup': [
		{ id: 11, ts_start: 1767225600, instant_backup: 0, instant_label: '' },
		{ id: 12, ts_start: 1767312000, instant_backup: 1, instant_label: 'voor-release' },
	],
	'GET /task/BK1': { options: { completed: 1 }, response: { err_code: '0' } },
	'GET /task/BKSLOW': { options: { completed: 0 } },
	'GET /task/BKFAIL': { options: { completed: 1 }, response: { err_code: 17, err_message: 'No free backup slots' } },
	'GET /domain-all': domains,
	'POST /ssl-le': {},
	'PUT /domain-all/1': {},
	'PUT /domain-all/2': {},
	'PUT /domain-all/3': {},
	'GET /wordpress': [wpApp],
	'PUT /wordpress/3?auto_login=1': { autologin_url: 'http://analytics.labelvier.dev/wp_auto_login_abc.php' },
	'GET /db-mysql_user': [{ id: 4, label: 'wp', name: 'uabc123' }],
	'PUT /db-mysql_user/4': {},
	'GET /php-version': [{ id: 82, version: 'PHP 8.2.29', mod_php: true }, { id: 83, version: 'PHP 8.3.35', default: true, recommended: true, mod_php: true }],
};

globalThis.fetch = async (url, init = {}) => {
	const method = init.method || 'GET';
	if (process.env.SG_TEST_FETCH_LOG) appendFileSync(process.env.SG_TEST_FETCH_LOG, `${JSON.stringify({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? '<form>' : undefined })}\n`);
	let table = uapi;
	let key = `${method} ${url.replace('https://uapi.siteground.com/v1', '')}`;
	if (url.startsWith(`https://${API_URL}/api-sgcp/v00`)) {
		table = siteTools;
		key = `${method} ${url.replace(`https://${API_URL}/api-sgcp/v00`, '')}`;
	}
	// SG_TEST_NETWORK_ERROR="<METHOD> <path>" makes that request fail like fetch does without a connection (TypeError "fetch failed").
	if (process.env.SG_TEST_NETWORK_ERROR === key) {
		throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
	}
	// Test knobs: SG_TEST_BACKUP_LIST_STATUS makes GET /backup fail with that HTTP status, SG_TEST_THROW_EMPTY throws an error without a message.
	if (key === 'GET /backup' && process.env.SG_TEST_THROW_EMPTY) throw new Error('');
	if (key === 'GET /backup' && process.env.SG_TEST_BACKUP_LIST_STATUS) {
		const status = Number(process.env.SG_TEST_BACKUP_LIST_STATUS);
		return new Response(JSON.stringify({ status, message: 'Backup service unavailable' }), { status, headers: { 'content-type': 'application/json' } });
	}
	// SG_TEST_TASK_THROW makes the status poll GET /task/BK1 throw a plain Error, like a failed session refresh.
	if (key === 'GET /task/BK1' && process.env.SG_TEST_TASK_THROW) throw new Error(process.env.SG_TEST_TASK_THROW);
	// SG_TEST_TASK_STATUS makes the status poll GET /task/BK1 fail with that HTTP status (the backup itself was accepted).
	if (key === 'GET /task/BK1' && process.env.SG_TEST_TASK_STATUS) {
		const status = Number(process.env.SG_TEST_TASK_STATUS);
		return new Response(JSON.stringify({ status, message: 'Task service unavailable' }), { status, headers: { 'content-type': 'application/json' } });
	}
	// On-demand backup: a 202 with a task id (label "fail" makes the task fail, "slow" never finishes), like the real API.
	if (key === 'POST /backup') {
		const label = JSON.parse(init.body).instant_label;
		if (label === 'apierror') return new Response(JSON.stringify({ status: 500, message: 'Internal error' }), { status: 500, headers: { 'content-type': 'application/json' } });
		if (label === 'denied') return new Response(JSON.stringify({ status: 403 }), { status: 403, headers: { 'content-type': 'application/json' } });
		const taskId = label === 'fail' ? 'BKFAIL' : label === 'slow' ? 'BKSLOW' : 'BK1';
		return new Response(JSON.stringify({ status: 202, task_id: taskId }), { status: 202, headers: { 'content-type': 'application/json' } });
	}
	if (url === 'https://st.siteground.com/v1/sites/SmczellITUpKZz09/domain-alias' && method === 'POST') {
		const { domain, alias_to } = JSON.parse(init.body);
		domains.push({ id: domains.length + 1, name: domain, main: 0, domain_type: 'alias', alias_to, cert_id: null, settings: { https_enforce: 0 } });
		return new Response(JSON.stringify({ status: 200, message: 'OK', data: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
	}
	// SiteGround autoupdate settings: SG_TEST_AUTOUPDATE_STUCK accepts the PUT but changes nothing.
	if (key === 'PUT /app/3') {
		if (!process.env.SG_TEST_AUTOUPDATE_STUCK) Object.assign(wpApp, JSON.parse(init.body), { id: 3 });
		return new Response(JSON.stringify({ status: 200, message: 'OK', data: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
	}
	// File manager: the login script as SiteGround writes it (raw, not JSON), saves are accepted.
	if (key === 'GET /file?filename=%2Fanalytics.labelvier.dev%2Fpublic_html%2Fwp_auto_login_abc.php') {
		return new Response('<?php\n\t\t$admins = get_users(array(\'role\'=>\'administrator\'));\n\t\t$user_id = $admins[0]->ID;\n', { status: 200 });
	}
	if (key === 'POST /file?filename=%2Fanalytics.labelvier.dev%2Fpublic_html%2Fwp_auto_login_abc.php') {
		return new Response(JSON.stringify({ status: 200, message: 'OK' }), { status: 200, headers: { 'content-type': 'application/json' } });
	}
	if (!(key in table)) throw new Error(`fake-api: no canned answer for ${key}`);
	return new Response(JSON.stringify({ status: 200, message: 'OK', data: table[key] }), { status: 200, headers: { 'content-type': 'application/json' } });
};

// DNS: these point to the Hamerkop server, nothing else resolves.
const records = { 'new.labelvier.dev': SERVER_IP, 'analytics.labelvier.dev': SERVER_IP, 'park.labelvier.dev': SERVER_IP, 'extra.labelvier.dev': SERVER_IP };
const server = dgram.createSocket('udp4');
server.on('message', (msg, rinfo) => {
	let off = 12;
	const labels = [];
	while (msg[off] !== 0) {
		labels.push(msg.subarray(off + 1, off + 1 + msg[off]).toString());
		off += msg[off] + 1;
	}
	off += 1;
	const qtype = msg.readUInt16BE(off);
	off += 4;
	const ip = records[labels.join('.')];
	const answer = ip && qtype === 1 ? Buffer.alloc(16) : Buffer.alloc(0);
	if (answer.length) {
		answer.writeUInt16BE(0xc00c, 0);
		answer.writeUInt16BE(1, 2);
		answer.writeUInt16BE(1, 4);
		answer.writeUInt32BE(60, 6);
		answer.writeUInt16BE(4, 10);
		ip.split('.').forEach((o, i) => (answer[12 + i] = Number(o)));
	}
	const header = Buffer.alloc(12);
	msg.copy(header, 0, 0, 2);
	header.writeUInt16BE(0x8180 | (ip ? 0 : 3), 2);
	header.writeUInt16BE(1, 4);
	header.writeUInt16BE(answer.length ? 1 : 0, 6);
	server.send(Buffer.concat([header, msg.subarray(12, off), answer]), rinfo.port, rinfo.address);
});
await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
server.unref(); // must not keep the CLI process alive
dns.setServers([`127.0.0.1:${server.address().port}`]);
syncBuiltinESMExports();
