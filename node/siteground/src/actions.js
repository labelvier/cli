import { resolve4 } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { STATE_DIR } from './session.js';

const CREDENTIALS_DIR = path.join(STATE_DIR, '.credentials');

export const SSH_PORT = 18765;

const execFileAsync = promisify(execFile);

export function generatePassword() {
	// Mixed case + digit + symbol so SiteGround's password rules always pass.
	return `${randomBytes(18).toString('base64url')}a1!`;
}

/** Merge secrets into .credentials/<domain>.json (in STATE_DIR, 0600). Returns the file path. */
export async function storeCredentials(domain, data) {
	await mkdir(CREDENTIALS_DIR, { recursive: true, mode: 0o700 });
	const file = path.join(CREDENTIALS_DIR, `${domain}.json`);
	const current = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : { domain };
	await writeFile(file, JSON.stringify({ ...current, ...data }, null, 2));
	await chmod(file, 0o600);
	return file;
}

/**
 * Hosting accounts enriched with site count and disk usage, for display and selection.
 * Note: accounts[].quota_info.usage is the number of sites, not a disk percentage.
 */
export async function accountsOverview(sg) {
	const [accounts, sites] = await Promise.all([sg.accounts(), sg.sites()]);
	return Promise.all(
		accounts.map(async (a) => {
			const disk = await sg.get(`/account/${a.id}/stats/disk`).catch(() => null); // MB
			return {
				...a,
				siteCount: sites.filter((s) => s.account_id === a.id).length,
				diskUsedGb: disk ? disk.total / 1024 : null,
				diskLimitGb: disk ? disk.limit / 1024 : null,
			};
		}),
	);
}

export function describeAccount(a) {
	const disk =
		a.diskLimitGb != null
			? `${a.diskUsedGb.toFixed(0)}/${a.diskLimitGb.toFixed(0)} GB (${Math.round((a.diskUsedGb / a.diskLimitGb) * 100)}%), ${(a.diskLimitGb - a.diskUsedGb).toFixed(0)} GB free`
			: 'disk usage unknown';
	return `${a.name.padEnd(22)} ${String(a.siteCount).padStart(3)} sites  ${disk.padEnd(34)} ${a.plan_description.replace(/\s+/g, ' ')}  ${a.server?.location ?? '-'}  ${a.server?.ip ?? '-'}`;
}

/**
 * Disk usage of one site, from the stats of its hosting account (MB):
 * { siteMb, accountMb, limitMb }, siteMb null when the account lists no figure for the site.
 */
export async function siteDiskUsage(sg, site) {
	const disk = await sg.get(`/account/${site.account_id}/stats/disk`);
	const entry = (disk.site_stats_responses || []).find((s) => String(s.id) === String(site.id) || s.domain === site.domain);
	return { siteMb: entry ? entry.value : null, accountMb: disk.total, limitMb: disk.limit };
}

const formatMb = (mb) => (mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);

export function describeDiskUsage(disk) {
	if (!disk) return 'unknown';
	const hasLimit = disk.limitMb > 0;
	const plan = hasLimit ? `plan ${formatMb(disk.accountMb)} of ${formatMb(disk.limitMb)}` : `plan ${formatMb(disk.accountMb)}`;
	if (disk.siteMb == null) return `unknown (${plan})`;
	return `${formatMb(disk.siteMb)} (${hasLimit ? `${Math.round((disk.siteMb / disk.limitMb) * 100)}% of plan; ` : ''}${plan})`;
}

export async function findSite(sg, domain) {
	const site = (await sg.sites()).find((s) => s.domain === domain);
	if (!site) throw new Error(`No site found for ${domain}`);
	return site;
}

/** Attach the hosting server IP of each site (from its account) as `ip`; null when the account is unknown. */
export function withServerIps(sites, accounts) {
	const ipByAccount = new Map(accounts.map((a) => [a.id, a.server?.ip]));
	return sites.map((s) => ({ ...s, ip: ipByAccount.get(s.account_id) ?? null }));
}

export function describeSite(s) {
	return `${s.id}  ${s.domain.padEnd(40)} ${(s.ip ?? '-').padEnd(16)} ${s.cms.padEnd(10)} ${s.status.padEnd(14)} ${s.account_name}`;
}

