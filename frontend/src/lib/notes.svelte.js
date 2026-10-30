export const notesList = $state({
	items: [],
	loading: false,
	error: null,
	query: ''
});

export function notesTree(items = notesList.items) {
	const groups = new Map();

	for (const note of items) {
		const category = note.category?.trim() || 'Uncategorized';
		if (!groups.has(category)) groups.set(category, []);
		groups.get(category).push(note);
	}

	return [...groups.keys()]
		.sort((a, b) => a.localeCompare(b))
		.map((category) => ({
			label: category,
			path: null,
			icon: 'folder',
			children: groups
				.get(category)
				.slice()
				.sort((a, b) => a.title.localeCompare(b.title))
				.map((note) => ({
					label: note.title,
					path: `/notes/${note.id}`,
					icon: note.private ? 'lock' : 'journal-text',
					children: []
				}))
		}));
}

export function noteCategories(items = notesList.items) {
	return [
		...new Set(items.map((note) => note.category?.trim()).filter(Boolean))
	].sort((a, b) => a.localeCompare(b));
}

async function readError(res) {
	const data = await res.json().catch(() => ({}));
	return data.error || `HTTP ${res.status}`;
}

export async function loadNotes(query = notesList.query) {
	notesList.query = query;
	if (notesList.items.length === 0) notesList.loading = true;
	notesList.error = null;

	try {
		const q = query.trim();
		const url = q ? `/api/notes?q=${encodeURIComponent(q)}` : '/api/notes';
		const res = await fetch(url);
		if (!res.ok) throw new Error(await readError(res));
		notesList.items = await res.json();
	} catch (e) {
		notesList.items = [];
		notesList.error = e instanceof Error ? e.message : 'Request failed';
	} finally {
		notesList.loading = false;
	}
}

export async function fetchNote(id) {
	const res = await fetch(`/api/notes/${id}`);
	if (!res.ok) throw new Error(await readError(res));
	return res.json();
}

export async function createNote({ title, category, private: isPrivate = false }) {
	const res = await fetch('/api/notes', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ title, category, private: isPrivate })
	});
	if (!res.ok) throw new Error(await readError(res));
	const note = await res.json();
	await loadNotes();
	return note;
}

export async function updateNote(id, patch) {
	const res = await fetch(`/api/notes/${id}`, {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(patch)
	});
	if (!res.ok) throw new Error(await readError(res));
	const note = await res.json();
	notesList.items = notesList.items.map((item) =>
		item.id === note.id
			? {
					id: note.id,
					title: note.title,
					category: note.category,
					private: note.private,
					user: note.user,
					created_at: note.created_at,
					updated_at: note.updated_at
				}
			: item
	);
	return note;
}

export async function deleteNote(id) {
	const res = await fetch(`/api/notes/${id}`, { method: 'DELETE' });
	if (!res.ok && res.status !== 204) throw new Error(await readError(res));
	notesList.items = notesList.items.filter((item) => item.id !== id);
}
