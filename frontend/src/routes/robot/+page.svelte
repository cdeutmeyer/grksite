<script>
	import { io } from 'socket.io-client';
	import { auth } from '$lib/auth.svelte.js';

	// Matches SOFT_TRIM_LIMIT in backend/src/services/robot.js.
	// Top-down, nose at the top, driver on the left. Same view as looking down on the robot.
	const SOFT_TRIM_LIMIT = 20;
	const SOFT_TRIM_WHEELS = [
		{ channel: 3, name: 'Front', side: 'driver', place: 'fl' },
		{ channel: 2, name: 'Front', side: 'passenger', place: 'fr' },
		{ channel: 0, name: 'Rear', side: 'driver', place: 'rl' },
		{ channel: 1, name: 'Rear', side: 'passenger', place: 'rr' }
	];

	let relay = $state(null);
	let loading = $state(false);
	let busy = $state(false);
	let error = $state('');
	let link = $state(false);
	let fast = $state(false);
	let inverted = $state(false);
	// Last power request. The slot turns green only while the relay is on,
	// so an idle cutoff can leave the handle on On with a dark slot.
	let armAsked = $state(false);
	let softTrim = $state([0, 0, 0, 0]);
	// Live creep for every motor. Not saved. The stick replaces it while held.
	const HOLD_LIMIT = 100;
	const HOLD_TRAVEL = 52;
	let hold = $state(0);
	let softTimer = 0;
	let softDue = 0;
	let softSent = '';
	let rebooting = $state(false);
	let socket = null;
	let cameraCanvas = $state(null);
	let mapCanvas = $state(null);
	let cameraStatus = $state('');
	// Phosphor on the camera and the minimap. P1 green is the home grade.
	let grade = $state('green');
	let pendingFrame = null;
	let painting = false;
	// Same reading as the home page: /api/sys battery.charging from GPIO3.
	let charging = $state(null);
	// nmcli signal, 0-100, for the associated Wi-Fi network.
	let wifiSignal = $state(null);
	const WIFI_SEGS = [0, 1, 2, 3, 4, 5, 6, 7];
	const wifiLit = $derived(
		wifiSignal == null || wifiSignal <= 0
			? 0
			: Math.max(1, Math.min(WIFI_SEGS.length, Math.round((wifiSignal / 100) * WIFI_SEGS.length)))
	);

	function setOn(on) {
		if (busy || !socket?.connected) return;
		busy = true;
		error = '';
		socket.emit('relay', { on });
	}

	function throwArm(on) {
		if (busy || !socket?.connected || !relay) return;
		armAsked = on;
		if (Boolean(relay.on) === on) return;
		setOn(on);
	}

	async function rebootPi() {
		if (rebooting) return;
		if (!confirm('Reboot the Raspberry Pi? The camera and drive will drop for about a minute.')) return;
		rebooting = true;
		error = '';
		try {
			const res = await fetch('/api/robot/reboot', { method: 'POST' });
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				error = data.error || 'Reboot failed';
				rebooting = false;
			}
		} catch {
			error = 'Reboot failed';
			rebooting = false;
		}
	}

	async function showFrame(data) {
		pendingFrame = data;
		if (painting) return;
		painting = true;
		try {
			while (pendingFrame) {
				const next = pendingFrame;
				pendingFrame = null;
				const canvas = cameraCanvas;
				if (!canvas) {
					pendingFrame = next;
					break;
				}
				const bitmap = await createImageBitmap(new Blob([next], { type: 'image/jpeg' }));
				if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
					canvas.width = bitmap.width;
					canvas.height = bitmap.height;
				}
				canvas.getContext('2d').drawImage(bitmap, 0, 0);
				paintMap(bitmap);
				bitmap.close();
				cameraStatus = '';
			}
		} catch {
			cameraStatus = 'Camera picture failed';
		} finally {
			painting = false;
		}
	}

	function paintMap(bitmap) {
		const map = mapCanvas;
		if (!map) return;
		const size = 180;
		if (map.width !== size || map.height !== size) {
			map.width = size;
			map.height = size;
		}
		const scale = Math.max(size / bitmap.width, size / bitmap.height);
		const width = bitmap.width * scale;
		const height = bitmap.height * scale;
		map.getContext('2d').drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
	}

	$effect(() => {
		if (cameraCanvas && pendingFrame && !painting) showFrame(pendingFrame);
	});

	$effect(() => {
		if (auth.loading) return;
		if (!auth.user) {
			relay = null;
			link = false;
			loading = false;
			fast = false;
			inverted = false;
			armAsked = false;
			hold = 0;
			rebooting = false;
			cameraStatus = '';
			pendingFrame = null;
			return;
		}

		loading = true;
		error = '';
		cameraStatus = 'Connecting…';
		let closed = false;
		const client = io('/robot', { transports: ['websocket'] });
		const cam = io('/robot-cam', { transports: ['websocket'] });
		socket = client;

		client.on('connect', () => {
			link = true;
		});
		client.on('disconnect', () => {
			link = false;
			busy = false;
			fast = false;
			armAsked = false;
			hold = 0;
			stopAim();
			if (softTimer) {
				clearTimeout(softTimer);
				softTimer = 0;
			}
			if (relay) relay = { ...relay, on: false };
		});
		client.on('connect_error', (err) => {
			link = false;
			loading = false;
			error = err.message || 'Connection failed';
		});
		client.on('state', (state) => {
			relay = state.relay;
			armAsked = Boolean(state.relay?.on);
			const next = readSoftTrim(state.servo?.softTrim);
			if (next) {
				softTrim = next;
				softSent = next.join(',');
			}
			loading = false;
		});
		client.on('softTrim', (msg) => {
			const next = readSoftTrim(msg?.softTrim);
			if (!next) return;
			softTrim = next;
			softSent = next.join(',');
		});
		client.on('relay', (state) => {
			relay = state;
			busy = false;
			if (!state?.idle) armAsked = Boolean(state?.on);
			queueDrive();
		});
		client.on('problem', (msg) => {
			error = msg?.error || 'Request failed';
			if (busy) armAsked = Boolean(relay?.on);
			busy = false;
			loading = false;
		});

		cam.on('frame', (data) => {
			showFrame(data);
		});
		cam.on('problem', (msg) => {
			cameraStatus = msg?.error || 'Camera unavailable';
		});
		cam.on('connect_error', (err) => {
			cameraStatus = err.message || 'Camera unavailable';
		});
		cam.on('disconnect', () => {
			if (!closed && cameraStatus === '') cameraStatus = 'Camera link down.';
		});

		return () => {
			closed = true;
			stopAim();
			if (softTimer) {
				clearTimeout(softTimer);
				softTimer = 0;
				sendSoftTrim();
			}
			client.disconnect();
			cam.disconnect();
			if (socket === client) socket = null;
			link = false;
			pendingFrame = null;
		};
	});

	let moveZone = $state(null);
	let turnZone = $state(null);
	let driveStick = $state({ x: 0, y: 0 });
	let strafeStick = $state(0);
	const driveAxes = { forward: 0, strafe: 0, rotate: 0 };
	const STICK_TRAVEL = 42;
	const GRIP_TRAVEL = 45;
	let driveTimer = 0;
	let nextDriveAt = 0;

	function axis(value) {
		const dead = 0.12;
		if (!Number.isFinite(value) || Math.abs(value) <= dead) return 0;
		const scaled = (Math.abs(value) - dead) / (1 - dead);
		return Math.sign(value) * Math.min(1, scaled);
	}

	let driveKeepalive = 0;

	function drivePayload() {
		const scale = fast ? 1 : 0.5;
		// Rear camera is a 180 degree view, so forward, strafe, and yaw all flip.
		const sign = inverted ? -1 : 1;
		const forward = driveAxes.forward !== 0 ? driveAxes.forward : hold / HOLD_LIMIT;
		return {
			forward: forward * scale * sign,
			strafe: driveAxes.strafe * scale * sign,
			rotate: driveAxes.rotate * scale * sign
		};
	}

	function driveActive() {
		return driveAxes.forward !== 0 || driveAxes.strafe !== 0 || driveAxes.rotate !== 0 || hold !== 0;
	}

	function readSoftTrim(value) {
		if (!Array.isArray(value) || value.length !== softTrim.length) return null;
		const next = [];
		for (const item of value) {
			const number = Number(item);
			if (!Number.isInteger(number) || number < -SOFT_TRIM_LIMIT || number > SOFT_TRIM_LIMIT) return null;
			next.push(number);
		}
		return next;
	}

	function signedTrim(value) {
		return value > 0 ? `+${value}` : `${value}`;
	}

	const TRIM_TRAVEL = 32;

	function trimCapY(value) {
		return (-value / SOFT_TRIM_LIMIT) * TRIM_TRAVEL;
	}

	function holdCapY(value) {
		return (-value / HOLD_LIMIT) * HOLD_TRAVEL;
	}

	function setHold(event) {
		const value = Number(event.currentTarget.value);
		const next = Number.isInteger(value) ? Math.max(-HOLD_LIMIT, Math.min(HOLD_LIMIT, value)) : 0;
		if (hold === next) return;
		hold = next;
		queueDrive();
	}

	function centerHold() {
		if (hold === 0) return;
		hold = 0;
		queueDrive();
	}

	function sendSoftTrim() {
		softTimer = 0;
		softDue = performance.now() + 100;
		if (!socket?.connected) return;
		const payload = [softTrim[0], softTrim[1], softTrim[2], softTrim[3]];
		const key = payload.join(',');
		if (key === softSent) return;
		softSent = key;
		socket.emit('softTrim', { softTrim: payload });
	}

	function queueSoftTrim(immediate) {
		if (immediate) {
			if (softTimer) clearTimeout(softTimer);
			sendSoftTrim();
			return;
		}
		const wait = softDue - performance.now();
		if (wait <= 0) {
			if (softTimer) clearTimeout(softTimer);
			sendSoftTrim();
			return;
		}
		if (softTimer) return;
		softTimer = setTimeout(sendSoftTrim, wait);
	}

	function setSoftTrim(channel, event) {
		const value = Number(event.currentTarget.value);
		const next = Number.isInteger(value) ? Math.max(-SOFT_TRIM_LIMIT, Math.min(SOFT_TRIM_LIMIT, value)) : 0;
		if (softTrim[channel] === next) return;
		softTrim[channel] = next;
		queueSoftTrim(false);
	}

	function syncKeepalive() {
		const held = driveActive();
		if (held && !driveKeepalive) {
			driveKeepalive = setInterval(() => {
				if (socket?.connected) socket.emit('drive', drivePayload());
			}, 5000);
		} else if (!held && driveKeepalive) {
			clearInterval(driveKeepalive);
			driveKeepalive = 0;
		}
	}

	function setFast(next) {
		if (fast === next) return;
		fast = next;
		queueDrive();
	}

	function setInverted(next) {
		if (inverted === next) return;
		inverted = next;
		queueDrive();
	}

	const aimHold = { pan: 0, tilt: 0 };
	let aimTimer = 0;

	function stopAim() {
		aimHold.pan = 0;
		aimHold.tilt = 0;
		if (!aimTimer) return;
		clearInterval(aimTimer);
		aimTimer = 0;
	}

	function pumpAim() {
		if ((!aimHold.pan && !aimHold.tilt) || !socket?.connected) return;
		socket.emit('aim', { pan: aimHold.pan, tilt: aimHold.tilt });
	}

	function holdAim(event, axis, direction) {
		if (!link || event.button !== 0) return;
		event.preventDefault();
		event.currentTarget.setPointerCapture(event.pointerId);
		aimHold[axis] = direction;
		pumpAim();
		if (!aimTimer) aimTimer = setInterval(pumpAim, 50);
	}

	function releaseAim(axis) {
		aimHold[axis] = 0;
		if (aimHold.pan || aimHold.tilt || !aimTimer) return;
		clearInterval(aimTimer);
		aimTimer = 0;
	}

	function homeAim() {
		if (!socket?.connected) return;
		stopAim();
		socket.emit('aim', { home: true });
	}

	function calibrateAim() {
		if (!socket?.connected) return;
		stopAim();
		socket.emit('aim', { calibrate: true });
	}

	function sendDrive() {
		driveTimer = 0;
		nextDriveAt = performance.now() + 100;
		if (socket?.connected) socket.emit('drive', drivePayload());
	}

	function queueDrive() {
		syncKeepalive();
		const stopped = !driveActive();
		if (stopped) {
			if (driveTimer) clearTimeout(driveTimer);
			driveTimer = 0;
			nextDriveAt = 0;
			if (socket?.connected) socket.emit('drive', drivePayload());
			return;
		}
		const wait = nextDriveAt - performance.now();
		if (wait <= 0) {
			if (driveTimer) clearTimeout(driveTimer);
			sendDrive();
			return;
		}
		if (driveTimer) return;
		driveTimer = setTimeout(sendDrive, wait);
	}

	$effect(() => {
		const move = moveZone;
		const turn = turnZone;
		if (!move || !turn) return;
		let cancelled = false;
		let moveManager;
		let turnManager;
		import('nipplejs').then((mod) => {
			if (cancelled) return;
			const common = {
				mode: 'static',
				position: { left: '50%', top: '50%' },
				color: 'transparent',
				size: 120,
				restOpacity: 0
			};
			moveManager = mod.default.create({ ...common, zone: move });
			turnManager = mod.default.create({ ...common, zone: turn, lockX: true });
			moveManager.on('move', (event) => {
				const vector = event.data.vector;
				driveAxes.rotate = axis(vector.x);
				driveAxes.forward = axis(vector.y);
				driveStick.x = vector.x * GRIP_TRAVEL;
				driveStick.y = -vector.y * GRIP_TRAVEL;
				queueDrive();
			});
			moveManager.on('end', () => {
				driveAxes.rotate = 0;
				driveAxes.forward = 0;
				driveStick.x = 0;
				driveStick.y = 0;
				queueDrive();
			});
			turnManager.on('move', (event) => {
				const vector = event.data.vector;
				driveAxes.strafe = axis(vector.x);
				strafeStick = vector.x * STICK_TRAVEL;
				queueDrive();
			});
			turnManager.on('end', () => {
				driveAxes.strafe = 0;
				strafeStick = 0;
				queueDrive();
			});
		});
		return () => {
			cancelled = true;
			moveManager?.destroy();
			turnManager?.destroy();
			if (driveTimer) clearTimeout(driveTimer);
			driveTimer = 0;
			if (driveKeepalive) clearInterval(driveKeepalive);
			driveKeepalive = 0;
			driveAxes.forward = 0;
			driveAxes.strafe = 0;
			driveAxes.rotate = 0;
			if (socket?.connected) socket.emit('drive', { forward: 0, strafe: 0, rotate: 0 });
		};
	});

	$effect(() => {
		if (auth.loading || !auth.user) {
			charging = null;
			wifiSignal = null;
			return;
		}
		let closed = false;
		let pulling = false;
		async function pullCharging() {
			if (pulling) return;
			pulling = true;
			try {
				const res = await fetch('/api/sys');
				if (!res.ok) return;
				const body = await res.json();
				if (closed) return;
				charging = body?.battery?.charging ?? null;
				wifiSignal = body?.wifi?.signal ?? null;
			} catch {
				// Keep the last lamp state when a poll fails.
			} finally {
				pulling = false;
			}
		}
		pullCharging();
		const timer = setInterval(pullCharging, 5000);
		return () => {
			closed = true;
			clearInterval(timer);
		};
	});
