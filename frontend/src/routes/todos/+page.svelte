<script>
	import { auth } from '$lib/auth.svelte.js';
	import {
		todoList,
		clearTodos,
		loadTodos,
		createTodo,
		updateTodo,
		deleteTodo
	} from '$lib/todos.svelte.js';

	let selectedId = $state(null);
	let creating = $state(false);
	let title = $state('');
	let notes = $state('');
	let done = $state(false);
	let savedTitle = $state('');
	let savedNotes = $state('');
	let formError = $state('');
	let saving = $state(false);
	let saveState = $state('');
	let confirmDelete = $state(false);
	let loadedFor = null;

	const selected = $derived(todoList.items.find((item) => item.id === selectedId) ?? null);
	const dirty = $derived(title !== savedTitle || notes !== savedNotes);
	const showEditor = $derived(creating || selected != null);

	function selectTodo(item) {
		creating = false;
		confirmDelete = false;
		formError = '';
		saveState = '';
		selectedId = item.id;
		title = item.title;
		notes = item.notes;
		done = item.done;
		savedTitle = item.title;
		savedNotes = item.notes;
	}

	function startNew() {
		creating = true;
		confirmDelete = false;
		formError = '';
		saveState = '';
		selectedId = null;
		title = '';
		notes = '';
		done = false;
		savedTitle = '';
		savedNotes = '';
	}

	async function onSave(event) {
		event.preventDefault();
		const nextTitle = title.trim();
		if (!nextTitle || saving || (!creating && !dirty)) return;

		saving = true;
		formError = '';
		saveState = '';

		try {
			if (creating) {
				const todo = await createTodo({ title: nextTitle, notes, done });
				selectTodo(todo);
				saveState = 'saved';
			} else if (selected) {
				const todo = await updateTodo(selected.id, { title: nextTitle, notes });
				selectTodo(todo);
				saveState = 'saved';
			}
		} catch (e) {
			formError = e instanceof Error ? e.message : 'Request failed';
		} finally {
			saving = false;
		}
	}

	async function onToggle(item, event) {
		const input = event.currentTarget;
		const next = input.checked;
		formError = '';
		try {
			const todo = await updateTodo(item.id, { done: next });
			if (selectedId === todo.id) done = todo.done;
		} catch (e) {
			input.checked = item.done;
			formError = e instanceof Error ? e.message : 'Request failed';
		}
	}

	async function onDoneChange(event) {
		const next = event.currentTarget.checked;
		done = next;
		if (!selected) return;
		try {
			const todo = await updateTodo(selected.id, { done: next });
			done = todo.done;
		} catch (e) {
			done = selected.done;
			formError = e instanceof Error ? e.message : 'Request failed';
		}
	}

	async function onDelete() {
		if (!selected || saving) return;
		saving = true;
		formError = '';
		try {
			await deleteTodo(selected.id);
			selectedId = null;
			creating = false;
			confirmDelete = false;
			title = '';
			notes = '';
			savedTitle = '';
			savedNotes = '';
		} catch (e) {
			formError = e instanceof Error ? e.message : 'Request failed';
		} finally {
			saving = false;
		}
	}

	$effect(() => {
		if (auth.loading) return;
		const id = auth.user?.id ?? null;
		if (id === loadedFor) return;
		loadedFor = id;
		selectedId = null;
		creating = false;
		confirmDelete = false;
		title = '';
		notes = '';
		done = false;
		savedTitle = '';
		savedNotes = '';
		formError = '';
		saveState = '';
		if (!id) {
			clearTodos();
			return;
		}
		loadTodos();
	});
</script>