export const USAGE_METRICS = { cpu: 'cpu_seconds', exec: 'program_executions' };

/**
 * Sum a stats series per UTC day. Daily points are stamped 23:59:59 UTC; the API also
 * pads the range with zero points at other timestamps, which adds nothing.
 */
function perDay(points) {
	const days = {};
	for (const p of points) {
		const day = new Date(p.timestamp * 1000).toISOString().slice(0, 10);
		days[day] = (days[day] || 0) + (p.value || 0);
	}
	return days;
}

/**
 * Daily CPU seconds and program executions per site of a hosting account over the last `days` days.
 * Returns { days: ['YYYY-MM-DD', …], total: { cpu, exec }, sites: [{ id, domain, cpu, exec }] }
 * where cpu/exec map a day to its value.
 */
export async function siteUsage(sg, accountId, { days = 31 } = {}) {
	const to = Math.floor(Date.now() / 1000);
	const from = to - days * 86400;
	const entries = await Promise.all(
		Object.entries(USAGE_METRICS).map(async ([key, metric]) => [key, await sg.accountStats(accountId, metric, { from, to, step: 'd' })]),
	);
	const total = {};
	const sites = {};
	for (const [key, data] of entries) {
		total[key] = perDay(data.points);
		for (const s of data.aggregated_site_stats_responses || []) {
			sites[s.id] ??= { id: s.id, domain: s.domain, cpu: {}, exec: {} };
			sites[s.id][key] = perDay(s.points);
		}
	}
	const allDays = [...new Set(Object.values(total).flatMap((d) => Object.keys(d)))].sort();
	return { days: allDays.filter((d) => total.cpu[d] || total.exec[d]), total, sites: Object.values(sites) };
}

/**
 * Rank sites on a metric (cpu | exec): share of the account total, average per day in the last
 * `recentDays` complete days against the days before, and the growth factor between the two.
 * Today (UTC) is incomplete, so it only counts towards the total.
 */
export function rankSites(usage, key, { recentDays = 7 } = {}) {
	const today = new Date().toISOString().slice(0, 10);
	const complete = usage.days.filter((d) => d < today);
	const recent = complete.slice(-recentDays);
	const before = complete.slice(0, -recentDays);
	const avg = (series, days) => (days.length ? days.reduce((sum, d) => sum + (series[d] || 0), 0) / days.length : 0);
	const accountTotal = usage.days.reduce((sum, d) => sum + (usage.total[key][d] || 0), 0);
	return usage.sites
		.map((s) => {
			const series = s[key];
			const total = usage.days.reduce((sum, d) => sum + (series[d] || 0), 0);
			const peakDay = usage.days.reduce((best, d) => ((series[d] || 0) > (series[best] || 0) ? d : best), usage.days[0]);
			const avgBefore = avg(series, before);
			const avgRecent = avg(series, recent);
			return {
				domain: s.domain,
				total,
				share: accountTotal ? total / accountTotal : 0,
				avgBefore,
				avgRecent,
				growth: avgBefore ? avgRecent / avgBefore : null,
				peak: series[peakDay] || 0,
				peakDay,
			};
		})
		.sort((a, b) => b.total - a.total);
}

/** Does the domain's A record point at the given server IP? */
export async function dnsPointsTo(domain, ip) {
	try {
		return (await resolve4(domain)).includes(ip);
	} catch {
		return false;
	}
}

export function defaultSshKeyFile() {
	for (const name of ['id_ed25519.pub', 'id_ecdsa.pub', 'id_rsa.pub']) {
		const file = path.join(homedir(), '.ssh', name);
		if (existsSync(file)) return file;
	}
	return null;
}

// --- Site Tools actions -----------------------------------------------------
// They return a result line instead of printing, so the CLI can show it next to a spinner.
// `progress` is an optional spinner whose text is updated per sub-step.

export async function enableMemcached(st) {
	const r = await st.enableMemcached();
	return r.alreadyEnabled ? 'Memcached already enabled' : 'Memcached enabled (127.0.0.1:11211)';
}

export async function disableMemcached(st) {
	const svc = await st.memcached();
	if (!svc) return 'Memcached already disabled';
	await st.del(`/uservice/${svc.id}`);
	return 'Memcached disabled';
}

/**
 * Install Let's Encrypt when DNS points to the server; optionally force HTTPS.
 * strict: the domain must exist on the site (an alias), no fallback to the main domain.
 */
