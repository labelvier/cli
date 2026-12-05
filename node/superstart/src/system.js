import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';

/**
 * Everything superstart does to the machine goes through this object, so tests can swap it for a
 * fake that records calls (see test/helpers.js).
 */
export const system = {
	/** Run argv without a shell. inherit: stream to the terminal; otherwise capture stdout. env: extra variables. */
	run(argv, { cwd, inherit = false, env } = {}) {
		const result = spawnSync(argv[0], argv.slice(1), {
			cwd,
			env: env ? { ...process.env, ...env } : process.env,
			stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
			encoding: 'utf8',
		});
		if (result.error?.code === 'ENOENT') return { code: 127, stdout: '', stderr: '' };
		return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
	},

	/** Run a command line from the manifest (hooks, start) through sh, on the terminal. */
	shell(command, { cwd } = {}) {
		return this.run(['sh', '-c', command], { cwd, inherit: true });
	},

	/** True when nothing listens on the port on this machine. */
	portFree(port) {
		return new Promise((resolve) => {
			const server = createServer();
			server.once('error', () => resolve(false));
			server.once('listening', () => server.close(() => resolve(true)));
			server.listen(Number(port), '0.0.0.0');
		});
	},

	sleep(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	},
};