<div class="todos-shell d-flex flex-column flex-lg-row">
	<aside class="todo-list border-end d-flex flex-column">
		<div class="px-3 py-2 border-bottom flex-shrink-0">
			<button
				class="btn btn-sm btn-primary"
				type="button"
				onclick={startNew}
				disabled={!auth.user}
			>
				Add
			</button>
		</div>

		{#if auth.loading || (auth.user && todoList.loading)}
			<p class="text-secondary px-3 mb-0">Loading todos…</p>
		{:else if todoList.error}
			<div class="alert alert-danger mx-2 mb-0" role="alert">{todoList.error}</div>
		{:else if auth.user && todoList.items.length === 0}
			<p class="text-secondary px-3 mb-0">No todos yet.</p>
		{:else}
			<ul class="list-unstyled mb-0">
				{#each todoList.items as item (item.id)}
					<li class="todo-row" class:active={selectedId === item.id && !creating}>
						<input
							class="form-check-input flex-shrink-0"
							type="checkbox"
							checked={item.done}
							aria-label={item.done ? `Mark "${item.title}" not done` : `Mark "${item.title}" done`}
							onchange={(event) => onToggle(item, event)}
						/>
						<button class="todo-open" type="button" onclick={() => selectTodo(item)}>
							<span class="todo-title" class:done={item.done}>{item.title}</span>
							{#if item.notes.trim()}
								<span class="todo-notes">{item.notes}</span>
							{/if}
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</aside>

	<div class="todo-editor d-flex flex-column flex-grow-1">
		{#if auth.loading}
			<p class="text-secondary p-3 mb-0">Loading todos…</p>
		{:else if !auth.user}
			<div class="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-secondary">
				<p class="mb-0">Sign in to see your todos.</p>
			</div>
		{:else if !showEditor}
			<div class="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-secondary">
				<p class="mb-0">Select a todo, or click Add.</p>
			</div>
		{:else}
			<form class="todo-form" onsubmit={onSave}>
				<div class="d-flex flex-wrap align-items-center gap-2 mb-3">
					<div class="form-check mb-0">
						<input
							class="form-check-input"
							id="todo-done"
							type="checkbox"
							checked={done}
							onchange={onDoneChange}
							disabled={saving}
						/>
						<label class="form-check-label" for="todo-done">Done</label>
					</div>
					<span class="ms-auto small text-secondary">
						{#if saving}
							Saving…
						{:else if saveState === 'saved'}
							Saved
						{/if}
					</span>
				</div>

				<label class="form-label" for="todo-title">Title</label>
				<input
					id="todo-title"
					class="form-control mb-3"
					type="text"
					placeholder="Title"
					bind:value={title}
					disabled={saving}
					required
				/>

				<label class="form-label" for="todo-notes">Notes</label>
				<textarea
					id="todo-notes"
					class="form-control todo-notes-field mb-3"
					placeholder="Notes"
					bind:value={notes}
					disabled={saving}
				></textarea>

				{#if formError}
					<div class="alert alert-danger" role="alert">{formError}</div>
				{/if}

				<div class="d-flex flex-wrap gap-2">
					<button
						class="btn btn-primary"
						type="submit"
						disabled={saving || !title.trim() || (!creating && !dirty)}
					>
						Save
					</button>
					{#if selected}
						{#if confirmDelete}
							<button class="btn btn-danger" type="button" onclick={onDelete} disabled={saving}>
								Confirm delete
							</button>
							<button
								class="btn btn-secondary"
								type="button"
								onclick={() => (confirmDelete = false)}
								disabled={saving}
							>
								Cancel
							</button>
						{:else}
							<button
								class="btn btn-outline-danger"
								type="button"
								onclick={() => (confirmDelete = true)}
								disabled={saving}
							>
								Delete
							</button>
						{/if}
					{/if}
				</div>
			</form>
		{/if}
	</div>
</div>

<style>
	.todos-shell {
		height: calc(100vh - 3.25rem);
		min-height: 0;
		overflow: hidden;
	}

	.todo-list {
		width: 100%;
		flex: 0 0 auto;
		max-height: 40vh;
		min-height: 0;
		overflow: auto;
		background: #1b1b1b;
	}

	.todo-row {
		display: flex;
		align-items: flex-start;
		gap: 0.6rem;
		padding: 0.55rem 0.9rem;
	}

	.todo-row.active {
		background: #375a7f;
		color: #fff;
	}

	.todo-row .form-check-input {
		margin-top: 0.35rem;
	}

	.todo-open {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.15rem;
		min-width: 0;
		flex: 1 1 auto;
		padding: 0;
		border: 0;
		background: transparent;
		color: inherit;
		text-align: left;
	}

	.todo-title {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.todo-title.done {
		text-decoration: line-through;
		opacity: 0.7;
	}

	.todo-notes {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.8rem;
		opacity: 0.75;
	}

	.todo-editor {
		min-width: 0;
		min-height: 0;
		overflow: auto;
	}

	.todo-form {
		display: flex;
		flex-direction: column;
		min-height: 100%;
		padding: 1rem 1.25rem 1.25rem;
	}

	.todo-notes-field {
		flex: 1 1 auto;
		min-height: 10rem;
		resize: none;
	}

	@media (min-width: 992px) {
		.todo-list {
			width: 20rem;
			flex: 0 0 20rem;
			max-height: none;
		}
	}
</style>
