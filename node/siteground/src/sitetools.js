import { decodeJwt } from './session.js';

export class SiteToolsError extends Error {
	/** `task: true` when the error is the outcome of a polled task (waitForTask), not of a plain request. */
	constructor(status, body, url, { task = false } = {}) {
		// A body that is only a status envelope ({ status: 403 }) says nothing: fall back on the error code.
		const informative = body != null && typeof body === 'object' && Object.keys(body).some((k) => k !== 'status');
		const msg = body?.message || body?.err_message || (informative || (body != null && typeof body !== 'object') ? JSON.stringify(body)?.slice(0, 300) : '');
		const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
		const detail = text || `error code ${status}`;
		super(`${status} ${url}: ${detail}`);
		this.detail = detail;
		this.url = url;
		this.task = task;
		/** `polling: true` when asking for the task's status failed (set by waitForTask); the task itself may still be running. */
		this.polling = false;
		this.status = status;
		this.body = body;
	}
}

/** A task was still running when we stopped waiting. It may well finish on its own. */
export class TaskTimeoutError extends Error {
	constructor(taskId) {
		super(`Task ${taskId} did not finish in time`);
		this.taskId = taskId;
	}
}

/**
 * Client for the per-site "Site Tools" API: https://<server>.sgvps.net/api-sgcp/v00/<endpoint>
 * Same API tools.siteground.com uses. Auth with a site token from uapi
 * (GET /auth/sites/{siteId}/token), not with the client-area token.
 *
 * Writes can return 202 + task id; those are polled on GET /task/{id}.
 */
export class SiteToolsClient {
	constructor(sg, siteId) {
		this.sg = sg;
		this.siteId = siteId;
		this.siteToken = null;
		this.apiUrl = null;
	}

	async auth() {
		const tokenValid = () => {
			if (!this.siteToken) return false;
			const { cts, vsec } = decodeJwt(this.siteToken);
			// Same rule as the SPA: renew when less than a quarter of the lifetime is left.
			return cts + vsec - Math.round(Date.now() / 1000) > vsec / 4;
		};
		if (tokenValid()) return;
		const data = await this.sg.get(`/auth/sites/${this.siteId}/token`);
		this.siteToken = data.site_token;
		this.apiUrl = decodeJwt(this.siteToken).api_url;
		if (!this.apiUrl) {
			const site = (await this.sg.get('/sites')).find((s) => s.id === this.siteId);
			this.apiUrl = site?.api_url;
		}
	}

