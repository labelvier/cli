import { STATE_DIR, fakeStream, tokenExpiringIn } from './helpers.js'; // first: sandbox + fetch guard
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { register } from 'node:module';
import { setupLogin, interactiveLogin, pickSession, waitForSession } from '../src/login.js';

// Only the parts that need neither a browser nor a terminal. The Playwright flow itself
// (autoLogin, inspect, hydrated, settle) is not exported and drives a real page: not covered here.

test('setupLogin() without a terminal fails on the first question and stores nothing', async () => {
	const out = fakeStream('stdout', { isTTY: false });
	try {
		await assert.rejects(setupLogin(), /^Error: Missing Email \(no terminal to ask it in; pass it as option\)$/);
	} finally {
		out.restore();
	}
	assert.match(out.text(), /^Credentials for the automatic login go to .*\/state\/\.env \(chmod 600\)\.\n$/);
	assert.equal(existsSync(STATE_DIR), false);
});

test('interactiveLogin() explains how to install Playwright when it cannot be imported', async () => {
	// A resolve hook hides the installed package for this process only; no browser is started.
	register('./fixtures/no-playwright-hook.mjs', import.meta.url);
	await assert.rejects(interactiveLogin(), /^Error: Playwright missing\. Run: npm install && npx playwright install chromium \(labelvier siteground login does this for you\)$/);
	assert.equal(existsSync(STATE_DIR), false, 'no browser profile was prepared');
});

// --- pickSession / waitForSession ----------------------------------------------

const stored = (token, refreshToken) => JSON.stringify({ session: { token, refreshToken, user: 'x' } });

test('pickSession() returns the tokens of a session with a living refresh token', () => {
	const token = tokenExpiringIn(-60); // an expired access token is fine: the client refreshes it
	const refreshToken = tokenExpiringIn(3600);
	assert.deepEqual(pickSession(stored(token, refreshToken)), { token, refreshToken });
});

test('pickSession() ignores the session a previous login left in the browser profile', () => {
	assert.equal(pickSession(stored(tokenExpiringIn(-7200), tokenExpiringIn(-3600))), null);
});

test('pickSession() returns null for no value, broken JSON, missing tokens and a refresh token that is no JWT', () => {
	for (const raw of [null, '', 'null', '{', '{}', JSON.stringify({ session: { token: tokenExpiringIn(60) } }), stored(tokenExpiringIn(60), 'abc')]) {
		assert.equal(pickSession(raw), null, String(raw));
	}
});

test('waitForSession() skips the old session and returns the one the login stores', async () => {
	const fresh = { token: tokenExpiringIn(3600), refreshToken: tokenExpiringIn(86400) };
	const reads = [stored(tokenExpiringIn(-7200), tokenExpiringIn(-3600)), null, stored(fresh.token, fresh.refreshToken)];
	let calls = 0;
	const session = await waitForSession(async () => reads[calls++], { timeoutMs: 1000, intervalMs: 1 });
	assert.deepEqual(session, fresh);
	assert.equal(calls, 3);
});

test('waitForSession() gives up after the timeout when only the old session shows up', async () => {
	const old = stored(tokenExpiringIn(-7200), tokenExpiringIn(-3600));
	await assert.rejects(waitForSession(async () => old, { timeoutMs: 20, intervalMs: 5 }), /^Error: No login within 0 min\. Run "labelvier siteground login" again\.$/);
});
