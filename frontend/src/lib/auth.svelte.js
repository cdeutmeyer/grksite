export const auth = $state({
	user: null,
	loading: true
});

async function readError(res) {
	const data = await res.json().catch(() => ({}));
	return data.error || `HTTP ${res.status}`;
}

export async function loadSession() {
	auth.loading = true;
	try {
		const res = await fetch('/api/auth/me');
		if (!res.ok) throw new Error(await readError(res));
		const data = await res.json();
		auth.user = data.user ?? null;
	} catch {
		auth.user = null;
	} finally {
		auth.loading = false;
	}
}

export async function login(email, password) {
	const res = await fetch('/api/auth/login', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ email, password })
	});
	if (!res.ok) throw new Error(await readError(res));
	const data = await res.json();
	auth.user = data.user;
	return data.user;
}

export async function logout() {
	const res = await fetch('/api/auth/logout', { method: 'POST' });
	if (!res.ok && res.status !== 204) throw new Error(await readError(res));
	auth.user = null;
}
