<script>
	import { page } from '$app/state';
	import { hrefOf } from '$lib/menu.js';

	let { items, label = 'Main' } = $props();

	let collapsed = $state(new Set());

	function iconClass(icon) {
		if (!icon) return '';
		if (icon.startsWith('bi ')) return icon;
		if (icon.startsWith('bi-')) return `bi ${icon}`;
		return `bi bi-${icon}`;
	}

	function hasChildren(item) {
		return Array.isArray(item.children) && item.children.length > 0;
	}

	function isActive(item) {
		const href = hrefOf(item);
		if (!href) return false;
		const path = page.url.pathname;
		if (href === '/') return path === '/';
		return path === href || path.startsWith(`${href}/`);
	}

	function keyOf(item, index, parentKey) {
		return `${parentKey}:${index}:${item.label}:${item.path ?? ''}`;
	}

	function toggle(key) {
		const next = new Set(collapsed);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		collapsed = next;
	}
</script>

{#snippet tree(nodes, parentKey)}
	<ul class="menu-tree list-unstyled mb-0" class:root={parentKey === ''}>
		{#each nodes as item, index (keyOf(item, index, parentKey))}
			{@const key = keyOf(item, index, parentKey)}
			{@const href = hrefOf(item)}
			{@const kids = hasChildren(item)}
			{@const open = kids && !collapsed.has(key)}
			<li style="min-width:0">
				<div
					class="d-flex flex-nowrap align-items-center rounded"
					class:bg-primary={isActive(item)}
					style="min-width:0"
				>
					{#if kids}
						<button
							type="button"
							class="menu-toggle btn p-0 border-0 bg-transparent d-inline-flex align-items-center justify-content-center text-secondary"
							style="width:1.5rem;height:1.75rem"
							aria-expanded={open}
							aria-label={open ? `Collapse ${item.label}` : `Expand ${item.label}`}
							onclick={() => toggle(key)}
						>
							<i class="bi {open ? 'bi-chevron-down' : 'bi-chevron-right'}" aria-hidden="true"></i>
						</button>
					{:else}
						<span class="d-inline-block flex-shrink-0" style="width:1.5rem;height:1.75rem"></span>
					{/if}

					{#if href}
						<a
							class="menu-link d-flex align-items-center gap-1 flex-grow-1 text-decoration-none text-nowrap overflow-hidden py-1 px-2 text-start"
							class:text-white={isActive(item)}
							class:text-body={!isActive(item)}
							style="min-width:0"
							{href}
						>
							{#if item.icon}
								<i class={iconClass(item.icon)} aria-hidden="true"></i>
							{/if}
							<span class="text-truncate">{item.label}</span>
						</a>
					{:else}
						<button
							type="button"
							class="menu-link d-flex align-items-center gap-1 flex-grow-1 text-nowrap overflow-hidden py-1 px-2 text-start border-0 bg-transparent"
							class:text-white={isActive(item)}
							class:text-body={!isActive(item)}
							style="min-width:0"
							onclick={() => kids && toggle(key)}
						>
							{#if item.icon}
								<i class={iconClass(item.icon)} aria-hidden="true"></i>
							{/if}
							<span class="text-truncate">{item.label}</span>
						</button>
					{/if}
				</div>

				{#if kids && open}
					{@render tree(item.children, key)}
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<nav aria-label={label}>
	{@render tree(items, '')}
</nav>

<style>
	.menu-tree {
		padding: 0 0 0 0.85rem;
		min-width: 0;
	}

	.menu-tree.root {
		padding: 0.4rem 0.5rem 1rem;
	}

	.menu-link:hover {
		color: #fff;
	}
</style>
