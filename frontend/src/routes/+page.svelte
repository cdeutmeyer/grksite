<script>
	import { onMount } from 'svelte';

	let sys = $state(null);
	let sysError = $state(null);
	let sysLoading = $state(true);

	function formatBytes(n) {
		if (n == null || Number.isNaN(n)) return '—';
		const units = ['B', 'KB', 'MB', 'GB', 'TB'];
		let i = 0;
		let v = n;
		while (v >= 1024 && i < units.length - 1) {
			v /= 1024;
			i += 1;
		}
		return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
	}

	function formatUptime(sec) {
		if (sec == null) return '—';
		const s = Math.floor(sec);
		const d = Math.floor(s / 86400);
		const h = Math.floor((s % 86400) / 3600);
		const m = Math.floor((s % 3600) / 60);
		if (d > 0) return `${d}d ${h}h`;
		if (h > 0) return `${h}h ${m}m`;
		return `${m}m`;
	}

	function pct(used, total) {
		if (used == null || !total) return null;
		return Math.round((used / total) * 100);
	}

	function voltsLow(s) {
		return Boolean(s?.throttle?.underVoltageNow);
	}

	function tempHigh(s) {
		if (s?.tempC == null) return false;
		return s.tempC >= 80 || Boolean(s.throttle?.softTempLimitNow);
	}

	async function loadSys() {
		sysLoading = true;
		sysError = null;

		try {
			const res = await fetch('/api/sys');
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			sys = await res.json();
		} catch (e) {
			sys = null;
			sysError = e instanceof Error ? e.message : 'Request failed';
		} finally {
			sysLoading = false;
		}
	}

	onMount(() => {
		loadSys();
		const timer = setInterval(loadSys, 5000);
		return () => clearInterval(timer);
	});
</script>

<div class="container-fluid py-3 px-3 px-lg-4">
	<div class="row justify-content-center">
		<div class="col-lg-7">
			<div class="card mb-3">
				<div class="card-body">
					<h2 class="h5 card-title mb-3">This site is hosted on a mobile robot! 🤖</h2>
					{#if sysLoading && !sys}
						<p class="text-secondary mb-0">Reading host stats…</p>
					{:else if sysError}
						<div class="alert alert-danger mb-0" role="alert">{sysError}</div>
					{:else if sys}
						<dl class="d-grid gap-3 mb-0" style="grid-template-columns:1fr 1fr">
							<div>
								<dt class="small text-secondary mb-0">Core volts</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{sys.volts?.core != null ? `${sys.volts.core.toFixed(3)} V` : '—'}
									{#if sys.volts?.core != null || sys.throttle}
										<span class="ms-1 fw-semibold {voltsLow(sys) ? 'text-danger' : 'text-success'}">
											({voltsLow(sys) ? 'LOW' : 'OK'})
										</span>
									{/if}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">Temp</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{sys.tempC != null ? `${sys.tempC.toFixed(1)} °C` : '—'}
									{#if sys.tempC != null}
										<span class="ms-1 fw-semibold {tempHigh(sys) ? 'text-danger' : 'text-success'}">
											({tempHigh(sys) ? 'HIGH' : 'OK'})
										</span>
									{/if}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">Memory</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{formatBytes(sys.memory?.used)} / {formatBytes(sys.memory?.total)}
									{#if pct(sys.memory?.used, sys.memory?.total) != null}
										({pct(sys.memory?.used, sys.memory?.total)}%)
									{/if}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">Disk</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{formatBytes(sys.disk?.used)} / {formatBytes(sys.disk?.total)}
									{#if pct(sys.disk?.used, sys.disk?.total) != null}
										({pct(sys.disk?.used, sys.disk?.total)}%)
									{/if}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">CPU Average Load (1m · 5m · 15m)</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{#if sys.load}
										{sys.load.map((n) => n.toFixed(2)).join(' · ')}
									{:else}
										—
									{/if}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">Uptime</dt>
								<dd class="mb-0" style="font-variant-numeric:tabular-nums">
									{formatUptime(sys.uptimeSec)}
								</dd>
							</div>
							<div>
								<dt class="small text-secondary mb-0">UPS</dt>
								<dd class="mb-0">
									{#if sys.battery?.charging == null}
										—
									{:else if sys.battery.charging}
										<span class="fw-semibold text-success">Charging</span>
									{:else}
										<span class="fw-semibold text-warning">On battery</span>
									{/if}
								</dd>
							</div>
						</dl>

						<img
							class="d-block rounded mt-3 mx-auto"
							src="/pi.jpg"
							alt="Raspberry Pi"
							style="width:70%;height:auto"
						/>
					{/if}
				</div>
			</div>
		</div>
	</div>
</div>
