<script>
	import CameraPlayer from '$lib/CameraPlayer.svelte';
	import { auth } from '$lib/auth.svelte.js';

	let cameras = $state([]);
	let selected = $state(null);
	let loading = $state(false);
	let error = $state('');
	let loadedFor = null;

	async function loadCameras() {
		loading = true;
		error = '';
		try {
			const res = await fetch('/api/cameras');
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
			cameras = Array.isArray(data) ? data : [];
			if (!cameras.some((camera) => camera.channel === selected)) {
				selected = cameras[0]?.channel ?? null;
			}
		} catch (e) {
			cameras = [];
			selected = null;
			error = e instanceof Error ? e.message : 'Request failed';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		if (auth.loading) return;
		const id = auth.user?.id ?? null;
		if (id === loadedFor) return;
		loadedFor = id;
		if (!id) {
			cameras = [];
			selected = null;
			error = '';
			return;
		}
		loadCameras();
	});
</script>

<div class="cameras-shell d-flex">
	<aside class="camera-list border-end">
		{#if auth.loading || (auth.user && loading)}
			<p class="text-secondary px-3 mb-0">Loading cameras…</p>
		{:else if error}
			<div class="alert alert-danger mx-2 mb-0" role="alert">{error}</div>
		{:else}
			{#each cameras as camera (camera.channel)}
				<button
					class="camera-item"
					class:active={selected === camera.channel}
					type="button"
					onclick={() => (selected = camera.channel)}
				>
					{camera.name}
				</button>
			{/each}
		{/if}
	</aside>

	<div class="camera-stage d-flex flex-column flex-grow-1">
		{#if auth.loading}
			<p class="text-secondary p-3 mb-0">Loading cameras…</p>
		{:else if !auth.user}
			<div class="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-secondary">
				<p class="mb-0">Sign in to view cameras.</p>
			</div>
		{:else if selected == null}
			<div class="d-flex flex-grow-1 align-items-center justify-content-center p-4 text-secondary">
				<p class="mb-0">No cameras are online.</p>
			</div>
		{:else}
			{#key selected}
				<CameraPlayer channel={selected} />
			{/key}
		{/if}
	</div>
</div>

<style>
	.cameras-shell {
		height: calc(100vh - 3.25rem);
		min-height: 0;
		overflow: hidden;
	}

	.camera-list {
		width: 16rem;
		flex: 0 0 16rem;
		min-height: 0;
		overflow: auto;
		background: #1b1b1b;
		padding: 0.5rem 0;
	}

	.camera-item {
		display: block;
		width: 100%;
		text-align: left;
		color: inherit;
		background: transparent;
		border: 0;
		padding: 0.55rem 0.9rem;
	}

	.camera-item.active {
		background: #375a7f;
		color: #fff;
	}

	.camera-stage {
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}
</style>