</script>

{#snippet screws()}
	<i class="screw screw-tl" aria-hidden="true"></i>
	<i class="screw screw-tr" aria-hidden="true"></i>
	<i class="screw screw-bl" aria-hidden="true"></i>
	<i class="screw screw-br" aria-hidden="true"></i>
{/snippet}

<div class="robot-page" class:signed-in={!!auth.user}>
	<div class="chassis" class:grade-amber={grade === 'amber'} class:grade-off={grade === 'off'}>
	{#if auth.user}
		<div class="nameplate">Robot control <i class="marks" aria-hidden="true"></i></div>
	{/if}
	{#if auth.user && relay}
		<aside class="soft-panel">
			<div class="plate trim-plate" class:opacity-50={!link}>
				{@render screws()}
				<div class="plate-label">Trim</div>
				<div class="deck">
					{#each SOFT_TRIM_WHEELS as wheel (wheel.channel)}
						<div class="trim-station station-{wheel.place}">
							<div class="trim-well">
								<div class="trim-groove" aria-hidden="true"></div>
								<div class="trim-center" aria-hidden="true"></div>
								<div
									class="trim-cap"
									style:translate="0 {trimCapY(softTrim[wheel.channel])}px"
									aria-hidden="true"
								></div>
								<input
									class="soft-vslider"
									type="range"
									min={-SOFT_TRIM_LIMIT}
									max={SOFT_TRIM_LIMIT}
									step="1"
									value={softTrim[wheel.channel]}
									disabled={!link}
									aria-label={`${wheel.name} ${wheel.side} soft trim`}
									aria-valuetext={softTrim[wheel.channel] > 0
										? `${softTrim[wheel.channel]} forward`
										: softTrim[wheel.channel] < 0
											? `${Math.abs(softTrim[wheel.channel])} back`
											: 'centered'}
									oninput={(event) => setSoftTrim(wheel.channel, event)}
									onchange={() => queueSoftTrim(true)}
								/>
							</div>
							<div class="fw-semibold soft-trim-value">{signedTrim(softTrim[wheel.channel])}</div>
						</div>
					{/each}
					<div class="hold-station">
						<div class="hold-well">
							<div class="hold-tag">Hold</div>
							<div class="hold-track">
								<div class="hold-groove" aria-hidden="true"></div>
								<div class="hold-notch" aria-hidden="true"></div>
								<div class="hold-cap" style:translate="0 {holdCapY(hold)}px" aria-hidden="true"></div>
								<input
									class="hold-slider"
									type="range"
									min={-HOLD_LIMIT}
									max={HOLD_LIMIT}
									step="1"
									value={hold}
									disabled={!link}
									aria-label="Hold all motors forward or reverse"
									aria-valuetext={hold > 0
										? `${hold} forward`
										: hold < 0
											? `${Math.abs(hold)} reverse`
											: 'stopped'}
									oninput={setHold}
									onchange={() => queueDrive()}
								/>
							</div>
							<div class="hold-read">{signedTrim(hold)}</div>
							<button class="lamp-key center-key" type="button" disabled={!link} onclick={centerHold} aria-label="Zero hold">
								Zero
							</button>
						</div>
					</div>
				</div>
			</div>
			<div class="plate map-plate">
				{@render screws()}
				<div class="map-well">
					<canvas bind:this={mapCanvas} class="map-canvas" aria-label="Camera minimap"></canvas>
					<div class="crt" aria-hidden="true"></div>
					<svg class="map-wedge" viewBox="0 0 100 100" aria-hidden="true">
						<path d="M50 50 L34 16 L66 16 Z" />
						<circle cx="50" cy="33" r="1.7" />
					</svg>
				</div>
			</div>
			<div class="plate reboot-plate">
				{@render screws()}
				<button class="lamp-key warn reboot-key" type="button" disabled={rebooting} onclick={rebootPi}>
					{rebooting ? 'Rebooting…' : 'Reboot'}
				</button>
			</div>
		</aside>
	{/if}

	{#if auth.user}
		<div class="camera-col">
			<div class="camera-fit">
				<div class="camera-bezel">
					{@render screws()}
					<div class="camera-well">
						<div class="camera-frame">
							<canvas bind:this={cameraCanvas} aria-label="Robot camera"></canvas>
							<div class="crt" aria-hidden="true"></div>
							<div class="cam-label">Cam 01</div>
							<i class="tick tick-tl" aria-hidden="true"></i>
							<i class="tick tick-tr" aria-hidden="true"></i>
							<i class="tick tick-bl" aria-hidden="true"></i>
							<i class="tick tick-br" aria-hidden="true"></i>
							{#if cameraStatus}
								<div class="camera-status small">{cameraStatus}</div>
							{/if}
						</div>
					</div>
				</div>
			</div>
			<div class="plate status-plate">
				<i class="screw screw-mid screw-left" aria-hidden="true"></i>
				<i class="screw screw-mid screw-right" aria-hidden="true"></i>
				<div class="status-rail">
					<div class="status-group">
						<div class="plate-label">Signal</div>
						<div
							class="wifi-bar"
							class:low={wifiLit > 0 && wifiLit <= 2}
							role="meter"
							aria-valuemin="0"
							aria-valuemax="100"
							aria-valuenow={wifiSignal ?? 0}
							aria-label={wifiSignal == null ? 'Signal down' : `Signal ${wifiSignal}`}
						>
							{#each WIFI_SEGS as seg (seg)}
								<span class="wifi-seg" class:on={seg < wifiLit}></span>
							{/each}
						</div>
					</div>
					<div class="status-group">
						<div
							class="charge-lamp"
							class:lit={charging === true}
							role="status"
							aria-label={charging === true
								? 'Charging'
								: charging === false
									? 'On battery'
									: 'Charge unknown'}
						>
							<span class="charge-lens"></span>
						</div>
						<div class="plate-label">Docked</div>
					</div>
				</div>
			</div>
		</div>
	{/if}

	<section class="drive-panel">
		{#if auth.loading || (auth.user && loading && !relay)}
			<p class="text-secondary mb-0">Reading the drive…</p>
		{:else if !auth.user}
			<p class="text-secondary mb-0">Sign in to drive.</p>
		{:else}
			<div class="plate drive-stack">
				{@render screws()}
				<div class="plate-label">Drive</div>
				<div class="drive-pad" class:opacity-50={!link} class:pe-none={!link} bind:this={moveZone}>
					<div class="stick-cross" aria-hidden="true"></div>
					<div class="joy-flange" aria-hidden="true"></div>
					<i class="screw joy-screw-tl" aria-hidden="true"></i>
					<i class="screw joy-screw-tr" aria-hidden="true"></i>
					<i class="screw joy-screw-bl" aria-hidden="true"></i>
					<i class="screw joy-screw-br" aria-hidden="true"></i>
					<div class="ring ring-1" aria-hidden="true"></div>
					<div
						class="ring ring-2"
						style:translate="{driveStick.x * 0.28}px {driveStick.y * 0.28}px"
						aria-hidden="true"
					></div>
					<div
						class="ring ring-3"
						style:translate="{driveStick.x * 0.55}px {driveStick.y * 0.55}px"
						aria-hidden="true"
					></div>
					<div class="knob" style:translate="{driveStick.x}px {driveStick.y}px" aria-hidden="true"></div>
				</div>
				<div class="plate-label">Strafe</div>
				<div class="drive-pad strafe-pad" class:opacity-50={!link} class:pe-none={!link} bind:this={turnZone}>
					<div class="stick-groove" aria-hidden="true"></div>
					<div class="stick-cap" style:translate="{strafeStick}px 0"></div>
				</div>
				<div class="lamp-row">
					<button
						type="button"
						class="lamp-key"
						class:live={!!relay?.on}
						class:hot={armAsked && !relay?.on}
						class:quiet={!relay?.on && !armAsked}
						aria-pressed={armAsked}
						aria-label={relay?.on ? 'Power on, armed' : 'Power off'}
						disabled={!link || busy || !relay}
						onclick={() => throwArm(!armAsked)}
					>
						Pwr
					</button>
					<button
						type="button"
						class="lamp-key"
						class:hot={fast}
						class:quiet={!fast}
						aria-pressed={fast}
						aria-label={fast ? 'Range high' : 'Range low'}
						disabled={!link}
						onclick={() => setFast(!fast)}
					>
						High
					</button>
					<button
						type="button"
						class="lamp-key"
						class:hot={inverted}
						class:quiet={!inverted}
						aria-pressed={inverted}
						aria-label={inverted ? 'Invert on, controls face the dock' : 'Invert off'}
						disabled={!link}
						onclick={() => setInverted(!inverted)}
					>
						Inv
					</button>
				</div>
				{#if !link}
					<div class="small text-warning drive-note">Link down</div>
				{/if}
				{#if error}
					<div class="alert alert-danger mb-0 py-1 px-2 small drive-note" role="alert">{error}</div>
				{/if}
			</div>
			<div class="plate cam-plate">
				{@render screws()}
				<div class="plate-label">Camera</div>
				<div class="cam-controls">
					<div class="grade-row" role="radiogroup" aria-label="Camera grade">
						<button
							type="button"
							class="grade-key green"
							class:on={grade === 'green'}
							role="radio"
							aria-checked={grade === 'green'}
							aria-label="P1 green"
							onclick={() => (grade = 'green')}
						>P1</button>
						<button
							type="button"
							class="grade-key amber"
							class:on={grade === 'amber'}
							role="radio"
							aria-checked={grade === 'amber'}
							aria-label="P3 amber"
							onclick={() => (grade = 'amber')}
						>P3</button>
						<button
							type="button"
							class="grade-key off"
							class:on={grade === 'off'}
							role="radio"
							aria-checked={grade === 'off'}
							aria-label="Filter off"
							onclick={() => (grade = 'off')}
						>Off</button>
					</div>
					<div class="ptz">
						<div class="cam-pad">
							<button
								class="pad-btn aim up"
								type="button"
								aria-label="Tilt up"
								disabled={!link}
								onpointerdown={(event) => holdAim(event, 'tilt', 1)}
								onpointerup={() => releaseAim('tilt')}
								onpointercancel={() => releaseAim('tilt')}
								onlostpointercapture={() => releaseAim('tilt')}
							><i></i></button>
							<button
								class="pad-btn aim left"
								type="button"
								aria-label="Pan left"
								disabled={!link}
								onpointerdown={(event) => holdAim(event, 'pan', -1)}
								onpointerup={() => releaseAim('pan')}
								onpointercancel={() => releaseAim('pan')}
								onlostpointercapture={() => releaseAim('pan')}
							><i></i></button>
							<button class="pad-btn aim home" type="button" aria-label="Home" disabled={!link} onclick={homeAim}><i></i></button>
							<button
								class="pad-btn aim right"
								type="button"
								aria-label="Pan right"
								disabled={!link}
								onpointerdown={(event) => holdAim(event, 'pan', 1)}
								onpointerup={() => releaseAim('pan')}
								onpointercancel={() => releaseAim('pan')}
								onlostpointercapture={() => releaseAim('pan')}
							><i></i></button>
							<button
								class="pad-btn aim down"
								type="button"
								aria-label="Tilt down"
								disabled={!link}
								onpointerdown={(event) => holdAim(event, 'tilt', -1)}
								onpointerup={() => releaseAim('tilt')}
								onpointercancel={() => releaseAim('tilt')}
								onlostpointercapture={() => releaseAim('tilt')}
							><i></i></button>
						</div>
						<div class="aim-row">
							<button
								class="pad-btn aim cal"
								type="button"
								aria-label="Calibrate center"
								disabled={!link}
								onclick={calibrateAim}
							>Cal</button>
						</div>
					</div>
				</div>
			</div>
		{/if}
	</section>
	</div>
</div>

<style>
	.camera-bezel {
		position: relative;
		flex: 1 1 auto;
		min-width: 0;
		min-height: 0;
		width: 100%;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		box-sizing: border-box;
		padding: 18px 14px;
		border-radius: 6px;
		background: linear-gradient(#2a2c29, #2a2d29);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.08),
			inset 0 0 0 1px #242824,
			0 2px 0 rgba(0, 0, 0, 0.55),
			0 5px 8px rgba(0, 0, 0, 0.4);
		container-type: size;
	}

	.camera-well {
		position: relative;
		box-sizing: border-box;
		display: flex;
		aspect-ratio: 4 / 3;
		width: min(100%, calc(100cqh * 4 / 3));
		max-height: 100%;
		height: auto;
		padding: 11px;
		border-radius: 32px;
		background: #32352f;
		box-shadow:
			inset 0 2px 1px rgba(255, 255, 255, 0.32),
			inset 0 -4px 5px rgba(0, 0, 0, 0.42),
			0 1px 0 rgba(255, 255, 255, 0.12),
			0 3px 0 rgba(0, 0, 0, 0.28),
			0 8px 12px rgba(0, 0, 0, 0.38);
	}

	.camera-frame {
		position: relative;
		flex: 1 1 auto;
		width: 100%;
		min-width: 0;
		min-height: 0;
		background: #071007;
		border-radius: 18px;
		overflow: hidden;
		box-shadow:
			0 0 0 1px #101210,
			0 0 7px 1px rgba(0, 0, 0, 0.55);
	}

	.camera-frame::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 1;
		border-radius: inherit;
		pointer-events: none;
		box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.45);
	}

	.camera-frame canvas,
	.map-canvas {
		width: 100%;
		height: 100%;
		display: block;
		/* Mounted upside down, so the sensor image is rotated 180 degrees. */
		transform: scale(-1, -1);
		filter: grayscale(1) sepia(0.7) hue-rotate(58deg) saturate(3) contrast(1.05) brightness(1.08);
	}

	.chassis.grade-amber .camera-frame,
	.chassis.grade-amber .map-well {
		background: #120e08;
	}

	.chassis.grade-amber .camera-frame {
		box-shadow:
			0 0 0 1px #1a120c,
			0 0 7px 1px rgba(0, 0, 0, 0.55);
	}

	.chassis.grade-amber .camera-frame canvas,
	.chassis.grade-amber .map-canvas {
		filter: grayscale(1) sepia(1) hue-rotate(-20deg) saturate(3.2) contrast(1.1) brightness(1.04);
	}

	.chassis.grade-off .camera-frame,
	.chassis.grade-off .map-well {
		background: #070807;
	}

	.chassis.grade-off .camera-frame {
		box-shadow:
			0 0 0 1px #141614,
			0 0 7px 1px rgba(0, 0, 0, 0.55);
	}

	.chassis.grade-off .camera-frame canvas,
	.chassis.grade-off .map-canvas {
		filter: none;
	}

	.crt {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background:
			repeating-linear-gradient(to bottom, rgba(0, 0, 0, 0.1) 0 1px, transparent 1px 4px),
			radial-gradient(ellipse at center, transparent 58%, rgba(0, 18, 0, 0.32) 100%),
			rgba(48, 72, 16, 0.12);
		mix-blend-mode: multiply;
	}

	.chassis.grade-amber .crt {
		background:
			repeating-linear-gradient(to bottom, rgba(0, 0, 0, 0.34) 0 1px, transparent 1px 3px),
			radial-gradient(ellipse at center, transparent 58%, rgba(48, 16, 0, 0.36) 100%),
			rgba(190, 72, 8, 0.16);
	}

	.chassis.grade-off .crt {
		display: none;
	}

	.chassis.grade-amber .cam-label {
		color: #ffe0b0;
		text-shadow: 0 0 6px rgba(255, 160, 40, 0.75);
	}

	.chassis.grade-amber .tick {
		border-color: rgba(255, 206, 140, 0.9);
	}

	.chassis.grade-off .cam-label {
		color: #e6e4dc;
		text-shadow: none;
	}

	.chassis.grade-off .tick {
		border-color: rgba(230, 228, 220, 0.85);
	}

	.cam-label {
		position: absolute;
		top: 9px;
		left: 12px;
		z-index: 2;
		font-size: 0.78rem;
		font-weight: 600;
		letter-spacing: 0.16em;
		text-transform: uppercase;
		color: #dff3c8;
		text-shadow: 0 0 6px rgba(140, 210, 90, 0.7);
		pointer-events: none;
	}

	.tick {
		position: absolute;
		z-index: 2;
		width: 16px;
		height: 16px;
		border: 2px solid rgba(214, 232, 186, 0.85);
		pointer-events: none;
	}

	.tick-tl { top: 8px; left: 8px; border-right: 0; border-bottom: 0; }
	.tick-tr { top: 8px; right: 8px; border-left: 0; border-bottom: 0; }
	.tick-bl { bottom: 8px; left: 8px; border-right: 0; border-top: 0; }
	.tick-br { bottom: 8px; right: 8px; border-left: 0; border-top: 0; }

	.camera-status {
		position: absolute;
		inset: 0;
		z-index: 3;
		display: flex;
		align-items: center;
		justify-content: center;
		color: #dff3c8;
		background: rgba(0, 0, 0, 0.4);
	}

	.status-plate {
		flex: 0 0 56px;
		height: 56px;
		display: flex;
		align-items: center;
	}

	.status-rail {
		display: flex;
		align-items: center;
		gap: 7rem;
		width: 100%;
		min-width: 0;
		/* 16px screws sit 7px in; 72px leaves the same clearance on both sides. */
		padding: 0 72px;
	}

	.status-group {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		min-width: 0;
	}

	.status-plate .plate-label {
		line-height: 1;
		transform: translateY(0.7px);
	}

	.status-group:first-child {
		flex: 1 1 auto;
	}

	.status-plate .wifi-bar {
		flex: 1 1 auto;
		width: auto;
	}

	.robot-page {
		flex: 1 1 auto;
		min-height: 0;
		width: 100%;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-areas: 'drive';
		align-items: center;
		justify-items: center;
		gap: 0.75rem 1rem;
		padding: 0.75rem 1rem 1rem;
		overflow: auto;
		max-height: calc(100vh - 3.25rem);
	}

	.robot-page:not(.signed-in) .chassis {
		display: contents;
	}

	.signed-in {
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
		grid-template-areas: none;
		place-items: center;
		overflow: hidden;
		padding: 8px;
		background: #050605;
		font-family: Bahnschrift, 'Segoe UI', sans-serif;
	}

	.signed-in .chassis {
		box-sizing: border-box;
		width: 1444px;
		height: 748px;
		padding: 0 16px 16px;
		display: grid;
		grid-template-columns: 300px minmax(0, 1fr) 300px;
		grid-template-rows: 48px minmax(0, 1fr);
		grid-template-areas:
			'name name name'
			'soft camera drive';
		column-gap: 14px;
		border-radius: 8px;
		background: #1a1c19;
		color: #c5cebc;
		box-shadow:
			inset 0 0 0 1px #3a3e36,
			0 18px 36px rgba(0, 0, 0, 0.55);
		zoom: min(1.2, (100vw - 16rem - 32px) / 1444px, (100vh - 3.25rem - 24px) / 748px);
	}

	.soft-panel {
		grid-area: soft;
		min-width: 0;
		min-height: 0;
		width: auto;
		align-self: stretch;
		display: grid;
		grid-template-rows: minmax(0, 1fr) 168px 112px;
		gap: 12px;
	}

	.nameplate {
		grid-area: name;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 0 18px;
		letter-spacing: 0.18em;
		font-size: 15px;
		font-weight: 600;
		text-transform: uppercase;
		color: #b7c2ae;
	}

	.marks {
		width: 16px;
		height: 14px;
		background:
			linear-gradient(108deg, transparent 0 35%, #8d9784 35% 52%, transparent 52%) left center / 7px 14px no-repeat,
			linear-gradient(108deg, transparent 0 35%, #8d9784 35% 52%, transparent 52%) right center / 7px 14px no-repeat;
	}

	.plate {
		position: relative;
		min-height: 0;
		border-radius: 3px;
		background: linear-gradient(#2a2c29, #2a2d29);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.18),
			inset 0 0 0 1px #2c312a,
			0 2px 0 rgba(0, 0, 0, 0.45),
			0 5px 8px rgba(0, 0, 0, 0.35);
	}

	.screw {
		position: absolute;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		z-index: 4;
		background: radial-gradient(circle at 34% 30%, #8e8a82, #5c5954 28%, #3a3834 58%, #1a1c1a 84%);
		box-shadow:
			inset 0 0 0 1px #141614,
			inset 0 -3px 3px rgba(0, 0, 0, 0.45),
			0 1px 1px rgba(0, 0, 0, 0.55);
	}

	.screw::after {
		content: '';
		position: absolute;
		left: 2px;
		right: 2px;
		top: 7px;
		height: 2px;
		border-radius: 1px;
		background: #161814;
		transform: rotate(28deg);
		box-shadow: 0 1px 0 rgba(255, 255, 255, 0.28);
	}

	.screw-tl { top: 7px; left: 7px; }
	.screw-tr { top: 7px; right: 7px; }
	.screw-bl { bottom: 7px; left: 7px; }
	.screw-br { bottom: 7px; right: 7px; }
	.screw-mid { top: 50%; margin-top: -8px; }
	.screw-left { left: 7px; }
	.screw-right { right: 7px; }

	.plate-label {
		text-align: center;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.18em;
		text-transform: uppercase;
		color: #8d9784;
	}

	.trim-plate {
		height: 100%;
		display: flex;
		flex-direction: column;
		justify-content: center;
		padding: 22px 12px 12px;
	}

	.reboot-plate {
		display: grid;
		place-items: center;
		height: 100%;
		padding: 18px 22px;
	}

	.map-plate {
		display: flex;
		justify-content: center;
		align-items: center;
		height: 100%;
		padding: 14px 16px;
	}

	.map-well {
		position: relative;
		width: 132px;
		height: 132px;
		border-radius: 50%;
		overflow: hidden;
		background: #071007;
		box-shadow:
			inset 0 0 0 8px #0c0e0c,
			inset 0 0 0 9px #2a2e28,
			inset 0 16px 24px rgba(0, 0, 0, 0.65);
	}

	.map-wedge {
		position: absolute;
		inset: 8%;
		z-index: 2;
		pointer-events: none;
	}

	.map-wedge path {
		fill: rgba(255, 255, 255, 0.18);
		stroke: rgba(255, 255, 255, 0.92);
		stroke-width: 1.4;
		stroke-linejoin: round;
	}

	.map-wedge circle {
		fill: #fff;
	}

	.cam-plate {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		justify-content: flex-end;
		height: 100%;
		padding: 24px 22px 36px;
	}

	.cam-plate > .plate-label {
		position: absolute;
		top: 7px;
		left: 26px;
		right: 26px;
		height: 16px;
		display: grid;
		place-items: center;
		line-height: 1;
	}

	.cam-controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
		width: 100%;
	}

	.grade-row {
		display: flex;
		flex-direction: column;
		gap: 8px;
		flex: 0 0 auto;
	}

	.grade-key {
		appearance: none;
		flex: 0 0 auto;
		width: 56px;
		height: 46px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 2px;
		font: inherit;
		font-size: 13px;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #2a2418;
		cursor: pointer;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.16), transparent 29%),
			radial-gradient(ellipse at 50% 42%, #ad8e6a 0%, #775c46 58%, #46372b 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.1),
			inset 0 -8px 12px rgba(22, 16, 9, 0.52),
			0 0 3px rgba(255, 190, 110, 0.04),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.grade-key.on {
		color: #2a2418;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.5), transparent 36%),
			radial-gradient(ellipse at 50% 42%, #fff8ea 0%, #f0d2a0 62%, #c49a62 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.35),
			0 0 8px rgba(255, 196, 120, 0.28),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.grade-key:focus-visible {
		outline: 1px solid #c5c9ce;
		outline-offset: 3px;
	}

	.ptz {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		flex: 0 0 auto;
	}

	.cam-pad {
		display: grid;
		grid-template-columns: repeat(3, 36px);
		grid-template-areas: '. up .' 'left home right' '. down .';
		gap: 6px;
	}

	.pad-btn {
		appearance: none;
		width: 36px;
		height: 36px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 2px;
		display: grid;
		place-items: center;
		font: inherit;
		font-size: 14px;
		font-weight: 700;
		line-height: 1;
		color: #2a2418;
		cursor: default;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.5), transparent 36%),
			radial-gradient(ellipse at 50% 42%, #fff8ea 0%, #f0d2a0 62%, #c49a62 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.35),
			0 0 8px rgba(255, 200, 130, 0.22),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.pad-btn.up { grid-area: up; }
	.pad-btn.left { grid-area: left; }
	.pad-btn.home { grid-area: home; }
	.pad-btn.right { grid-area: right; }
	.pad-btn.down { grid-area: down; }

	.pad-btn i {
		width: 0;
		height: 0;
		border-style: solid;
	}

	.pad-btn.up i {
		border-width: 0 5px 7px;
		border-color: transparent transparent #2a2418;
	}

	.pad-btn.down i {
		border-width: 7px 5px 0;
		border-color: #2a2418 transparent transparent;
	}

	.pad-btn.left i {
		border-width: 5px 7px 5px 0;
		border-color: transparent #2a2418 transparent transparent;
	}

	.pad-btn.right i {
		border-width: 5px 0 5px 7px;
		border-color: transparent transparent transparent #2a2418;
	}

	.pad-btn.home i {
		width: 8px;
		height: 8px;
		border: 0;
		border-radius: 50%;
		background: #2a2418;
	}

	.pad-btn.aim {
		cursor: pointer;
		touch-action: none;
	}

	.pad-btn.aim:disabled {
		cursor: default;
	}

	.pad-btn.aim:focus-visible {
		outline: 1px solid #c5c9ce;
		outline-offset: 3px;
	}

	.pad-btn.aim:active:not(:disabled) {
		transform: translateY(1px);
	}

	.pad-btn.cal {
		font-size: 11px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.aim-row {
		display: flex;
		gap: 6px;
		justify-content: center;
	}

	.hold-station {
		grid-area: body;
		min-width: 0;
		min-height: 0;
	}

	.hold-well {
		height: 100%;
		box-sizing: border-box;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
		padding: 8px 8px 10px;
	}

	.hold-tag {
		text-align: center;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.16em;
		text-transform: uppercase;
		color: #8d9784;
	}

	.hold-track {
		position: relative;
		flex: 0 0 auto;
		height: 8.4rem;
	}

	.hold-groove,
	.hold-notch,
	.hold-cap {
		pointer-events: none;
	}

	.hold-track::before {
		content: '';
		position: absolute;
		top: 4%;
		bottom: 4%;
		left: 50%;
		width: 31px;
		transform: translateX(-50%);
		background-repeat: no-repeat;
		background-image:
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c);
		background-size: 100% 1px;
		background-position: center 0, center 20%, center 40%, center 60%, center 80%, center 100%;
		pointer-events: none;
	}

	.hold-groove {
		position: absolute;
		top: 4%;
		bottom: 4%;
		left: 50%;
		width: 6px;
		transform: translateX(-50%);
		border-radius: 1px;
		background: #060706;
		box-shadow:
			inset 0 1px 2px rgba(0, 0, 0, 0.92),
			0 1px 0 rgba(255, 255, 255, 0.04),
			0 0 0 1px rgba(0, 0, 0, 0.72);
	}

	.hold-notch {
		position: absolute;
		z-index: 1;
		left: 50%;
		top: 50%;
		width: 36px;
		height: 2px;
		margin: -1px 0 0 -18px;
		background: #1c201c;
	}

	.hold-cap {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 40px;
		height: 23px;
		margin: -11.5px 0 0 -20px;
	}

	.hold-slider {
		position: absolute;
		z-index: 1;
		left: 50%;
		top: 50%;
		width: 8.4rem;
		height: 2.4rem;
		margin: 0;
		opacity: 0;
		cursor: ns-resize;
		transform: translate(-50%, -50%) rotate(-90deg);
		touch-action: none;
	}

	.hold-read {
		text-align: center;
		font-variant-numeric: tabular-nums;
		font-size: 13px;
		font-weight: 600;
		color: #9aa690;
	}

	.wifi-bar {
		flex: 1 1 auto;
		display: flex;
		gap: 0.28rem;
		height: 0.85rem;
		padding: 0.18rem;
		border-radius: 0.3rem;
		background: linear-gradient(#1a1e1a, #101210);
		box-shadow:
			inset 0 0 0 1px #4a5158,
			inset 0 3px 5px rgba(0, 0, 0, 0.45);
	}

	.wifi-seg {
		flex: 1 1 0;
		align-self: stretch;
		border-radius: 0.12rem;
		background: radial-gradient(circle at 50% 30%, #3a4046, #141618 72%);
		box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.75);
	}

	.wifi-seg.on {
		background: radial-gradient(circle at 50% 30%, #e9fff3, #49d684 45%, #1b6b3a 85%);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.65),
			0 0 6px rgba(73, 214, 132, 0.6);
	}

	.wifi-bar.low .wifi-seg.on {
		background: radial-gradient(circle at 50% 30%, #ffe4e0, #e24b3c 45%, #8a1a14 85%);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.65),
			0 0 6px rgba(226, 75, 60, 0.6);
	}

	.charge-block {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.2rem;
	}

	.charge-lamp {
		width: 1.35rem;
		height: 1.35rem;
		flex: 0 0 auto;
		border-radius: 50%;
		display: grid;
		place-items: center;
		background: linear-gradient(#1a1e1a, #101210);
		box-shadow:
			inset 0 0 0 1px #4a5158,
			inset 0 3px 4px rgba(0, 0, 0, 0.45);
	}

	.charge-lens {
		width: 0.78rem;
		height: 0.78rem;
		border-radius: 50%;
		background: radial-gradient(circle at 35% 30%, #4a5158, #141618 72%);
		box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.75);
	}

	.charge-lamp.lit .charge-lens {
		background: radial-gradient(circle at 35% 30%, #e9fff3, #49d684 42%, #1b6b3a 80%);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.75),
			0 0 8px rgba(73, 214, 132, 0.75);
	}

	.camera-col {
		grid-area: camera;
		justify-self: stretch;
		align-self: stretch;
		min-width: 0;
		min-height: 0;
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.camera-fit {
		flex: 1 1 auto;
		min-width: 0;
		min-height: 0;
		width: 100%;
		display: flex;
		align-items: stretch;
		justify-content: center;
	}

	.drive-panel {
		grid-area: drive;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		justify-self: center;
		align-self: center;
		gap: 0.45rem;
		width: 11.4rem;
	}

	.signed-in .drive-panel {
		width: auto;
		min-width: 0;
		min-height: 0;
		align-self: stretch;
		justify-self: stretch;
		display: grid;
		grid-template-rows: minmax(0, 1fr) 228px;
		gap: 12px;
	}

	.drive-stack {
		min-height: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 22px 16px 14px;
	}

	.lamp-row {
		display: flex;
		justify-content: center;
		gap: 8px;
		width: 100%;
		margin-top: 22px;
	}

	.lamp-row .lamp-key {
		flex: 0 0 auto;
		width: 64px;
		height: 48px;
		font-size: 11px;
		letter-spacing: 0.12em;
	}

	.lamp-key {
		appearance: none;
		width: 86px;
		height: 68px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 2px;
		display: grid;
		place-items: center;
		font: inherit;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: #2a2418;
		cursor: pointer;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.55), transparent 32%),
			radial-gradient(ellipse at 50% 42%, #fff8ea 0%, #f3d7a4 58%, #c8a066 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.45),
			inset 0 -10px 14px rgba(90, 60, 20, 0.28),
			0 0 12px rgba(255, 210, 140, 0.28),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.lamp-key.center-key {
		align-self: center;
		width: 64px;
		height: 48px;
		font-size: 11px;
		letter-spacing: 0.12em;
	}

	.lamp-key.reboot-key {
		width: auto;
		min-width: 7.6rem;
		padding: 0 0.9rem;
	}

	.lamp-key.quiet {
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.16), transparent 29%),
			radial-gradient(ellipse at 50% 42%, #ad8e6a 0%, #775c46 58%, #46372b 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.1),
			inset 0 -10px 14px rgba(22, 16, 9, 0.52),
			0 0 3px rgba(255, 190, 110, 0.04),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.lamp-key.hot,
	.lamp-key.live {
		color: #2a2418;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.5), transparent 36%),
			radial-gradient(ellipse at 50% 42%, #fff8ea 0%, #f0d2a0 62%, #c49a62 100%);
		box-shadow:
			inset 0 0 0 1px rgba(255, 255, 255, 0.35),
			0 0 8px rgba(255, 196, 120, 0.28),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.lamp-key.warn {
		color: #3a1410;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.42), transparent 34%),
			radial-gradient(ellipse at 50% 42%, #ffd0c8 0%, #e15a4e 46%, #9a2820 100%);
		box-shadow:
			inset 0 0 12px rgba(255, 255, 255, 0.28),
			inset 0 0 0 1px rgba(255, 255, 255, 0.28),
			0 0 14px rgba(210, 60, 40, 0.45),
			0 2px 3px rgba(0, 0, 0, 0.4);
	}

	.lamp-key:disabled {
		cursor: default;
	}

	.lamp-key:focus-visible {
		outline: 1px solid #c5c9ce;
		outline-offset: 3px;
	}

	.lamp-key:active:not(:disabled),
	.reboot-key:disabled {
		transform: translateY(1px);
	}

	.drive-note {
		max-width: 11rem;
		text-align: center;
	}

	.deck {
		display: grid;
		grid-template-columns: 4.4rem minmax(4.6rem, 1fr) 4.4rem;
		grid-template-areas:
			'fl body fr'
			'rl body rr';
		column-gap: 0.3rem;
		row-gap: 0.4rem;
		margin-top: 0.35rem;
	}

	.station-fl {
		grid-area: fl;
	}

	.station-fr {
		grid-area: fr;
	}

	.station-rl {
		grid-area: rl;
	}

	.station-rr {
		grid-area: rr;
	}

	.trim-station {
		text-align: center;
		min-width: 0;
	}

	.trim-well {
		position: relative;
		width: 3.25rem;
		height: 5.6rem;
		margin: 0.15rem auto 0.2rem;
	}

	.trim-groove,
	.trim-center,
	.trim-cap {
		pointer-events: none;
	}

	.trim-well::before {
		content: '';
		position: absolute;
		top: 8%;
		bottom: 8%;
		left: 50%;
		width: 31px;
		transform: translateX(-50%);
		background-repeat: no-repeat;
		background-image:
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c);
		background-size: 100% 1px;
		background-position: center 0, center 20%, center 40%, center 60%, center 80%, center 100%;
		pointer-events: none;
	}

	.trim-groove {
		position: absolute;
		top: 8%;
		bottom: 8%;
		left: 50%;
		width: 6px;
		transform: translateX(-50%);
		border-radius: 1px;
		background: #060706;
		box-shadow:
			inset 0 1px 2px rgba(0, 0, 0, 0.92),
			0 1px 0 rgba(255, 255, 255, 0.04),
			0 0 0 1px rgba(0, 0, 0, 0.72);
	}

	.trim-center {
		position: absolute;
		z-index: 1;
		left: 50%;
		top: 50%;
		width: 36px;
		height: 2px;
		margin: -1px 0 0 -18px;
		background: #1c201c;
	}

	.trim-cap {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 40px;
		height: 23px;
		margin: -11.5px 0 0 -20px;
	}

	.soft-vslider {
		position: absolute;
		z-index: 1;
		left: 50%;
		top: 50%;
		width: 5.6rem;
		height: 3.25rem;
		margin: 0;
		opacity: 0;
		cursor: ns-resize;
		transform: translate(-50%, -50%) rotate(-90deg);
		touch-action: none;
	}

	.sticks {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.45rem;
		flex: 0 0 auto;
	}

	.drive-pad {
		width: 8.5rem;
		height: 8.5rem;
		position: relative;
		flex: 0 0 auto;
		touch-action: none;
	}

	.drive-pad:not(.strafe-pad) {
		width: 10.5rem;
		height: 10.5rem;
	}

	.strafe-pad {
		height: 3.5rem;
		background: transparent;
		box-shadow: none;
	}

	.strafe-pad::before {
		content: '';
		position: absolute;
		left: 10%;
		right: 10%;
		top: 50%;
		height: 17px;
		margin-top: -8.5px;
		background-repeat: no-repeat;
		background-image:
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c),
			linear-gradient(#1c201c, #1c201c);
		background-size: 1px 100%;
		background-position: 0 center, 20% center, 40% center, 60% center, 80% center, 100% center;
		pointer-events: none;
	}

	.strafe-pad::after {
		content: '';
		position: absolute;
		left: 50%;
		top: 50%;
		width: 2px;
		height: 22px;
		margin: -11px 0 0 -1px;
		background: #1c201c;
		pointer-events: none;
	}

	.drive-pad :global(.joystick) {
		opacity: 0 !important;
	}

	.stick-cross,
	.stick-groove,
	.stick-cap {
		pointer-events: none;
	}

	.stick-cross {
		position: absolute;
		inset: 16%;
		background:
			linear-gradient(#2a2c2b, #2a2c2b) center / 2px 100% no-repeat,
			linear-gradient(#2a2c2b, #2a2c2b) center / 100% 2px no-repeat;
	}

	.joy-flange,
	.ring,
	.knob {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		pointer-events: none;
	}

	.joy-flange {
		width: 148px;
		height: 148px;
		border-radius: 4px;
		background: linear-gradient(165deg, #1c1e1c, #101210 62%, #0c0e0c);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.12),
			inset 0 0 0 1px #080908,
			0 2px 0 rgba(0, 0, 0, 0.45),
			0 4px 6px rgba(0, 0, 0, 0.4);
	}

	.joy-screw-tl,
	.joy-screw-tr,
	.joy-screw-bl,
	.joy-screw-br {
		pointer-events: none;
	}

	.joy-screw-tl { top: calc((100% - 148px) / 2 + 7px); left: calc((100% - 148px) / 2 + 7px); }
	.joy-screw-tr { top: calc((100% - 148px) / 2 + 7px); right: calc((100% - 148px) / 2 + 7px); }
	.joy-screw-bl { bottom: calc((100% - 148px) / 2 + 7px); left: calc((100% - 148px) / 2 + 7px); }
	.joy-screw-br { bottom: calc((100% - 148px) / 2 + 7px); right: calc((100% - 148px) / 2 + 7px); }

	.ring {
		border-radius: 50%;
		background:
			radial-gradient(circle at 40% 36%, rgba(255, 255, 255, 0.16), transparent 42%),
			radial-gradient(
				circle at 50% 50%,
				transparent 58%,
				#121412 61%,
				#4a4c48 69%,
				#1a1c1a 78%,
				#303230 86%,
				#0a0c0a 100%
			);
	}

	.ring-1 {
		z-index: 1;
		width: 115px;
		height: 115px;
		filter: drop-shadow(0 2px 2px rgba(0, 0, 0, 0.45));
	}
	.ring-2 { z-index: 2; width: 88px; height: 88px; }
	.ring-3 { z-index: 3; width: 63px; height: 63px; }

	.knob {
		z-index: 4;
		width: 45px;
		height: 45px;
		border-radius: 50%;
		background: radial-gradient(circle at 40% 36%, #6a6c68 0%, #343634 42%, #161816 78%, #0c0e0c 100%);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.35),
			0 0 0 1px #070807,
			0 3px 5px rgba(0, 0, 0, 0.55);
	}

	.stick-groove {
		position: absolute;
		left: 10%;
		right: 10%;
		top: 50%;
		height: 6px;
		margin-top: -3px;
		border-radius: 1px;
		background: #060706;
		box-shadow:
			inset 0 1px 2px rgba(0, 0, 0, 0.92),
			0 1px 0 rgba(255, 255, 255, 0.04),
			0 0 0 1px rgba(0, 0, 0, 0.72);
	}

	.stick-cap {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 23px;
		height: 40px;
		margin: -20px 0 0 -11.5px;
	}

	.trim-cap,
	.hold-cap,
	.stick-cap {
		z-index: 2;
		border-radius: 3px;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.35), transparent 23% 73%, rgba(0, 0, 0, 0.42)),
			linear-gradient(90deg, rgba(0, 0, 0, 0.2), transparent 22% 78%, rgba(0, 0, 0, 0.22)),
			repeating-linear-gradient(to bottom, #5a5c59 0 2px, #141614 2px 5px);
		box-shadow:
			0 3px 4px rgba(0, 0, 0, 0.5),
			inset 0 1px 0 rgba(255, 255, 255, 0.36),
			inset 0 -1px 2px rgba(0, 0, 0, 0.28),
			inset 0 0 0 1px #0b0d0b;
	}

	.strafe-pad .stick-cap {
		width: 23px;
		height: 40px;
		margin: -20px 0 0 -11.5px;
		background:
			linear-gradient(90deg, rgba(255, 255, 255, 0.35), transparent 23% 73%, rgba(0, 0, 0, 0.42)),
			linear-gradient(180deg, rgba(255, 255, 255, 0.14), transparent 30% 72%, rgba(0, 0, 0, 0.22)),
			repeating-linear-gradient(to right, #5a5c59 0 2px, #141614 2px 5px);
	}

	.soft-trim-value {
		font-variant-numeric: tabular-nums;
		font-size: 13px;
		font-weight: 600;
		color: #9aa690;
	}
</style>
