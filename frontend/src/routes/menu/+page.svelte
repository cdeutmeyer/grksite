<script>
	import CodeMirror from '$lib/CodeMirror.svelte';
	import { auth } from '$lib/auth.svelte.js';
	import { loadMainMenu } from '$lib/menu.svelte.js';

	let text = $state('');
	let draft = $state('');
	let loading = $state(false);
	let saving = $state(false);
	let error = $state('');
	let saveState = $state('');
	let dirty = $state(false);
	let editorKey = $state(0);
	let loadedFor = null;

	async function readError(res) {
		const data = await res.json().catch(() => ({}));
		return data.error || `HTTP ${res.status}`;
	}

	async function loadSource() {
		loading = true;
		error = '';
		saveState = '';

		try {
			const res = await fetch('/api/menu/source');
			if (!res.ok) throw new Error(await readError(res));
			const data = await res.json();
			text = data.text ?? '';
			draft = text;
			dirty = false;
			editorKey += 1;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed';
		} finally {
			loading = false;
		}
	}

	async function save(next = draft) {
		if (saving || auth.loading || !auth.user) return;
		const body = typeof next === 'string' ? next : draft;

		saving = true;
		error = '';
		saveState = 'saving';

		try {
			const res = await fetch('/api/menu/source', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: body })
			});
			if (!res.ok) throw new Error(await readError(res));
			const data = await res.json();
			text = data.text ?? body;
			draft = text;
			dirty = false;
			saveState = 'saved';
			editorKey += 1;
			await loadMainMenu();
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed';
			saveState = '';
		} finally {
			saving = false;
		}
	}

	$effect(() => {
		if (auth.loading) return;
		const id = auth.user?.id ?? null;
		if (id === loadedFor) return;
		loadedFor = id;
		if (!id) {
			text = '';
			draft = '';
			dirty = false;
			error = '';
			return;
		}
		loadSource();
	});
</script>

<div class="menu-shell d-flex flex-column">
	<div
		class="d-flex flex-wrap align-items-center gap-2 px-3 py-2 border-bottom flex-shrink-0"
		style="background:#1b1b1b"
	>
		<button
			class="btn btn-sm btn-primary"
			type="button"
			onclick={() => save()}
			disabled={!auth.user || !dirty || saving}
		>
			Save
		</button>
		<span class="small text-secondary">An empty allowed list is visible to everyone.</span>
		<span class="ms-auto small text-secondary" style="min-width:4.5rem">
			{#if saveState === 'saving'}
				Saving…
			{:else if saveState === 'saved'}
				Saved
			{/if}
		</span>
	</div>

	{#if error}
		<div class="alert alert-danger mx-3 mt-2 mb-0 flex-shrink-0" role="alert">{error}</div>
	{/if}

	{#if auth.loading || (auth.user && loading)}
		<p class="text-secondary p-3 mb-0">Loading menu…</p>
	{:else if !auth.user}
		<div class="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-secondary">
			<p class="mb-0">Sign in to edit the menu.</p>
		</div>
	{:else}
		{#key editorKey}
			<CodeMirror
				{text}
				onChange={(value) => {
					draft = value;
					dirty = value !== text;
					if (saveState === 'saved') saveState = '';
				}}
				onSave={save}
			/>
		{/key}
	{/if}
</div>

<style>
	.menu-shell {
		height: calc(100vh - 3.25rem);
		min-height: 0;
		overflow: hidden;
	}
</style>