export async function setupSsl(st, { domain, serverIp, https = true, strict = false }, progress) {
	const d = (await st.domains()).find((x) => x.name === domain) || (strict ? null : await st.mainDomain());
	if (!d) return { ok: false, message: `${domain} is not a domain of this site` };
	if (progress) progress.text = `Checking DNS of ${d.name}…`;
	if (!(await dnsPointsTo(d.name, serverIp))) {
		return { ok: false, message: `SSL skipped: ${d.name} does not resolve to ${serverIp} yet` };
	}
	const parts = [];
	if (d.cert_id) {
		parts.push(`SSL certificate already installed on ${d.name}`);
	} else {
		if (progress) progress.text = `Installing Let's Encrypt certificate for ${d.name}…`;
		await st.installLetsEncrypt(d.id);
		parts.push(`Let's Encrypt installed on ${d.name} (+ www)`);
	}
	if (https) {
		if (progress) progress.text = 'Forcing HTTPS…';
		await st.enforceHttps(d, true);
		parts.push('HTTPS forced');
	}
	return { ok: true, message: parts.join(', ') };
}

/**
 * Park `alias` on a site (an alias of its main domain), then wait until Site Tools lists it.
 * Returns the message; an alias that is already there is left alone.
 */
export async function addDomainAlias(sg, st, site, alias, { intervalMs = 3000, attempts = 20 } = {}) {
	const name = alias.toLowerCase();
	const listed = async () => (await st.domains()).find((d) => d.name === name);
	if (await listed()) return `${name} is already a domain of ${site.domain}`;
	await sg.addDomainAlias(site.id, name, site.domain);
	for (let i = 0; i < attempts; i++) {
		if (await listed()) return `${name} parked on ${site.domain}`;
		await new Promise((r) => setTimeout(r, intervalMs));
	}
	throw new Error(`${name} was added but Site Tools does not list it yet; check with site:info`);
}

export async function addSshKey(st, { keyFile, comment }) {
	const keyPub = (await readFile(keyFile, 'utf8')).trim();
	const existing = (await st.sshKeys()).find((k) => k.key_pub.trim() === keyPub.split(' ').slice(0, 2).join(' ') || k.key_pub.trim() === keyPub);
	let message;
	if (existing) {
		message = `SSH key already authorized (${existing.comment})`;
	} else {
		await st.importSshKey(keyPub, comment || keyPub.split(' ')[2] || path.basename(keyFile));
		message = `SSH key ${path.basename(keyFile)} authorized`;
	}
	return { message, ssh: await sshCommand(st) };
}

export async function sshDetails(st) {
	const { data } = await st.request('GET', '/endpoint');
	const host = (await st.mainDomain()).config?.ssh_host || st.apiUrl;
	return { user: data.features.username, host, port: SSH_PORT };
}

export async function sshCommand(st) {
	const { user, host, port } = await sshDetails(st);
	return `ssh -p ${port} ${user}@${host}`;
}

/** Suggested alias: the part before the registrable domain (analytics.labelvier.dev -> analytics). */
export function defaultSshAlias(domain) {
	const labels = domain.split('.');
	return labels.length > 2 ? labels.slice(0, -2).join('.') : labels[0];
}

/**
 * Add a Host block to ~/.ssh/config through `labelvier ssh alias` so the format matches the rest
 * of the team's tooling. stdin is closed so labelvier never waits for input.
 */
