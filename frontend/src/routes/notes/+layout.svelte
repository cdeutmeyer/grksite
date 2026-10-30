<script>
	import { goto } from '$app/navigation';
	import MenuTree from '$lib/MenuTree.svelte';
	import { auth } from '$lib/auth.svelte.js';
	import {
		notesList,
		notesTree,
		noteCategories,
		loadNotes,
		createNote,
		updateNote,
		deleteNote
	} from '$lib/notes.svelte.js';
	import { notesEditor, canEditNote } from '$lib/notesEditor.svelte.js';

	let { children } = $props();

	let query = $state('');
	let modal = $state(null);
	let formTitle = $state('');
	let formCategory = $state('');
	let formPrivate = $state(false);
	let formError = $state('');
	let formSaving = $state(false);
	let deleteTitle = $state('');

	const tree = $derived(notesTree(notesList.items));
	const categories = $derived(noteCategories(notesList.items));
	const canCreate = $derived(Boolean(auth.user));
	const canEdit = $derived(canEditNote(auth.user, notesEditor.note));

	function openAdd() {
		if (!canCreate) return;
		formTitle = '';
		formCategory = '';
		formPrivate = false;
		formError = '';
		modal = 'add';
	}

	function openEdit() {
		if (!canEdit || !notesEditor.note) return;
		formTitle = notesEditor.note.title;
		formCategory = notesEditor.note.category;
		formPrivate = notesEditor.note.private;
		formError = '';
		modal = 'edit';
	}

	function closeModal() {
		if (formSaving) return;
		modal = null;
		formError = '';
	}

	async function onModalSubmit(event) {
		event.preventDefault();
		const nextTitle = formTitle.trim();
		if (!nextTitle || formSaving) return;

		formSaving = true;
		formError = '';

		try {
			if (modal === 'add') {
				const note = await createNote({
					title: nextTitle,
					category: formCategory.trim(),
					private: formPrivate
				});
				modal = null;
				await goto(`/notes/${note.id}`);
			} else if (modal === 'edit' && notesEditor.note) {
				const updated = await updateNote(notesEditor.note.id, {
					title: nextTitle,
					category: formCategory.trim(),
					private: formPrivate
				});
				const content = notesEditor.content;
				const dirty = notesEditor.dirty;
				notesEditor.note = { ...updated, content };
				notesEditor.content = content;
				notesEditor.dirty = dirty;
				modal = null;
			}
		} catch (e) {
			formError = e instanceof Error ? e.message : 'Request failed';
		} finally {
			formSaving = false;
		}
	}

	async function onSave() {
		if (!canEdit || !notesEditor.note || !notesEditor.dirty) return;
		notesEditor.saveState = 'saving';
		notesEditor.error = null;

		try {
			const updated = await updateNote(notesEditor.note.id, {
				content: notesEditor.content
			});
			notesEditor.note = { ...updated, content: notesEditor.content };
			notesEditor.dirty = false;
			notesEditor.saveState = 'saved';
		} catch (e) {
			notesEditor.error = e instanceof Error ? e.message : 'Request failed';
			notesEditor.saveState = 'error';
		}
	}

	function openDelete() {
		if (!canEdit || !notesEditor.note) return;
		deleteTitle = notesEditor.note.title;
		formError = '';
		modal = 'delete';
	}

	async function confirmDelete() {
		if (!canEdit || !notesEditor.note || formSaving) return;

		formSaving = true;
		formError = '';

		try {
			await deleteNote(notesEditor.note.id);
			modal = null;
			await goto('/notes');
		} catch (e) {
			formError = e instanceof Error ? e.message : 'Request failed';
		} finally {
			formSaving = false;
		}
	}

	$effect(() => {
		if (auth.loading) return;
		auth.user;
		const q = query;
		const timer = setTimeout(() => loadNotes(q), 150);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		if (!modal) return;
		function onKey(event) {
			if (event.key === 'Escape') closeModal();
		}
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
</script>

<div class="notes-shell d-flex align-items-stretch">
	<aside class="notes-tree d-flex flex-column border-end">
		<div class="px-3 py-2 border-bottom flex-shrink-0">
			<input
				class="form-control form-control-sm"
				type="search"
				placeholder="Search notes"
				bind:value={query}
			/>
		</div>

		{#if notesList.error}
			<div class="alert alert-danger mx-2 mt-2 flex-shrink-0" role="alert">{notesList.error}</div>
		{/if}

		<div class="notes-tree-scroll">
			{#if notesList.loading}
				<p class="text-secondary px-3">Loading notes…</p>
			{:else if tree.length === 0}
				<p class="text-secondary px-3 mb-0">
					{query.trim() ? 'No matching notes.' : 'No notes yet.'}
				</p>
			{:else}
				<MenuTree items={tree} label="Notes" />
			{/if}
		</div>
	</aside>

	<div class="notes-main d-flex flex-column flex-grow-1">
		<div
			class="d-flex flex-wrap align-items-center gap-2 px-3 py-2 border-bottom flex-shrink-0"
			style="background:#1b1b1b"
		>
			<button
				class="btn btn-sm btn-primary"
				type="button"
				onclick={openAdd}
				disabled={!canCreate}
			>
				Add
			</button>
			<button
				class="btn btn-sm btn-secondary"
				type="button"
				onclick={openEdit}
				disabled={!canEdit}
			>
				Edit
			</button>
			<button
				class="btn btn-sm btn-outline-danger"
				type="button"
				onclick={openDelete}
				disabled={!canEdit}
			>
				Delete
			</button>
			<span class="ms-auto small text-secondary" style="min-width:4.5rem">
				{#if notesEditor.saveState === 'saving'}
					Saving…
				{:else if notesEditor.saveState === 'saved'}
					Saved
				{/if}
			</span>
			<button
				class="btn btn-sm btn-primary"
				type="button"
				onclick={onSave}
				disabled={!canEdit || !notesEditor.dirty}
			>
				Save
			</button>
		</div>

		{#if notesEditor.error}
			<div class="alert alert-danger mx-3 mt-2 mb-0 flex-shrink-0" role="alert">{notesEditor.error}</div>
		{/if}

		<div class="notes-body">
			{@render children()}
		</div>
	</div>
</div>

<style>
	.notes-shell {
		height: calc(100vh - 3.25rem);
		min-height: 0;
		overflow: hidden;
	}

	.notes-tree {
		width: calc(16rem + 50px);
		flex: 0 0 calc(16rem + 50px);
		min-height: 0;
		overflow: hidden;
		background: #1b1b1b;
	}

	.notes-tree-scroll {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
	}

	.notes-main {
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}

	.notes-body {
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
	}

	.notes-body > :global(*) {
		flex: 1 1 auto;
		min-height: 0;
		min-width: 0;
	}
</style>

{#if modal}
	<div class="modal-backdrop show" onclick={closeModal}></div>
	<div class="modal show d-block" tabindex="-1" role="dialog" aria-modal="true">
		<div class="modal-dialog">
			{#if modal === 'delete'}
				<div class="modal-content">
					<div class="modal-header">
						<h2 class="modal-title h5">Delete note</h2>
						<button type="button" class="btn-close" aria-label="Close" onclick={closeModal}></button>
					</div>
					<div class="modal-body">
						<p class="mb-0">
							Delete <strong>{deleteTitle}</strong>? This cannot be undone.
						</p>
						{#if formError}
							<div class="alert alert-danger mt-3 mb-0" role="alert">{formError}</div>
						{/if}
					</div>
					<div class="modal-footer">
						<button class="btn btn-secondary" type="button" onclick={closeModal} disabled={formSaving}>
							Cancel
						</button>
						<button class="btn btn-danger" type="button" onclick={confirmDelete} disabled={formSaving}>
							Delete
						</button>
					</div>
				</div>
			{:else}
				<form class="modal-content" onsubmit={onModalSubmit}>
					<div class="modal-header">
						<h2 class="modal-title h5">{modal === 'add' ? 'Add note' : 'Edit note'}</h2>
						<button type="button" class="btn-close" aria-label="Close" onclick={closeModal}></button>
					</div>
					<div class="modal-body">
						<label class="form-label" for="note-form-title">Title</label>
						<input
							id="note-form-title"
							class="form-control mb-3"
							type="text"
							placeholder="Title"
							bind:value={formTitle}
							disabled={formSaving}
							autofocus
							required
						/>
						<label class="form-label" for="note-form-category">Category</label>
						<input
							id="note-form-category"
							class="form-control mb-3"
							type="text"
							list="note-form-categories"
							placeholder="Category"
							bind:value={formCategory}
							disabled={formSaving}
						/>
						<datalist id="note-form-categories">
							{#each categories as name}
								<option value={name}></option>
							{/each}
						</datalist>
						<div class="form-check">
							<input
								class="form-check-input"
								id="note-form-private"
								type="checkbox"
								bind:checked={formPrivate}
								disabled={formSaving}
							/>
							<label class="form-check-label" for="note-form-private">Private</label>
						</div>
						{#if formError}
							<div class="alert alert-danger mt-3 mb-0" role="alert">{formError}</div>
						{/if}
					</div>
					<div class="modal-footer">
						<button class="btn btn-secondary" type="button" onclick={closeModal} disabled={formSaving}>
							Cancel
						</button>
						<button class="btn btn-primary" type="submit" disabled={formSaving || !formTitle.trim()}>
							{modal === 'add' ? 'Add' : 'Save'}
						</button>
					</div>
				</form>
			{/if}
		</div>
	</div>
{/if}

