import { Router } from 'express';
import { db } from '../db.js';
import { currentUser, requireUser } from './auth.js';

const existingCols = db.prepare('PRAGMA table_info(notes)').all();
if (existingCols.length && !existingCols.some((col) => col.name === 'title')) {
	db.exec('DROP TABLE notes');
}

db.exec(`
	CREATE TABLE IF NOT EXISTS notes (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		title TEXT NOT NULL,
		category TEXT NOT NULL DEFAULT '',
		content TEXT NOT NULL DEFAULT '',
		user_id INTEGER,
		private INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL DEFAULT (datetime('now')),
		updated_at TEXT NOT NULL DEFAULT (datetime('now')),
		FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
	) STRICT;
`);

const colNames = new Set(
	db.prepare('PRAGMA table_info(notes)').all().map((col) => col.name)
);
if (!colNames.has('user_id')) {
	db.exec('ALTER TABLE notes ADD COLUMN user_id INTEGER REFERENCES users(id)');
}
if (!colNames.has('private')) {
	db.exec('ALTER TABLE notes ADD COLUMN private INTEGER NOT NULL DEFAULT 0');
}

const listSelect = `
	SELECT
		notes.id, notes.title, notes.category, notes.private, notes.user_id,
		notes.created_at, notes.updated_at,
		users.email AS user_email
	FROM notes
	LEFT JOIN users ON users.id = notes.user_id
`;
const listNotesStmt = db.prepare(`
	${listSelect}
	WHERE notes.private = 0 OR notes.user_id = ?
	ORDER BY notes.category COLLATE NOCASE ASC, notes.title COLLATE NOCASE ASC, notes.id ASC
`);
const searchNotesStmt = db.prepare(`
	${listSelect}
	WHERE (notes.private = 0 OR notes.user_id = ?)
		AND (
			instr(lower(notes.title), lower(?))
			OR instr(lower(notes.category), lower(?))
			OR instr(lower(notes.content), lower(?))
		)
	ORDER BY notes.category COLLATE NOCASE ASC, notes.title COLLATE NOCASE ASC, notes.id ASC
`);
const getNoteStmt = db.prepare(`
	SELECT
		notes.id, notes.title, notes.category, notes.content, notes.private, notes.user_id,
		notes.created_at, notes.updated_at,
		users.email AS user_email
	FROM notes
	LEFT JOIN users ON users.id = notes.user_id
	WHERE notes.id = ?
`);
const insertNoteStmt = db.prepare(`
	INSERT INTO notes (title, category, content, user_id, private)
	VALUES (?, ?, ?, ?, ?)
	RETURNING id
`);
const updateNoteStmt = db.prepare(`
	UPDATE notes
	SET title = ?, category = ?, content = ?, private = ?, updated_at = datetime('now')
	WHERE id = ?
	RETURNING id
`);
const deleteNoteStmt = db.prepare('DELETE FROM notes WHERE id = ? RETURNING id');

function asString(value, fallback = '') {
	return typeof value === 'string' ? value : fallback;
}

function asPrivate(value, fallback = 0) {
	if (value === undefined) return fallback;
	return value ? 1 : 0;
}

function parseId(value) {
	const id = Number(value);
	if (!Number.isInteger(id) || id < 1) return null;
	return id;
}

function toNote(row) {
	if (!row) return null;
	const note = {
		id: row.id,
		title: row.title,
		category: row.category,
		private: Boolean(row.private),
		user: row.user_id ? { id: row.user_id, email: row.user_email } : null,
		created_at: row.created_at,
		updated_at: row.updated_at
	};
	if ('content' in row) note.content = row.content;
	return note;
}

function canView(row, user) {
	if (!row) return false;
	if (!row.private) return true;
	return Boolean(user && row.user_id === user.id);
}

function canEdit(row, user) {
	return Boolean(user && row?.user_id && row.user_id === user.id);
}

export const notesRouter = Router();

notesRouter.get('/', (req, res) => {
	const user = currentUser(req);
	const viewerId = user?.id ?? null;
	const q = asString(req.query?.q).trim();
	const rows = q
		? searchNotesStmt.all(viewerId, q, q, q)
		: listNotesStmt.all(viewerId);
	res.json(rows.map((row) => toNote(row)));
});

notesRouter.get('/:id', (req, res) => {
	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const row = getNoteStmt.get(id);
	if (!canView(row, currentUser(req))) {
		res.status(404).json({ error: 'not found' });
		return;
	}

	res.json(toNote(row));
});

notesRouter.post('/', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const title = asString(req.body?.title).trim();
	const category = asString(req.body?.category).trim();
	const content = asString(req.body?.content);
	const isPrivate = asPrivate(req.body?.private, 0);

	if (!title) {
		res.status(400).json({ error: 'title is required' });
		return;
	}

	const created = insertNoteStmt.get(title, category, content, user.id, isPrivate);
	res.status(201).json(toNote(getNoteStmt.get(created.id)));
});

notesRouter.patch('/:id', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const current = getNoteStmt.get(id);
	if (!canView(current, user)) {
		res.status(404).json({ error: 'not found' });
		return;
	}
	if (!canEdit(current, user)) {
		res.status(403).json({ error: 'not the author' });
		return;
	}

	const title =
		req.body?.title === undefined ? current.title : asString(req.body.title).trim();
	const category =
		req.body?.category === undefined
			? current.category
			: asString(req.body.category).trim();
	const content =
		req.body?.content === undefined ? current.content : asString(req.body.content);
	const isPrivate =
		req.body?.private === undefined ? current.private : asPrivate(req.body.private);

	if (!title) {
		res.status(400).json({ error: 'title is required' });
		return;
	}

	updateNoteStmt.run(title, category, content, isPrivate, id);
	res.json(toNote(getNoteStmt.get(id)));
});

notesRouter.delete('/:id', (req, res) => {
	const user = requireUser(req, res);
	if (!user) return;

	const id = parseId(req.params.id);
	if (!id) {
		res.status(400).json({ error: 'invalid id' });
		return;
	}

	const current = getNoteStmt.get(id);
	if (!canView(current, user)) {
		res.status(404).json({ error: 'not found' });
		return;
	}
	if (!canEdit(current, user)) {
		res.status(403).json({ error: 'not the author' });
		return;
	}

	deleteNoteStmt.run(id);
	res.status(204).end();
});
