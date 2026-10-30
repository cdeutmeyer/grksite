import { Router } from 'express';
import { db } from '../db.js';
import { currentUser, requireUser } from './auth.js';

const SEED = [
	{
		label: 'Home',
		path: '/',
		icon: 'house',
		allowed: [],
		children: []
	},
	{
		label: 'Notes',
		path: '/notes',
		icon: 'journal-text',
		allowed: [],
		children: []
	}
];

db.exec(`
	CREATE TABLE IF NOT EXISTS menu_doc (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		body TEXT NOT NULL,
		updated_at TEXT NOT NULL DEFAULT (datetime('now'))
	) STRICT;
`);

const getStmt = db.prepare('SELECT body FROM menu_doc WHERE id = 1');
const insertStmt = db.prepare('INSERT INTO menu_doc (id, body) VALUES (1, ?)');
const updateStmt = db.prepare(
	"UPDATE menu_doc SET body = ?, updated_at = datetime('now') WHERE id = 1"
);

function readBody() {
	const row = getStmt.get();
	if (row) return row.body;
	const body = JSON.stringify(SEED, null, '\t');
	insertStmt.run(body);
	return body;
}

function readMenu() {
	return JSON.parse(readBody());
}

function normalizeEmail(value) {
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function allowedEmails(item) {
	if (!Array.isArray(item?.allowed)) return [];
	return item.allowed.map(normalizeEmail).filter(Boolean);
}

function canSee(item, email) {
	const allowed = allowedEmails(item);
	if (allowed.length === 0) return true;
	return Boolean(email && allowed.includes(email));
}

function visibleTree(nodes, email) {
	if (!Array.isArray(nodes)) return [];
	const out = [];
	for (const item of nodes) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		if (!canSee(item, email)) continue;
		out.push({
			label: typeof item.label === 'string' ? item.label : '',
			path: item.path == null ? null : String(item.path),
			icon: typeof item.icon === 'string' ? item.icon : '',
			children: visibleTree(item.children, email)
		});
	}
	return out;
}

function validateNode(node, path) {
	if (!node || typeof node !== 'object' || Array.isArray(node)) {
		throw new Error(`${path} must be an object`);
	}
	if (typeof node.label !== 'string' || !node.label.trim()) {
		throw new Error(`${path}.label is required`);
	}
	if (node.path != null && typeof node.path !== 'string') {
		throw new Error(`${path}.path must be a string`);
	}
	if (node.icon != null && typeof node.icon !== 'string') {
		throw new Error(`${path}.icon must be a string`);
	}
	if (node.allowed == null) node.allowed = [];
	if (!Array.isArray(node.allowed) || node.allowed.some((email) => typeof email !== 'string')) {
		throw new Error(`${path}.allowed must be an array of email addresses`);
	}
	node.allowed = node.allowed.map(normalizeEmail).filter(Boolean);
	if (!Array.isArray(node.children)) {
		throw new Error(`${path}.children must be an array`);
	}
	node.children.forEach((child, index) => validateNode(child, `${path}.children[${index}]`));
}

export function parseMenuText(text) {
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error('menu must be valid JSON');
	}
	if (!Array.isArray(data)) throw new Error('menu must be a JSON array');
	data.forEach((item, index) => validateNode(item, `[${index}]`));
	return data;
}

function saveMenu(data) {
	const pretty = `${JSON.stringify(data, null, '\t')}\n`;
	updateStmt.run(pretty);
	return pretty;
}

const EDITOR_ITEM = {
	label: 'Menu',
	path: '/menu',
	icon: 'list',
	allowed: [],
	children: []
};

const CAMERAS_ITEM = {
	label: 'Cameras',
	path: '/cameras',
	icon: 'camera-video',
	allowed: ['chad.deutmeyer@gmail.com'],
	children: []
};

function hasPath(nodes, target) {
	if (!Array.isArray(nodes)) return false;
	for (const item of nodes) {
		if (item?.path === target) return true;
		if (hasPath(item?.children, target)) return true;
	}
	return false;
}

function ensureEditorItem() {
	let data;
	try {
		data = JSON.parse(readBody());
	} catch {
		return;
	}
	if (!Array.isArray(data) || hasPath(data, '/menu')) return;
	data.push(structuredClone(EDITOR_ITEM));
	saveMenu(data);
}

const RETIRED_GAME_PATHS = new Set(['/game', '/shooter']);

function withoutRetiredPaths(nodes, state) {
	if (!Array.isArray(nodes)) return nodes;
	const out = [];
	for (const item of nodes) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			out.push(item);
			continue;
		}
		if (RETIRED_GAME_PATHS.has(item.path)) {
			state.removed = true;
			continue;
		}
		const children = withoutRetiredPaths(item.children, state);
		out.push(children === item.children ? item : { ...item, children });
	}
	return out;
}

function dropGameItem() {
	let data;
	try {
		data = JSON.parse(readBody());
	} catch {
		return;
	}
	if (!Array.isArray(data)) return;
	const state = { removed: false };
	const next = withoutRetiredPaths(data, state);
	if (!state.removed) return;
	saveMenu(next);
}

function ensureCamerasItem() {
	let data;
	try {
		data = JSON.parse(readBody());
	} catch {
		return;
	}
	if (!Array.isArray(data) || hasPath(data, '/cameras')) return;
	data.push(structuredClone(CAMERAS_ITEM));
	saveMenu(data);
}

ensureEditorItem();
ensureCamerasItem();
dropGameItem();

export const menuRouter = Router();

menuRouter.get('/source', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;
	res.json({ text: readBody() });
});

menuRouter.put('/source', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	if (typeof req.body?.text !== 'string') {
		res.status(400).json({ error: 'text is required' });
		return;
	}

	try {
		const text = saveMenu(parseMenuText(req.body.text));
		res.json({ text });
	} catch (e) {
		res.status(400).json({ error: e instanceof Error ? e.message : 'invalid menu' });
	}
});

const TODOS_ITEM = {
	label: 'TODOs',
	path: '/todos',
	icon: 'check2-square',
	children: []
};

const ROBOT_ITEM = {
	label: 'Robot',
	path: '/robot',
	icon: 'robot',
	children: []
};

function omitPath(nodes, target) {
	if (!Array.isArray(nodes)) return [];
	const out = [];
	for (const item of nodes) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
		if (item.path === target) continue;
		out.push({
			...item,
			children: omitPath(item.children, target)
		});
	}
	return out;
}

menuRouter.get('/', (req, res) => {
	const user = currentUser(req);
	try {
		let items = omitPath(visibleTree(readMenu(), user?.email ?? null), '/todos');
		items = omitPath(items, '/robot');
		if (user) {
			items.push(structuredClone(TODOS_ITEM));
			items.push(structuredClone(ROBOT_ITEM));
		}
		res.json(items);
	} catch {
		res.status(500).json({ error: 'menu document is invalid' });
	}
});
