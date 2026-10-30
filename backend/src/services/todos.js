import { Router } from 'express';
import { db } from '../db.js';
import { requireUser } from './auth.js';

db.exec(`
	CREATE TABLE IF NOT EXISTS todos (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id INTEGER NOT NULL,
		title TEXT NOT NULL,
		notes TEXT NOT NULL DEFAULT '',
		done INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		updated_at TEXT NOT NULL DEFAULT (datetime('now')),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
	) STRICT;

	CREATE INDEX IF NOT EXISTS todos_user_idx ON todos (user_id, done, id);
`);

const listStmt = db.prepare(`
	SELECT id, title, notes, done, created_at, updated_at
	FROM todos
	WHERE user_id = ?
	ORDER BY done ASC, id DESC
`);
const getStmt = db.prepare(`
	SELECT id, title, notes, done, created_at, updated_at
	FROM todos
	WHERE id = ? AND user_id = ?
`);
const insertStmt = db.prepare(`
	INSERT INTO todos (user_id, title, notes, done)
	VALUES (?, ?, ?, ?)
	RETURNING id
`);
const updateStmt = db.prepare(`
	UPDATE todos
	SET title = ?, notes = ?, done = ?, updated_at = datetime('now')
	WHERE id = ? AND user_id = ?
	RETURNING id
`);
const deleteStmt = db.prepare('DELETE FROM todos WHERE id = ? AND user_id = ? RETURNING id');

function asString(value, fallback = '') {
	return typeof value === 'string' ? value : fallback;
}

function asDone(value, fallback = 0) {
	if (value === undefined) return fallback;
	return value ? 1 : 0;
}

function parseId(value) {
	const id = Number(value);
	if (!Number.isInteger(id) || id < 1) return null;
	return id;
}

function toTodo(row) {
	if (!row) return null;
	return {
		id: row.id,
		title: row.title,
		notes: row.notes,
		done: Boolean(row.done),
		created_at: row.created_at,
		updated_at: row.updated_at
	};
}

export const todosRouter = Router();

todosRouter.get('/', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;
	res.json(listStmt.all(user.id).map(toTodo));
});

todosRouter.get('/:id', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const row = getStmt.get(id, user.id);
	if (!row) {
		res.status(404).json({ error: 'not found' });
		return;
	}

	res.json(toTodo(row));
});

todosRouter.post('/', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const title = asString(req.body?.title).trim();
	const notes = asString(req.body?.notes);
	const done = asDone(req.body?.done, 0);

	if (!title) {
		res.status(400).json({ error: 'title is required' });
		return;
	}

	const created = insertStmt.get(user.id, title, notes, done);
	res.status(201).json(toTodo(getStmt.get(created.id, user.id)));
});

todosRouter.patch('/:id', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const current = getStmt.get(id, user.id);
	if (!current) {
		res.status(404).json({ error: 'not found' });
		return;
	}

	const title = req.body?.title === undefined ? current.title : asString(req.body.title).trim();
	const notes = req.body?.notes === undefined ? current.notes : asString(req.body.notes);
	const done = req.body?.done === undefined ? current.done : asDone(req.body.done);

	if (!title) {
		res.status(400).json({ error: 'title is required' });
		return;
	}

	updateStmt.run(title, notes, done, id, user.id);
	res.json(toTodo(getStmt.get(id, user.id)));
});

todosRouter.delete('/:id', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const removed = deleteStmt.get(id, user.id);
	if (!removed) {
		res.status(404).json({ error: 'not found' });
		return;
	}

	res.status(204).end();
});