	async request(method, endpoint, { body, params = {}, wait } = {}, retry = true) {
		await this.auth();
		const qs = new URLSearchParams(params).toString();
		const url = `https://${this.apiUrl}/api-sgcp/v00${endpoint}${qs ? `?${qs}` : ''}`;
		const res = await fetch(url, {
			method,
			headers: {
				accept: 'application/json',
				authorization: `Bearer ${this.siteToken}`,
				...(body ? { 'content-type': 'application/json' } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (res.status === 401 && retry) {
			this.siteToken = null;
			return this.request(method, endpoint, { body, params, wait }, false);
		}
		const json = await res.json().catch(() => null);
		if (res.status === 202 || json?.status === 202) return this.waitForTask(json?.task_id ?? json?.data?.task_id, json, wait);
		if (!res.ok || json?.status >= 400) throw new SiteToolsError(json?.status || res.status, json, `${method} ${endpoint}`);
		return json;
	}

	async waitForTask(taskId, initial, { intervalMs = 3000, attempts = 100 } = {}) {
		if (!taskId) return initial;
		for (let i = 0; i < attempts; i++) {
			await new Promise((r) => setTimeout(r, intervalMs));
			let task;
			try {
				({ data: task } = await this.request('GET', `/task/${taskId}`));
			} catch (err) {
				// The task was accepted, so it may well be running: callers must not read this as "not started".
				// That holds for every failure here, also a network error (fetch failed) that is no SiteToolsError.
				if (err && typeof err === 'object') {
					err.polling = true;
					err.taskId = taskId;
				}
				throw err;
			}
			if (task?.options?.completed === 0) continue;
			if (task?.response && parseInt(task.response.err_code, 10) !== 0) {
				throw new SiteToolsError(task.response.err_code, task.response, `task ${taskId}`, { task: true });
			}
			return task;
		}
		throw new TaskTimeoutError(taskId);
	}

	get(endpoint, params) {
		return this.request('GET', endpoint, { params }).then((r) => r.data);
	}

	post(endpoint, body, { wait } = {}) {
		return this.request('POST', endpoint, { body, wait });
	}

	put(endpoint, body) {
		return this.request('PUT', endpoint, { body });
	}

	del(endpoint) {
		return this.request('DELETE', endpoint);
	}

	// --- Domains -----------------------------------------------------------

	domains() {
		return this.get('/domain-all');
	}

	async mainDomain() {
		const all = await this.domains();
		return all.find((d) => d.main === 1) || all[0];
	}

	// --- Caching -----------------------------------------------------------

	async memcached() {
		return (await this.get('/uservice')).find((s) => s?.type === 'memcached') || null;
	}

	async enableMemcached() {
		if (await this.memcached()) return { alreadyEnabled: true };
		return this.post('/uservice', { type: 'memcached', settings: {} });
	}

	// --- PHP ---------------------------------------------------------------

	/** Available versions: [{ id: 83, version: 'PHP 8.3.35', default?, recommended?, mod_php }]. */
	phpVersions() {
		return this.get('/php-version');
	}

	/** The "apache" uservice: present when the site runs Ultrafast PHP (mod_php), else null. */
	async apacheService() {
		return (await this.get('/uservice')).find((s) => s?.type === 'apache') || null;
	}

	/**
	 * Current PHP version id of the main domain; null = "managed" (SiteGround picks and upgrades it).
	 * Ultrafast PHP keeps it in the apache uservice settings; standard PHP on the main domain (GET /domain).
	 */
	async phpVersion() {
		const apache = await this.apacheService();
		if (apache) return apache.settings?.php_version ?? null;
		const domains = await this.get('/domain');
		const main = domains.find((d) => d.main === 1) || domains.find((d) => d.domain_type === 'main_domain');
		return main?.php_version || null;
	}

	/**
	 * versionId: e.g. 83, or null for managed. We always want Ultrafast PHP: a site on standard PHP is
	 * switched first (POST /uservice {type: "apache"}, the "PHP Setup" switch in Site Tools), then the
	 * version goes into the apache uservice settings (empty settings = managed).
	 */
	async setPhpVersion(versionId) {
		let apache = await this.apacheService();
		if (!apache) {
			await this.post('/uservice', { type: 'apache' });
			apache = await this.apacheService();
			if (!apache) throw new Error('Switching to Ultrafast PHP failed: no apache uservice after creating it');
		}
		return this.put(`/uservice/${apache.id}`, { settings: versionId ? { php_version: versionId } : {} });
	}

	// --- SSL ---------------------------------------------------------------

	certificates() {
		return this.get('/ssl');
	}

	/**
	 * Install a Let's Encrypt certificate (covers domain + www). The UI form has a "generate"
	 * field (0 = normal, 1 = wildcard) but the API rejects it as "Unsupported input field".
	 */
	installLetsEncrypt(domainId) {
		return this.post('/ssl-le', { domain_id: domainId });
	}

	enforceHttps(domain, enabled = true) {
		return this.put(`/domain-all/${domain.id}`, {
			settings: { https_enforce: enabled ? 1 : 0, https_rewrite_links: domain.settings?.https_rewrite_links ?? 0 },
		});
	}

	// --- SSH ---------------------------------------------------------------

	/** Installed (authorized) public keys. */
	sshKeys() {
		return this.get('/ssh');
	}

	/** Authorize an existing public key (contents of e.g. ~/.ssh/id_ed25519.pub). */
	importSshKey(keyPub, comment) {
		return this.post('/ssh', { key_pub: keyPub.trim(), comment });
	}

	/** Let SiteGround generate a key pair; the private key is protected with `password`. */
	generateSshKey(comment, password) {
		return this.post('/ssh-key', { comment, password });
	}

	/** SSH login details: host = server, port 18765, username from the site. */
	sshCredentials() {
		return this.get('/ssh-key').catch(() => null);
	}

	// --- MySQL -------------------------------------------------------------

	databases() {
		return this.get('/db-mysql_db');
	}

	dbUsers() {
		return this.get('/db-mysql_user');
	}

	dbGrants() {
		return this.get('/db-mysql_grant');
	}

	/** SiteGround generates the real database name (<prefix>_<random>); label is the human name. */
	createDatabase(label) {
		return this.post('/db-mysql_db', { label });
	}

	createDbUser(label, password) {
		return this.post('/db-mysql_user', { label, password });
	}

	/** Set a new password for an existing database user (same call as "Change password" in Site Tools). */
	setDbUserPassword(dbUserId, password) {
		return this.put(`/db-mysql_user/${dbUserId}`, { password });
	}

	grantAll(dbId, dbUserId) {
		return this.post('/db-mysql_grant', { db_id: dbId, dbuser_id: dbUserId, grants: { all: 1 } });
	}

	// --- WordPress ---------------------------------------------------------

	/** Installed apps: [{ id, app: 'wordpress'|'woocommerce', app_url, admin_url, path, is_staging, … }]. */
	wordpressApps() {
		return this.get('/wordpress');
	}

	/**
	 * One-time link that logs in to wp-admin (wp_auto_login_<hash>.php on the site). Same call as
	 * "Log in to admin panel" in Site Tools. Treat the link as a secret: it is a login.
	 */
	async wpAutoLoginUrl(appId) {
		const { data } = await this.request('PUT', `/wordpress/${appId}`, { body: {}, params: { auto_login: 1 } });
		if (!data?.autologin_url) throw new Error(`No auto-login link returned for WordPress install ${appId}`);
		return data.autologin_url;
	}

	// --- Email --------------------------------------------------------------

	/** Mailboxes of the site: [{ id, name, domain_name, … }]; the address is name@domain_name. */
	emailAccounts() {
		return this.get('/email');
	}

	/**
	 * Link that logs in to the webmail of a mailbox without its password. Same calls as
	 * "Log in to Webmail" in Site Tools: uapi trades the site token for a webmail token.
	 * Treat the link as a secret: it is a login.
	 */
	async webmailLoginUrl(email) {
		await this.auth();
		const data = await this.sg.post('/auth/webapp-autologin', { email, token: this.siteToken, server_hostname: this.apiUrl });
		if (!data?.web_app_token) throw new Error(`No webmail login token returned for ${email}`);
		return `https://${this.apiUrl}/webmail/mail?token=${encodeURIComponent(data.web_app_token)}`;
	}

	// --- File manager ------------------------------------------------------

	/** Raw call outside the JSON envelope: /file answers with the file itself. */
	async #fileRequest(method, filename, body) {
		await this.auth();
		const res = await fetch(`https://${this.apiUrl}/api-sgcp/v00/file?${new URLSearchParams({ filename })}`, {
			method,
			headers: { authorization: `Bearer ${this.siteToken}` },
			body,
		});
		if (!res.ok) throw new SiteToolsError(res.status, await res.json().catch(() => null), `${method} /file`);
		return res;
	}

	/** Text of a file, path from the site root as the File Manager shows it (/example.com/public_html/index.php). */
	async readFile(filename) {
		return (await this.#fileRequest('GET', filename)).text();
	}

	/** Create or overwrite a file (File Manager "save"). */
	async writeFile(filename, content) {
		const form = new FormData();
		form.append('file', new Blob([content]), filename.split('/').pop());
		const json = await (await this.#fileRequest('POST', filename, form)).json().catch(() => null);
		if (json?.status >= 400) throw new SiteToolsError(json.status, json, 'POST /file');
	}

	// --- Cron --------------------------------------------------------------

	/** Cron jobs: [{ id, cmd, min, hour, day, mon, dow }]. */
	cronJobs() {
		return this.get('/cron');
	}

	/**
	 * Add a cron job. schedule = { min, hour, day, mon, dow } as strings (crontab fields).
	 * Like the UI, day-of-week 7 (Sunday) is sent as 0.
	 */
	createCronJob(cmd, schedule) {
		return this.post('/cron', { cmd, ...cronFields(schedule) });
	}

	updateCronJob(id, cmd, schedule) {
		return this.put(`/cron/${id}`, { cmd, ...cronFields(schedule) });
	}

	deleteCronJob(id) {
		return this.del(`/cron/${id}`);
	}

	// --- Backups -----------------------------------------------------------

	/**
	 * Backups: [{ id, ts_start (unix seconds), instant_backup (1 = manual, 0 = system), instant_label }].
	 * Derived from the Site Tools bundle; not verified live.
	 */
	backups() {
		return this.get('/backup');
	}

	/** On-demand backup. The UI form has one required field, `instant_label`; the number of manual backups is capped by the plan. */
	createBackup({ name, wait = { attempts: 600 } }) {
		// A full backup of a big site takes longer than the default 5 minutes; wait up to 30 minutes.
		return this.post('/backup', { instant_label: name }, { wait });
	}
}

function cronFields({ min, hour, day, mon, dow }) {
	return { min, hour, day, mon, dow: dow === '7' ? '0' : dow };
}