export async function addSshAlias({ name, user, host, port, keyFile }) {
	const privateKey = keyFile?.replace(/\.pub$/, '');
	const identity = privateKey && existsSync(privateKey) ? privateKey.replace(homedir(), '~') : '';
	try {
		const run = execFileAsync('labelvier', ['ssh', 'alias', name, host, user, String(port), identity]);
		run.child.stdin.end(); // EOF for every `read` (update check, prompts)
		const { stdout } = await run;
		return { ok: true, message: stripAnsi(stdout).trim().split('\n')[0] || `Added alias '${name}'` };
	} catch (err) {
		if (err.code === 'ENOENT') return { ok: false, message: 'labelvier CLI not found, SSH alias not added' };
		const output = stripAnsi(`${err.stdout || ''}${err.stderr || ''}`).trim();
		return { ok: false, message: output.split('\n').pop() || `SSH alias '${name}' not added` };
	}
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

/** Create database + user with all privileges. Returns { label, name, user, password, host }. */
export async function createDatabase(st, { label }, progress) {
	const password = generatePassword();
	if (progress) progress.text = `Creating database "${label}"…`;
	const db = (await st.createDatabase(label)).data;
	if (progress) progress.text = `Creating database user "${label}"…`;
	const user = (await st.createDbUser(label, password)).data;
	if (progress) progress.text = 'Granting privileges…';
	await st.grantAll(db.id, user.id);
	return { label, name: db.name, user: user.name, password, host: 'localhost' };
}

/**
 * The database user to rotate. `user` matches the user's name or label; without it the site must
 * have exactly one database user. Never guesses: throws when nothing or more than one matches.
 */
export function pickDbUser(users, user) {
	const matches = user ? users.filter((u) => u.name === user || (u.label && u.label === user)) : users;
	if (matches.length === 0) {
		throw new Error(user ? `No database user "${user}" (found: ${users.map((u) => u.name).join(', ') || 'none'})` : 'This site has no database users');
	}
	if (matches.length > 1) throw new Error(`More than one database user, pick one with --user: ${matches.map((u) => u.name).join(', ')}`);
	return matches[0];
}

/**
 * Give a database user (from pickDbUser) a new generated password. `before` runs with
 * { user, password } before SiteGround is asked, so the caller can save the password first:
 * if the change fails halfway, the password that may now be live is not lost. Returns { user, password }.
 */
export async function rotateDbPassword(st, target, { before } = {}) {
	const password = generatePassword();
	if (before) await before({ user: target.name, password });
	await st.setDbUserPassword(target.id, password);
	return { user: target.name, password };
}

// --- PHP ----------------------------------------------------------------------

/**
 * PHP versions available on the server of an account. Site Tools needs a site, so this asks
 * an existing site on the same account. Returns null when the account has no sites yet.
 */
export async function serverPhpVersions(sg, accountId) {
	const ref = (await sg.sites()).find((s) => s.account_id === accountId && s.status === 'active');
	if (!ref) return null;
	return sg.siteTools(ref.id).phpVersions();
}

/** Resolve "8.3", "83", "PHP 8.3" or "managed" to a version id (null = managed). */
export function parsePhpVersion(input, versions) {
	const value = String(input).trim().toLowerCase().replace(/^php\s*/, '');
	if (['managed', 'auto', 'default'].includes(value)) return null;
	const id = Number(value.replace('.', '').slice(0, 2));
	const match = versions?.find((v) => v.id === id);
	if (!match) throw new Error(`Unknown PHP version "${input}". Available: ${versions?.map((v) => v.version.replace(/^PHP (\d+\.\d+).*/, '$1')).join(', ') ?? 'unknown'}, managed`);
	return match.id;
}

export function phpLabel(versions, id) {
	if (id == null) {
		const def = versions?.find((v) => v.default);
		return `managed by SiteGround${def ? ` (now ${def.version})` : ''}`;
	}
	return versions?.find((v) => v.id === id)?.version ?? `PHP ${String(id)[0]}.${String(id).slice(1)}`;
}

export async function setPhpVersion(st, versionId) {
	const versions = await st.phpVersions();
	await st.setPhpVersion(versionId);
	return `PHP set to ${phpLabel(versions, versionId)}`;
}

// --- Admin login --------------------------------------------------------------

/** Domain of a site from a domain or a URL on it: "https://www.x.nl/wp-admin" -> "x.nl". */
export function domainFromUrl(input) {
	const value = String(input).trim();
	let host = value;
	try {
		host = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname;
	} catch {
		// not a URL: use it as it is, findSite reports it
	}
	return host.toLowerCase().replace(/^www\./, '');
}

/**
 * Apps `site:login` can log in to, keyed on the `app` field of Site Tools' GET /wordpress.
 * loginUrl returns a one-time link that logs in to the admin panel. Add other apps (e.g. Laravel)
 * here with their own way to get such a link.
 */
export const LOGIN_APPS = {
	wordpress: { label: 'WordPress', loginUrl: (st, app) => st.wpAutoLoginUrl(app.id) },
	woocommerce: { label: 'WooCommerce', loginUrl: (st, app) => st.wpAutoLoginUrl(app.id) },
};

/**
 * Installs on a site with a known admin login. The install on the domain itself comes first,
 * staging copies and installs in a subfolder after it.
 */
export async function loginApps(st, domain) {
	const apps = ((await st.wordpressApps()) || []).filter((a) => LOGIN_APPS[a.app]);
	const host = (a) => {
		try {
			return new URL(a.app_url).hostname.replace(/^www\./, '');
		} catch {
			return '';
		}
	};
	const rank = (a) => (host(a) === domain.replace(/^www\./, '') ? 0 : 2) + (a.is_staging || (a.path && a.path !== '/') ? 1 : 0);
	return apps.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).map(({ a }) => a);
}

