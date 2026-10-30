import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { requireUser } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const configPath = process.env.REOLINK_CONFIG || path.resolve(__dirname, '../../data/reolink.json');

const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

let token = '';
let tokenAt = 0;

function loadConfig() {
	let raw;
	try {
		raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
	} catch {
		throw new Error('camera relay is not configured');
	}
	if (!raw.host || !raw.username || !raw.password) {
		throw new Error('camera relay is not configured');
	}
	return raw;
}

function nvrRequest(url, { method = 'GET', body } = {}) {
	return new Promise((resolve, reject) => {
		const req = https.request(
			url,
			{ method, agent, rejectUnauthorized: false, headers: body ? { 'Content-Type': 'application/json' } : {} },
			(res) => {
				const chunks = [];
				res.on('data', (chunk) => chunks.push(chunk));
				res.on('end', () => {
					resolve({
						status: res.statusCode || 0,
						headers: res.headers,
						body: Buffer.concat(chunks)
					});
				});
			}
		);
		req.setTimeout(10000, () => req.destroy(new Error('nvr timeout')));
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

async function login() {
	const cfg = loadConfig();
	const url = new URL(`https://${cfg.host}/api.cgi`);
	url.searchParams.set('cmd', 'Login');
	const payload = JSON.stringify([
		{
			cmd: 'Login',
			action: 0,
			param: { User: { userName: cfg.username, password: cfg.password } }
		}
	]);
	const res = await nvrRequest(url, { method: 'POST', body: payload });
	const data = JSON.parse(res.body.toString('utf8'));
	const name = data?.[0]?.value?.Token?.name;
	if (!name) throw new Error('nvr login failed');
	token = name;
	tokenAt = Date.now();
}

async function ensureToken(force = false) {
	if (!force && token && Date.now() - tokenAt < 45 * 60 * 1000) return token;
	await login();
	return token;
}

async function nvrCommand(cmd, param = {}) {
	const cfg = loadConfig();
	await ensureToken();
	const url = new URL(`https://${cfg.host}/api.cgi`);
	url.searchParams.set('cmd', cmd);
	url.searchParams.set('token', token);
	const res = await nvrRequest(url, {
		method: 'POST',
		body: JSON.stringify([{ cmd, action: 0, param }])
	});
	const data = JSON.parse(res.body.toString('utf8'));
	if (data?.[0]?.code !== 0) {
		await ensureToken(true);
		const retryUrl = new URL(`https://${cfg.host}/api.cgi`);
		retryUrl.searchParams.set('cmd', cmd);
		retryUrl.searchParams.set('token', token);
		const retry = await nvrRequest(retryUrl, {
			method: 'POST',
			body: JSON.stringify([{ cmd, action: 0, param }])
		});
		return JSON.parse(retry.body.toString('utf8'));
	}
	return data;
}

function displayName(name, channel, names) {
	const label = name.trim() || `Camera ${channel + 1}`;
	const dupes = names.filter((item) => item === label).length;
	return dupes > 1 ? `${label} · ${channel + 1}` : label;
}

export async function listCameras() {
	const data = await nvrCommand('GetChannelstatus');
	const rows = data?.[0]?.value?.status;
	if (!Array.isArray(rows)) throw new Error('nvr channel list failed');
	const online = rows.filter((row) => row && row.online && String(row.name || '').trim());
	const names = online.map((row) => String(row.name).trim());
	return online
		.map((row) => ({
			channel: Number(row.channel),
			name: displayName(String(row.name), Number(row.channel), names)
		}))
		.filter((row) => Number.isInteger(row.channel));
}

export function liveUrl(channel) {
	if (!Number.isInteger(channel) || channel < 0 || channel > 31) {
		throw new Error('invalid channel');
	}
	const cfg = loadConfig();
	const url = new URL(`https://${cfg.host}/flv`);
	url.searchParams.set('port', '1935');
	url.searchParams.set('app', 'bcs');
	url.searchParams.set('stream', `channel${channel}_sub.bcs`);
	url.searchParams.set('token', token);
	return url;
}

export const camerasRouter = Router();

camerasRouter.get('/', async (req, res) => {
	if (!requireUser(req, res)) return;
	try {
		res.json(await listCameras());
	} catch (e) {
		res.status(502).json({ error: e instanceof Error ? e.message : 'nvr unavailable' });
	}
});

camerasRouter.get('/:channel/live', async (req, res) => {
	if (!requireUser(req, res)) return;
	const channel = Number(req.params.channel);
	if (!Number.isInteger(channel) || channel < 0 || channel > 31) {
		res.status(400).json({ error: 'invalid channel' });
		return;
	}

	let upstreamReq;
	let retried = false;
	const stop = () => upstreamReq?.destroy();
	req.on('close', stop);
	res.on('close', stop);

	function open() {
		const url = liveUrl(channel);
		upstreamReq = https.request(url, { agent, rejectUnauthorized: false }, (upstream) => {
			const type = String(upstream.headers['content-type'] || '');
			if (upstream.statusCode !== 200 || !type.includes('video/x-flv')) {
				upstream.resume();
				if (!retried) {
					retried = true;
					ensureToken(true)
						.then(open)
						.catch(() => {
							if (!res.headersSent) res.status(502).json({ error: 'stream unavailable' });
						});
					return;
				}
				if (!res.headersSent) res.status(502).json({ error: 'stream unavailable' });
				return;
			}
			res.writeHead(200, {
				'Content-Type': 'video/x-flv',
				'Cache-Control': 'no-store',
				Connection: 'close'
			});
			upstream.pipe(res);
			upstream.on('error', () => res.end());
		});
		upstreamReq.setTimeout(20000, () => upstreamReq.destroy(new Error('stream stalled')));
		upstreamReq.on('error', () => {
			if (!res.headersSent) res.status(502).json({ error: 'stream unavailable' });
			else res.end();
		});
		upstreamReq.end();
	}

	try {
		await ensureToken();
		open();
	} catch (e) {
		if (!res.headersSent) {
			res.status(502).json({ error: e instanceof Error ? e.message : 'stream unavailable' });
		}
	}
});
