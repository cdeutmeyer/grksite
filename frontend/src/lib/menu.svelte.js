export const mainMenu = $state({
	items: [],
	loading: true,
	error: null
});

export async function loadMainMenu() {
	mainMenu.loading = true;
	mainMenu.error = null;

	try {
		const res = await fetch('/api/menu');
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.json();
		mainMenu.items = Array.isArray(data) ? data : [];
	} catch (e) {
		mainMenu.items = [];
		mainMenu.error = e instanceof Error ? e.message : 'Request failed';
	} finally {
		mainMenu.loading = false;
	}
}