/** Administrators with this email domain are preferred by site:login (--admin-domain overrides, "any" turns it off). */
export const PREFERRED_ADMIN_DOMAIN = 'labelvier.nl';

const FIRST_ADMIN = /\$user_id\s*=\s*\$admins\[0\]->ID;/;

/**
 * SiteGround's wp_auto_login_<hash>.php logs in as the first administrator ($admins[0]); there is no
 * API parameter to choose. This returns the script with that line followed by a pick of the first
 * administrator whose email ends in @<domain>, or null when the script has a different shape.
 */
export function preferAdminDomain(php, domain) {
	if (!/^[a-z\d]([a-z\d.-]*[a-z\d])?$/i.test(domain)) throw new Error(`Invalid admin domain "${domain}"`);
	if (!FIRST_ADMIN.test(php)) return null;
	const suffix = `@${domain.toLowerCase()}`;
	return php.replace(FIRST_ADMIN, (line) =>
		`${line}\n\t\t// l4: prefer the first administrator with a ${suffix} address\n\t\tforeach ($admins as $l4_admin) { if (substr(strtolower($l4_admin->user_email), -${suffix.length}) === '${suffix}') { $user_id = $l4_admin->ID; break; } }`);
}

/**
 * One-time admin login link for an install from loginApps(). With an adminDomain (not "any") the
 * link script on the site is patched, through the File Manager API, to log in as the first
 * administrator on that email domain, when there is one. Anything that fails there is reported
 * through onWarn and the link stays the one SiteGround made.
 */
export async function adminLoginUrl(st, app, { adminDomain = PREFERRED_ADMIN_DOMAIN, onWarn = () => {} } = {}) {
	const url = await LOGIN_APPS[app.app].loginUrl(st, app);
	if (!adminDomain || adminDomain === 'any') return url;
	const file = `/${app.domain_name}/${app.docroot}${new URL(url).pathname}`;
	try {
		const php = await st.readFile(file);
		const patched = preferAdminDomain(php, adminDomain);
		if (!patched) return onWarn(`the login script of ${app.app_url} has an unknown shape`), url;
		await st.writeFile(file, patched);
	} catch (err) {
		onWarn(String(err.message).replace(/wp_auto_login_\w+/g, 'wp_auto_login_<hidden>')); // the file name is the secret
	}
	return url;
}

/** Open a URL in the default browser. Returns false when no opener is available. */
export async function openInBrowser(url) {
	const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
	try {
		await execFileAsync(cmd, args);
		return true;
	} catch {
		return false;
	}
}

// --- Autoupdate ---------------------------------------------------------------

/**
 * SiteGround's own WordPress autoupdate of one install: everything Site Tools "WordPress > Autoupdate" can set,
 * plus `scheduled_minor`, which only the API has. GET /wordpress returns every field, PUT /app/{id} changes any
 * of them, on and off (verified live 2026-12-10). `key` is the CLI flag. Delays are seconds in the API, hours here.
 * Updates go through our own update process instead, so `--off` turns every switch off.
 */
export const AUTOUPDATE_SETTINGS = [
	{ key: 'core', field: 'scheduled_for_update', name: 'core', label: 'WordPress core', type: 'switch', note: 'SiteGround installs new WordPress releases' },
	{ key: 'plugins', field: 'scheduled_wp_plugins', name: 'plugins', label: 'Plugins', type: 'switch', note: 'updated only together with a core update' },
	{ key: 'minor', field: 'scheduled_minor', name: 'minor releases', label: 'Minor releases', type: 'switch', note: 'API only (not in Site Tools), set with core' },
	{ key: 'major-delay', field: 'major_update_delay', name: 'major release delay', label: 'Major release delay', type: 'delay', note: 'wait before a major release (5.x → 6.0)' },
	{ key: 'minor-delay', field: 'minor_update_delay', name: 'minor release delay', label: 'Minor release delay', type: 'delay', note: 'wait before a minor release (6.0 → 6.0.1)' },
];
const AUTOUPDATE_SWITCHES = AUTOUPDATE_SETTINGS.filter((s) => s.type === 'switch');

