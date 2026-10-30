<script>
	import 'bootswatch/dist/darkly/bootstrap.min.css';
	import 'bootstrap-icons/font/bootstrap-icons.css';
	import '$lib/global.css';
	import favicon from '$lib/assets/favicon.svg';
	import { page } from '$app/state';
	import MenuTree from '$lib/MenuTree.svelte';
	import ProfileMenu from '$lib/ProfileMenu.svelte';
	import { labelForPath } from '$lib/menu.js';
	import { mainMenu, loadMainMenu } from '$lib/menu.svelte.js';
	import { auth } from '$lib/auth.svelte.js';

	let { children } = $props();

	const title = $derived(labelForPath(page.url.pathname, mainMenu.items));

	$effect(() => {
		if (auth.loading) return;
		auth.user;
		loadMainMenu();
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>{title ? `${title} · PI Site` : 'PI Site'}</title>
</svelte:head>

<div class="d-flex min-vh-100 align-items-stretch">
	<aside
		class="d-flex flex-column sticky-top vh-100 border-end"
		style="width:16rem;flex:0 0 16rem;background:#1b1b1b"
	>
		<a
			class="d-flex align-items-center px-3 text-white text-decoration-none bg-primary fw-semibold"
			style="height:3.25rem;font-size:1.15rem"
			href="/"
		>
			RPI Site
		</a>
		<div class="flex-grow-1 overflow-auto" style="min-height:0">
			<MenuTree items={mainMenu.items} />
		</div>
	</aside>
	<div class="d-flex flex-column flex-grow-1" style="min-width:0">
		<header
			class="d-flex align-items-center gap-3 px-3 bg-primary text-white sticky-top"
			style="height:3.25rem;font-size:1.15rem;font-weight:600"
		>
			<h1 class="m-0 flex-grow-1 text-truncate" style="font-size:inherit">{title}</h1>
			<ProfileMenu />
		</header>
		<main class="d-flex flex-column flex-grow-1" style="min-height:0">
			{@render children()}
		</main>
	</div>
</div>
