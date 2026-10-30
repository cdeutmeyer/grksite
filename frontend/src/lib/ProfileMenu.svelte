<script>
	import { onMount } from 'svelte';
	import { auth, loadSession, login, logout } from '$lib/auth.svelte.js';

	let open = $state(false);
	let email = $state('');
	let password = $state('');
	let error = $state('');
	let saving = $state(false);
	let root = $state(null);

	const label = $derived(auth.user?.email ?? 'Account');

	function toggle() {
		open = !open;
		error = '';
	}

	async function onSubmit(event) {
		event.preventDefault();
		if (saving) return;

		saving = true;
		error = '';

		try {
			await login(email.trim(), password);
			password = '';
			open = false;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed';
		} finally {
			saving = false;
		}
	}

	async function onLogout() {
		error = '';
		try {
			await logout();
			open = false;
			email = '';
			password = '';
		} catch (e) {
			error = e instanceof Error ? e.message : 'Request failed';
		}
	}

	onMount(() => {
		loadSession();

		function onPointerDown(event) {
			if (open && root && !root.contains(event.target)) open = false;
		}

		function onKey(event) {
			if (event.key === 'Escape') open = false;
		}

		window.addEventListener('pointerdown', onPointerDown);
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('pointerdown', onPointerDown);
			window.removeEventListener('keydown', onKey);
		};
	});
</script>

<div class="position-relative ms-auto flex-shrink-0" bind:this={root}>
	<button
		class="btn btn-sm btn-outline-light d-inline-flex align-items-center gap-1"
		style="max-width:16rem"
		type="button"
		aria-expanded={open}
		onclick={toggle}
	>
		<i class="bi bi-person-circle" aria-hidden="true"></i>
		<span class="text-truncate">{auth.loading ? '…' : label}</span>
	</button>

	{#if open}
		<div class="profile-panel dropdown-menu show p-3" role="dialog" aria-label="Account">
			{#if auth.user}
				<p class="text-truncate mb-2">{auth.user.email}</p>
				<button class="btn btn-sm btn-outline-light w-100" type="button" onclick={onLogout}>
					Sign out
				</button>
			{:else}
				<form onsubmit={onSubmit}>
					<input
						class="form-control form-control-sm mb-2"
						type="email"
						placeholder="Email"
						autocomplete="username"
						bind:value={email}
						disabled={saving}
						required
					/>
					<input
						class="form-control form-control-sm mb-2"
						type="password"
						placeholder="Password"
						autocomplete="current-password"
						bind:value={password}
						disabled={saving}
						required
					/>
					{#if error}
						<div class="alert alert-danger py-1 px-2 mb-2" role="alert">{error}</div>
					{/if}
					<button class="btn btn-sm btn-primary w-100" type="submit" disabled={saving}>
						Sign in
					</button>
				</form>
			{/if}
		</div>
	{/if}
</div>

<style>
	.profile-panel {
		top: calc(100% + 0.35rem);
		right: 0;
		left: auto;
		width: 18rem;
		max-height: calc(100vh - 4.5rem);
		overflow: auto;
	}
</style>