/** The delays Site Tools offers, in hours (the API takes 0-259200 seconds). */
export const AUTOUPDATE_DELAYS = [0, 24, 48, 72];

/** Every switch off: what `--off` and create-site ask for. Delays stay as they are. */
export const AUTOUPDATE_OFF = Object.fromEntries(AUTOUPDATE_SWITCHES.map((s) => [s.field, 0]));

/** "on"/"off" for a switch, "immediately"/"24 hours" for a delay (API value in). */
export function formatAutoupdate(setting, value) {
	if (setting.type === 'switch') return Number(value) === 1 ? 'on' : 'off';
	if (value === undefined || value === null || value === '') return '-';
	const hours = Number(value) / 3600;
	return hours === 0 ? 'immediately' : `${hours} hours`;
}

/** The settings of one install keyed on the CLI flag: switches as booleans, delays in hours. */
export function autoupdateSettings(app) {
	return Object.fromEntries(AUTOUPDATE_SETTINGS.map((s) => {
		const v = app?.[s.field];
		if (s.type === 'switch') return [s.key, Number(v) === 1];
		return [s.key, v === undefined || v === null || v === '' ? null : Number(v) / 3600];
	}));
}

/** The keys of the switches that are on for one install. */
export const autoupdateOn = (app) => AUTOUPDATE_SWITCHES.filter((s) => Number(app?.[s.field]) === 1).map((s) => s.key);

/**
 * The changes the flags ask for, as API fields: { scheduled_for_update: 0, major_update_delay: 86400, … }.
 * Switches take on|off, delays the hours Site Tools offers; `off` turns every switch off. {} when nothing is asked.
 * Throws on a value that is not allowed, and on --off together with a switch flag.
 */
export function parseAutoupdateChanges(flags) {
	const changes = {};
	if (flags.off) {
		const both = AUTOUPDATE_SWITCHES.filter((s) => flags[s.key] !== undefined).map((s) => `--${s.key}`);
		if (both.length) throw new Error(`--off already turns every switch off; leave out ${both.join(', ')}`);
		Object.assign(changes, AUTOUPDATE_OFF);
	}
	for (const s of AUTOUPDATE_SETTINGS) {
		const raw = flags[s.key];
		if (raw === undefined) continue;
		const value = String(raw).trim().toLowerCase();
		if (s.type === 'switch') {
			if (value !== 'on' && value !== 'off') throw new Error(`--${s.key} takes on or off, not "${raw}"`);
			changes[s.field] = value === 'on' ? 1 : 0;
		} else {
			const hours = value === 'immediately' ? 0 : Number(value);
			if (value === '' || !AUTOUPDATE_DELAYS.includes(hours)) throw new Error(`--${s.key} takes ${AUTOUPDATE_DELAYS.join(', ')} (hours, like Site Tools), not "${raw}"`);
			changes[s.field] = hours * 3600;
		}
	}
	return changes;
}

/** "core off, major release delay 48 hours" for a set of changes (API fields in). */
export function describeAutoupdateChanges(changes) {
	return AUTOUPDATE_SETTINGS.filter((s) => s.field in changes).map((s) => `${s.name} ${formatAutoupdate(s, changes[s.field])}`).join(', ');
}

/** WordPress installs on a site (GET /wordpress), with their autoupdate settings. */
export async function wordpressInstalls(st) {
	return (await st.wordpressApps()) || [];
}

