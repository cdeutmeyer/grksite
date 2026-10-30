export const todoList = $state({
	items: [],
	loading: false,
	error: null
});

async function readError(res) {
	const data = await res.json().catch(() => ({}));
	return data.error || `HTTP ${res.status}`;
}

export function clearTodos() {
	todoList.items = [];
	todoList.loading = false;
	todoList.error = null;
}

export async function loadTodos() {
	if (todoList.items.length === 0) todoList.loading = true;
	todoList.error = null;

	try {
		const res = await fetch('/api/todos');
		if (!res.ok) throw new Error(await readError(res));
		todoList.items = await res.json();
	} catch (e) {
		todoList.items = [];
		todoList.error = e instanceof Error ? e.message : 'Request failed';
	} finally {
		todoList.loading = false;
	}
}

export async function createTodo({ title, notes, done = false }) {
	const res = await fetch('/api/todos', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ title, notes, done })
	});
	if (!res.ok) throw new Error(await readError(res));
	const todo = await res.json();
	todoList.items = [todo, ...todoList.items.filter((item) => item.id !== todo.id)].sort(
		(a, b) => Number(a.done) - Number(b.done) || b.id - a.id
	);
	return todo;
}

export async function updateTodo(id, patch) {
	const res = await fetch(`/api/todos/${id}`, {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(patch)
	});
	if (!res.ok) throw new Error(await readError(res));
	const todo = await res.json();
	todoList.items = todoList.items
		.map((item) => (item.id === todo.id ? todo : item))
		.sort((a, b) => Number(a.done) - Number(b.done) || b.id - a.id);
	return todo;
}

export async function deleteTodo(id) {
	const res = await fetch(`/api/todos/${id}`, { method: 'DELETE' });
	if (!res.ok && res.status !== 204) throw new Error(await readError(res));
	todoList.items = todoList.items.filter((item) => item.id !== id);
}
