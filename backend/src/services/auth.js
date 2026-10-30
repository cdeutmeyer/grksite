import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import { db } from '../db.js';

const scryptAsync = promisify(scrypt);

const COOKIE = 'sid';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
const SCRYPT_KEYLEN = 64;

db.exec(`
	CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		email TEXT NOT NULL UNIQUE,
		password_hash TEXT NOT NULL,
		created_at TEXT NOT NULL DEFAULT (datetime('now'))
	) STRICT;

	CREATE TABLE IF NOT EXISTS sessions (
		token TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	) STRICT;
`);

const insertUserStmt = db.prepare(`
	INSERT INTO users (email, password_hash)
	VALUES (?, ?)
	RETURNING id, email
`);
const findUserByEmailStmt = db.prepare(
	'SELECT id, email, password_hash FROM users WHERE email = ?'
);
const findUserByIdStmt = db.prepare('SELECT id, email FROM users WHERE id = ?');
const insertSessionStmt = db.prepare(
	'INSERT INTO sessions (token, user_id) VALUES (?, ?)'
);
const findSessionStmt = db.prepare(
	'SELECT user_id FROM sessions WHERE token = ?'
);
const deleteSessionStmt = db.prepare('DELETE FROM sessions WHERE token = ?');

function parseCookies(header) {
	const out = {};
	if (!header) return out;
	for (const part of header.split(';')) {
		const idx = part.indexOf('=');
		if (idx === -1) continue;
		const key = part.slice(0, idx).trim();
		const value = part.slice(idx + 1).trim();
		if (!key) continue;
		try {
			out[key] = decodeURIComponent(value);
		} catch {
			out[key] = value;
		}
	}
	return out;
}

function cookieHeader(token, maxAge) {
	const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
	if (maxAge === 0) parts.push('Max-Age=0');
	else parts.push(`Max-Age=${maxAge}`);
	return parts.join('; ');
}

function publicUser(user) {
	return { id: user.id, email: user.email };
}

function asString(value) {
	return typeof value === 'string' ? value : '';
}

function normalizeEmail(value) {
	return asString(value).trim().toLowerCase();
}

function validEmail(email) {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function hashPassword(password) {
	const salt = randomBytes(16);
	const hash = await scryptAsync(password, salt, SCRYPT_KEYLEN);
	return `${salt.toString('hex')}:${Buffer.from(hash).toString('hex')}`;
}

async function verifyPassword(password, stored) {
	const [saltHex, hashHex] = stored.split(':');
	if (!saltHex || !hashHex) return false;
	const salt = Buffer.from(saltHex, 'hex');
	const expected = Buffer.from(hashHex, 'hex');
	const actual = Buffer.from(await scryptAsync(password, salt, SCRYPT_KEYLEN));
	if (actual.length !== expected.length) return false;
	return timingSafeEqual(actual, expected);
}

function sessionToken() {
	return randomBytes(32).toString('hex');
}

function readSessionUser(req) {
	const token = parseCookies(req.headers.cookie)[COOKIE];
	if (!token) return null;
	const session = findSessionStmt.get(token);
	if (!session) return null;
	const user = findUserByIdStmt.get(session.user_id);
	return user ? { user, token } : null;
}

export function currentUser(req) {
	const session = readSessionUser(req);
	return session ? publicUser(session.user) : null;
}

export function userFromCookie(cookieHeader) {
	const token = parseCookies(cookieHeader)[COOKIE];
	if (!token) return null;
	const session = findSessionStmt.get(token);
	if (!session) return null;
	const user = findUserByIdStmt.get(session.user_id);
	return user ? publicUser(user) : null;
}

export function requireUser(req, res) {
	const user = currentUser(req);
	if (!user) {
		res.status(401).json({ error: 'sign in required' });
		return null;
	}
	return user;
}

function startSession(res, userId) {
	const token = sessionToken();
	insertSessionStmt.run(token, userId);
	res.setHeader('Set-Cookie', cookieHeader(token, COOKIE_MAX_AGE));
}

export const authRouter = Router();

authRouter.get('/me', (req, res) => {
	const session = readSessionUser(req);
	res.json({ user: session ? publicUser(session.user) : null });
});

authRouter.post('/register', async (req, res) => {
	const email = normalizeEmail(req.body?.email);
	const password = asString(req.body?.password);

	if (!validEmail(email)) {
		res.status(400).json({ error: 'valid email is required' });
		return;
	}
	if (password.length < 6) {
		res.status(400).json({ error: 'password must be at least 6 characters' });
		return;
	}

	let user;
	try {
		user = insertUserStmt.get(email, await hashPassword(password));
	} catch (e) {
		if (String(e.message).includes('UNIQUE')) {
			res.status(409).json({ error: 'email already registered' });
			return;
		}
		throw e;
	}

	startSession(res, user.id);
	res.status(201).json({ user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
	const email = normalizeEmail(req.body?.email);
	const password = asString(req.body?.password);
	const user = findUserByEmailStmt.get(email);

	if (!user || !(await verifyPassword(password, user.password_hash))) {
		res.status(401).json({ error: 'invalid email or password' });
		return;
	}

	startSession(res, user.id);
	res.json({ user: publicUser(user) });
});

authRouter.post('/logout', (req, res) => {
	const token = parseCookies(req.headers.cookie)[COOKIE];
	if (token) deleteSessionStmt.run(token);
	res.setHeader('Set-Cookie', cookieHeader('', 0));
	res.status(204).end();
});