const installKey = (url) => String(url).trim().toLowerCase().replace(/^[a-z][a-z\d+.-]*:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

/** Only the install `install` names (its id or URL, with or without scheme); every install without it. */
export function pickInstalls(apps, install) {
	if (install === undefined) return apps;
	const wanted = installKey(install);
	const found = apps.filter((a) => String(a.id) === String(install).trim() || installKey(a.app_url) === wanted);
	if (found.length) return found;
	const list = apps.map((a) => `${a.app_url} (${a.id})`).join(', ') || 'none';
	throw new Error(`No WordPress install "${install}" on this site. Installs: ${list}`);
}

/**
 * Change SiteGround's autoupdate settings (API fields, see parseAutoupdateChanges) on every WordPress install of a
 * site, or only on `install`. One PUT /app/{id} per install with only the fields that differ, then reads them back.
 * Returns [{ before, app, changed: { field: value } }] with `app` as it is afterwards; throws when a field did not change.
 */
export async function setAutoupdate(st, changes, { install } = {}) {
	const results = [];
	for (const app of pickInstalls(await wordpressInstalls(st), install)) {
		const changed = Object.fromEntries(Object.entries(changes).filter(([f, v]) => Number(app[f]) !== v));
		if (Object.keys(changed).length) await st.updateApp(app.id, changed);
		results.push({ before: app, app, changed });
	}
	if (!results.some((r) => Object.keys(r.changed).length)) return results;
	const after = await wordpressInstalls(st);
	const wrong = [];
	for (const r of results) {
		r.app = after.find((a) => a.id === r.app.id) ?? r.app;
		const off = AUTOUPDATE_SETTINGS.filter((s) => s.field in r.changed && Number(r.app[s.field]) !== r.changed[s.field]);
		if (off.length) wrong.push(`${r.app.app_url}: ${off.map((s) => `${s.name} still ${formatAutoupdate(s, r.app[s.field])}`).join(', ')}`);
	}
	if (wrong.length) throw new Error(`SiteGround autoupdate did not change as asked (${wrong.join('; ')})`);
	return results;
}

/** Turn every autoupdate switch off on every WordPress install of a site (create-site, `--off`). */
export const disableAutoupdate = (st, options) => setAutoupdate(st, AUTOUPDATE_OFF, options);

/** One line for setAutoupdate's result: what changed from what to what, per install. */
export function describeAutoupdateResult(results) {
	if (!results.length) return 'No WordPress install found';
	const changed = results.filter((r) => Object.keys(r.changed).length);
	if (!changed.length) return 'SiteGround autoupdate was already set like that, nothing changed';
	const parts = changed.map((r) => {
		const fields = AUTOUPDATE_SETTINGS.filter((s) => s.field in r.changed);
		return `${r.app.app_url}: ${fields.map((s) => `${s.name} ${formatAutoupdate(s, r.before[s.field])} → ${formatAutoupdate(s, r.app[s.field])}`).join(', ')}`;
	});
	return `SiteGround autoupdate changed (${parts.join('; ')})`;
}

/** Run fn over items, at most `limit` at a time; results in input order. */
export async function mapLimit(items, limit, fn) {
	const results = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i], i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

// --- Cron ---------------------------------------------------------------------

const CRON_FIELDS = ['min', 'hour', 'day', 'mon', 'dow'];

/** Parse "* * * * *" (or @hourly/@daily/@weekly/@monthly) into { min, hour, day, mon, dow }. */
export function parseCronSchedule(input) {
	const aliases = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *' };
	const parts = (aliases[String(input).trim()] ?? String(input)).trim().split(/\s+/);
	if (parts.length !== 5 || parts.some((p) => !/^[\d*,\/-]+$/.test(p))) {
		throw new Error(`Invalid schedule "${input}": use 5 crontab fields like "*/5 * * * *", or @hourly/@daily/@weekly/@monthly`);
	}
	return Object.fromEntries(CRON_FIELDS.map((f, i) => [f, parts[i]]));
}

export const cronSchedule = (job) => CRON_FIELDS.map((f) => job[f]).join(' ');

/** Add a cron job unless the same command with the same schedule already exists. */
export async function addCronJob(st, { cmd, schedule }) {
	const fields = parseCronSchedule(schedule);
	const existing = (await st.cronJobs()).find((j) => j.cmd === cmd && cronSchedule(j) === cronSchedule(fields));
	if (existing) return { job: existing, message: `Cron job already exists (#${existing.id})` };
	const job = (await st.createCronJob(cmd, fields))?.data;
	return { job, message: `Cron job added${job?.id ? ` (#${job.id})` : ''}: ${cronSchedule(fields)} ${cmd}` };
}
