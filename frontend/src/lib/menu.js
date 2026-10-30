export function hrefOf(item) {
	if (item.path == null) return null;
	if (item.path === '') return '/';
	return item.path.startsWith('/') ? item.path : `/${item.path}`;
}

export function labelForPath(pathname, items = []) {
	let best = null;
	let bestLen = -1;

	function walk(nodes) {
		for (const item of nodes) {
			const href = hrefOf(item);
			if (href) {
				const match =
					href === '/'
						? pathname === '/'
						: pathname === href || pathname.startsWith(`${href}/`);
				if (match && href.length > bestLen) {
					best = item.label;
					bestLen = href.length;
				}
			}

			if (Array.isArray(item.children) && item.children.length) {
				walk(item.children);
			}
		}
	}

	walk(items);
	return best ?? '';
}
