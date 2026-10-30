<script>
	import { page } from '$app/state';
	import QuillEditor from '$lib/QuillEditor.svelte';
	import { auth } from '$lib/auth.svelte.js';
	import { fetchNote } from '$lib/notes.svelte.js';
	import {
		notesEditor,
		canEditNote,
		setEditorNote,
		clearEditor,
		onContentChange
	} from '$lib/notesEditor.svelte.js';

	const noteId = $derived(Number(page.params.id));
	const canEdit = $derived(canEditNote(auth.user, notesEditor.note));

	$effect(() => {
		if (auth.loading) return;

		const id = noteId;
		auth.user;

		if (!Number.isInteger(id) || id < 1) {
			notesEditor.loading = false;
			notesEditor.error = 'invalid id';
			notesEditor.note = null;
			return;
		}

		let cancelled = false;
		notesEditor.loading = true;
		notesEditor.error = null;
		notesEditor.note = null;
		notesEditor.dirty = false;
		notesEditor.saveState = '';

		fetchNote(id)
			.then((data) => {
				if (cancelled) return;
				setEditorNote(data);
			})
			.catch((e) => {
				if (cancelled) return;
				clearEditor();
				notesEditor.error = e instanceof Error ? e.message : 'Request failed';
			});

		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		return () => {
			clearEditor();
		};
	});
</script>

<div class="d-flex flex-column h-100" style="min-height:0;overflow:hidden">
	{#if auth.loading || notesEditor.loading}
		<p class="text-secondary p-3 mb-0">Loading note…</p>
	{:else if !notesEditor.note}
		<div class="p-3">
			<div class="alert alert-danger mb-0" role="alert">{notesEditor.error || 'Note not found.'}</div>
		</div>
	{:else}
		{#key `${notesEditor.note.id}-${canEdit}`}
			<QuillEditor
				html={notesEditor.content}
				readOnly={!canEdit}
				onChange={onContentChange}
			/>
		{/key}
	{/if}
</div>
