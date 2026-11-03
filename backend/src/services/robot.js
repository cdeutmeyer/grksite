import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Router } from 'express';
import { db } from '../db.js';
import { requireUser, userFromCookie } from './auth.js';
import { stopRobotCamera } from './robotCamera.js';

const execFileAsync = promisify(execFile);

const PIN = 17;
const PRESCALE = 121;
const PERIOD_US = 1e6 / (25_000_000 / (4096 * (PRESCALE + 1)));

// Factory rest is 1500 µs. The center screw on each servo is set to match it.
// Channels: 0 rear driver, 1 rear passenger, 2 front passenger, 3 front driver.
// Driver-side wheels are flipped so slider forward matches the passenger side.
// Soft trim is a saved per-wheel offset, in percent of full throw, added in
// that wheel's forward direction. The page sends the same limit.
const STOP_US = 1500;
const DIRECTION = [-1, 1, 1, -1];
const SOFT_TRIM_LIMIT = 20;
const speeds = [0, 0, 0, 0];
const softTrims = [0, 0, 0, 0];

// SG90 pan and tilt on the next two terminals after the drive wheels.
// Signs flip a backwards horn. Center is the saved home pulse.
// Pan has no mechanical stop, so the sweep is limited in software.
const PAN_CHANNEL = 4;
const TILT_CHANNEL = 5;
const PAN_SIGN = -1;
const TILT_SIGN = -1;
const AIM_STEP = 2;
const PAN_LIMIT_DEG = 180;
// A full turn on this pan servo is the usual 500–2500 µs map.
const PAN_FULL_TURN_US = 2000;
const PAN_US_PER_DEG = PAN_FULL_TURN_US / 360;
const PAN_MIN_US = 500;
const PAN_MAX_US = 2500;
let aim = { pan: 0, tilt: 0 };
let aimCenter = { pan: STOP_US, tilt: STOP_US };

db.exec(`
	CREATE TABLE IF NOT EXISTS robot_soft_trim (
		channel INTEGER PRIMARY KEY,
		value INTEGER NOT NULL
	) STRICT;
`);

const listSoftTrim = db.prepare('SELECT channel, value FROM robot_soft_trim ORDER BY channel');
const upsertSoftTrim = db.prepare(`
	INSERT INTO robot_soft_trim (channel, value)
	VALUES (?, ?)
	ON CONFLICT(channel) DO UPDATE SET value = excluded.value
`);

db.exec(`
	CREATE TABLE IF NOT EXISTS robot_aim_center (
		axis TEXT PRIMARY KEY,
		value INTEGER NOT NULL
	) STRICT;
`);

const listAimCenter = db.prepare('SELECT axis, value FROM robot_aim_center');
const upsertAimCenter = db.prepare(`
	INSERT INTO robot_aim_center (axis, value)
	VALUES (?, ?)
	ON CONFLICT(axis) DO UPDATE SET value = excluded.value
`);

db.exec(`
	CREATE TABLE IF NOT EXISTS robot_aim_pose (
		axis TEXT PRIMARY KEY,
		value INTEGER NOT NULL
	) STRICT;
`);

const listAimPose = db.prepare('SELECT axis, value FROM robot_aim_pose');
const upsertAimPose = db.prepare(`
	INSERT INTO robot_aim_pose (axis, value)
	VALUES (?, ?)
	ON CONFLICT(axis) DO UPDATE SET value = excluded.value
`);

let servoChain = Promise.resolve();
const pendingTicks = new Map();
let servoWriting = false;
let drainDone = Promise.resolve();
let driver = null;
let driverReady = null;
let aimRestored = false;

const clients = new Set();

const MIN_US = 1000;
const MAX_US = 2000;
// Same distance either side of rest, so a slider percent is the same speed
// on either wheel. With a 1500 µs rest this is 500 µs, out to 1000 and 2000.
const FULL_US = Math.min(MAX_US - STOP_US, STOP_US - MIN_US);
// SG90 travel is wider than the wheel window. 500–2400 µs is the full sweep.
const AIM_MIN_US = 500;
const AIM_MAX_US = 2400;

export function pulseUsForSpeed(channel, speed, trim = 0) {
	const forward = Math.max(-100, Math.min(100, speed + trim));
	const commanded = forward * DIRECTION[channel];
	const pulse = Math.round(STOP_US + (commanded / 100) * FULL_US);
	return Math.max(MIN_US, Math.min(MAX_US, pulse));
}

function clampAim(value) {
	return Math.max(-100, Math.min(100, Math.round(value)));
}

function clampAimPulse(pulse) {
	return Math.max(AIM_MIN_US, Math.min(AIM_MAX_US, Math.round(pulse)));
}

// Tilt still uses the SG90 window. Position ±100 runs out to either pulse end.
export function pulseUsForAim(position, centerUs = STOP_US, sign = 1) {
	const center = clampAimPulse(centerUs);
	const directed = clampAim(position) * (sign < 0 ? -1 : 1);
	const span = directed >= 0 ? AIM_MAX_US - center : center - AIM_MIN_US;
	return Math.round(center + (directed / 100) * span);
}

// Pan position ±100 is ±180° from the saved center, and it stops there.
export function panPulseUs(position, centerUs = STOP_US, sign = 1) {
	const center = Math.round(centerUs);
	const degrees = (clampAim(position) / 100) * PAN_LIMIT_DEG * (sign < 0 ? -1 : 1);
	const pulse = Math.round(center + degrees * PAN_US_PER_DEG);
	return Math.max(PAN_MIN_US, Math.min(PAN_MAX_US, pulse));
}

export function panPositionForPulse(pulse, centerUs = STOP_US, sign = 1) {
	const degrees = (Math.round(pulse) - Math.round(centerUs)) / PAN_US_PER_DEG;
	const position = ((degrees * (sign < 0 ? -1 : 1)) / PAN_LIMIT_DEG) * 100;
	return clampAim(position);
}

// The pose on the wire becomes the new zero. Home and a fresh sweep start there.
export function nextAimCenter(centerUs, position, sign = { pan: 1, tilt: 1 }) {
	return {
		pan: panPulseUs(position.pan, centerUs.pan, sign.pan),
		tilt: pulseUsForAim(position.tilt, centerUs.tilt, sign.tilt)
	};
}

function parseAimDir(value) {
	if (value == null) return 0;
	const dir = Number(value);
	if (dir !== -1 && dir !== 0 && dir !== 1) return null;
	return dir;
}

// Each message steps a few percent. Home is a slow return, not a jump.
export function stepTowardZero(value, step = AIM_STEP) {
	const current = clampAim(value);
	if (current > 0) return Math.max(0, current - step);
	if (current < 0) return Math.min(0, current + step);
	return 0;
}

export function nextAim(current, msg, step = AIM_STEP) {
	const panDir = parseAimDir(msg?.pan);
	const tiltDir = parseAimDir(msg?.tilt);
	if (panDir == null || tiltDir == null) return null;
	if (panDir === 0 && tiltDir === 0) return null;
	return {
		pan: Math.max(-100, Math.min(100, current.pan + panDir * step)),
		tilt: Math.max(-100, Math.min(100, current.tilt + tiltDir * step))
	};
}

// X-pattern mecanum. forward +1 is forward, strafe +1 is right, rotate +1 is clockwise.
// Order is channels 0–3: rear driver, rear passenger, front passenger, front driver.
export function mecanumSpeeds(forward, strafe, rotate) {
	const mixed = [
		forward - strafe + rotate,
		forward + strafe - rotate,
		forward - strafe - rotate,
		forward + strafe + rotate
	];
	const peak = Math.max(1, ...mixed.map((value) => Math.abs(value)));
	return mixed.map((value) => Math.round((value / peak) * 100));
}

function ticksForPulse(pulseUs) {
	return Math.round((pulseUs / PERIOD_US) * 4096);
}

function enqueueServo(task) {
	const run = servoChain.then(task, task);
	servoChain = run.then(
		() => {},
		() => {}
	);
	return run;
}

function startDriver() {
	if (driverReady) return driverReady;
	const script = fileURLToPath(new URL('./pca9685.py', import.meta.url));
	const child = spawn('python3', ['-u', script], { stdio: ['pipe', 'pipe', 'pipe'] });
	const lines = createInterface({ input: child.stdout });
	const waiters = [];

	function settle(response) {
		const waiter = waiters.shift();
		if (waiter) waiter(response);
	}

	child.stderr.on('data', (buf) => {
		const text = buf.toString().trim();
		if (text) console.error(text);
	});
	lines.on('line', (line) => settle(line));
	child.on('error', (err) => {
		if (driver?.child === child) {
			driver = null;
			driverReady = null;
		}
		for (const waiter of waiters.splice(0)) waiter(`err ${err.message}`);
	});
	child.on('exit', () => {
		if (driver?.child === child) {
			driver = null;
			driverReady = null;
		}
		for (const waiter of waiters.splice(0)) waiter('err driver exited');
	});
	driver = {
		child,
		send(line) {
			return new Promise((resolve, reject) => {
				if (child.exitCode != null || !child.stdin.writable) {
					reject(new Error('err driver exited'));
					return;
				}
				waiters.push((response) => {
					if (response.startsWith('err')) reject(new Error(response));
					else resolve(response);
				});
				try {
					child.stdin.write(`${line}\n`);
				} catch (err) {
					waiters.pop();
					reject(err);
				}
			});
		}
	};
	driverReady = new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error('servo driver did not start'));
		}, 3000);
		waiters.push((response) => {
			clearTimeout(timer);
			if (response === 'ready') resolve();
			else {
				child.kill();
				reject(new Error(response));
			}
		});
	}).catch((err) => {
		if (driver?.child === child) {
			driver = null;
			driverReady = null;
		}
		throw err;
	});
	driverReady.then(() => {
		if (aimRestored) return;
		aimRestored = true;
		settleAim();
	}).catch(() => {});
	return driverReady;
}

async function writeTicks(channel, ticks) {
	await startDriver();
	if (!driver) throw new Error('err driver exited');
	await driver.send(`W ${channel} ${ticks}`);
}

async function drainServo() {
	while (pendingTicks.size) {
		const batch = [...pendingTicks.entries()];
		pendingTicks.clear();
		for (const [channel, ticks] of batch) {
			try {
				await writeTicks(channel, ticks);
			} catch (err) {
				console.error(err);
			}
		}
	}
	if (pendingTicks.size) {
		await drainServo();
		return;
	}
	servoWriting = false;
}

function commandSpeed(channel, speed) {
	const pulseUs = pulseUsForSpeed(channel, speed, softTrims[channel]);
	pendingTicks.set(channel, ticksForPulse(pulseUs));
	speeds[channel] = speed;
	if (!servoWriting) {
		servoWriting = true;
		drainDone = drainServo();
	}
	return wheelState(channel);
}

function commandSpeeds(values) {
	for (let channel = 0; channel < speeds.length; channel += 1) {
		pendingTicks.set(
			channel,
			ticksForPulse(pulseUsForSpeed(channel, values[channel], softTrims[channel]))
		);
		speeds[channel] = values[channel];
	}
	if (!servoWriting) {
		servoWriting = true;
		drainDone = drainServo();
	}
}

function commandAim(next, force = false) {
	const panPulse = panPulseUs(next.pan, aimCenter.pan, PAN_SIGN);
	const pan = panPositionForPulse(panPulse, aimCenter.pan, PAN_SIGN);
	const tilt = clampAim(next.tilt);
	const changed = pan !== aim.pan || tilt !== aim.tilt;
	if (force || pan !== aim.pan) {
		aim.pan = pan;
		pendingTicks.set(PAN_CHANNEL, ticksForPulse(panPulse));
	}
	if (force || tilt !== aim.tilt) {
		aim.tilt = tilt;
		pendingTicks.set(TILT_CHANNEL, ticksForPulse(pulseUsForAim(aim.tilt, aimCenter.tilt, TILT_SIGN)));
	}
	if (changed) rememberPose();
	if ((force || changed) && !servoWriting && pendingTicks.size) {
		servoWriting = true;
		drainDone = drainServo();
	}
}

let aimReturn = null;

function stopAimReturn() {
	if (!aimReturn) return;
	clearInterval(aimReturn);
	aimReturn = null;
}

function aimReturnTick() {
	commandAim({
		pan: stepTowardZero(aim.pan),
		tilt: stepTowardZero(aim.tilt)
	});
	if (aim.pan !== 0 || aim.tilt !== 0) return;
	stopAimReturn();
	flushPose();
}

// Creep back to the calibrated center at the same rate as holding a button.
function startAimReturn() {
	if (aimReturn) return;
	if (aim.pan === 0 && aim.tilt === 0) {
		commandAim({ pan: 0, tilt: 0 }, true);
		flushPose();
		return;
	}
	aimReturnTick();
	if (aim.pan === 0 && aim.tilt === 0) return;
	aimReturn = setInterval(aimReturnTick, 50);
	aimReturn.unref();
}

function wheelState(channel) {
	return {
		channel,
		speed: speeds[channel],
		pulseUs: pulseUsForSpeed(channel, speeds[channel], softTrims[channel])
	};
}

function servoState() {
	return {
		wheels: speeds.map((_, channel) => wheelState(channel)),
		softTrim: [...softTrims],
		aim: { pan: aim.pan, tilt: aim.tilt },
		aimCenter: { pan: aimCenter.pan, tilt: aimCenter.tilt }
	};
}

function parseSoftTrim(value) {
	const trim = Number(value);
	if (!Number.isInteger(trim) || trim < -SOFT_TRIM_LIMIT || trim > SOFT_TRIM_LIMIT) return null;
	return trim;
}

function parseSoftTrimUpdate(msg) {
	if (!Array.isArray(msg?.softTrim) || msg.softTrim.length !== softTrims.length) return null;
	const next = [];
	for (const value of msg.softTrim) {
		const trim = parseSoftTrim(value);
		if (trim == null) return null;
		next.push(trim);
	}
	return next;
}

function loadSoftTrims() {
	for (const row of listSoftTrim.all()) {
		const channel = Number(row.channel);
		const value = parseSoftTrim(row.value);
		if (!Number.isInteger(channel) || channel < 0 || channel >= softTrims.length || value == null) continue;
		softTrims[channel] = value;
	}
}

loadSoftTrims();

function loadAimCenter() {
	for (const row of listAimCenter.all()) {
		if (row.axis !== 'pan' && row.axis !== 'tilt') continue;
		const value = Number(row.value);
		if (!Number.isInteger(value)) continue;
		if (value >= AIM_MIN_US && value <= AIM_MAX_US) {
			aimCenter[row.axis] = value;
			continue;
		}
		// Older saves were a percent of the 1000–2000 µs wheel window.
		if (value < -100 || value > 100) continue;
		aimCenter[row.axis] = Math.round(STOP_US + (value / 100) * (MAX_US - STOP_US));
	}
}

function saveAimCenter(next) {
	upsertAimCenter.run('pan', next.pan);
	upsertAimCenter.run('tilt', next.tilt);
	aimCenter.pan = next.pan;
	aimCenter.tilt = next.tilt;
}

loadAimCenter();

const POSE_SAVE_MS = 300;
let poseTimer = null;
let poseDirty = false;

function loadAimPose() {
	for (const row of listAimPose.all()) {
		if (row.axis !== 'pan' && row.axis !== 'tilt') continue;
		const value = Number(row.value);
		if (!Number.isInteger(value) || value < -100 || value > 100) continue;
		aim[row.axis] = value;
	}
}

function flushPose() {
	if (poseTimer) {
		clearTimeout(poseTimer);
		poseTimer = null;
	}
	if (!poseDirty) return;
	poseDirty = false;
	upsertAimPose.run('pan', clampAim(aim.pan));
	upsertAimPose.run('tilt', clampAim(aim.tilt));
}

function rememberPose() {
	poseDirty = true;
	if (poseTimer) return;
	poseTimer = setTimeout(flushPose, POSE_SAVE_MS);
	poseTimer.unref();
}

loadAimPose();

function writeSavedAim() {
	commandAim({ pan: aim.pan, tilt: aim.tilt }, true);
}

function settleAim() {
	writeSavedAim();
}

function setSoftTrims(next) {
	let changed = false;
	for (let channel = 0; channel < softTrims.length; channel += 1) {
		if (softTrims[channel] === next[channel]) continue;
		upsertSoftTrim.run(channel, next[channel]);
		softTrims[channel] = next[channel];
		changed = true;
	}
	if (changed) commandSpeeds(speeds);
	return [...softTrims];
}

function parseChannel(value) {
	if (value == null) return 0;
	const channel = Number(value);
	if (!Number.isInteger(channel) || channel < 0 || channel >= speeds.length) return null;
	return channel;
}

function parseAxis(value) {
	const axis = Number(value);
	if (!Number.isFinite(axis)) return null;
	return Math.max(-1, Math.min(1, axis));
}

function parseSpeed(value) {
	const speed = Number(value);
	if (!Number.isInteger(speed) || speed < -100 || speed > 100) return null;
	return speed;
}

function parsePin(text) {
	const match = text.match(new RegExp(`^\\s*${PIN}:\\s+(\\S+)\\s+.*\\|\\s*(hi|lo)`, 'm'));
	if (!match) return null;
	const output = match[1] === 'op';
	const level = match[2] === 'hi' ? 1 : 0;
	return {
		pin: PIN,
		output,
		level,
		on: output && level === 0
	};
}

async function readPin() {
	const { stdout } = await execFileAsync('pinctrl', ['get', String(PIN)], { timeout: 2000 });
	const pin = parsePin(stdout);
	if (!pin) throw new Error('unrecognized gpio state');
	return pin;
}

async function writePin(on) {
	await execFileAsync('pinctrl', ['set', String(PIN), 'op', 'pn', on ? 'dl' : 'dh'], {
		timeout: 2000
	});
	return readPin();
}

export const robotRouter = Router();

robotRouter.post('/reboot', (req, res) => {
	if (!requireUser(req, res)) return;
	res.json({ ok: true });
	const timer = setTimeout(() => {
		shutdownRobot()
			.catch((err) => console.error(err))
			.finally(() => {
				execFile('sudo', ['-n', '/usr/sbin/reboot'], (err) => {
					if (err) console.error('reboot failed', err);
				});
			});
	}, 250);
	timer.unref();
});

robotRouter.get('/', async (req, res) => {
	if (!requireUser(req, res)) return;
	try {
		res.json(await readPin());
	} catch {
		res.status(500).json({ error: 'could not read GPIO 17' });
	}
});

robotRouter.get('/servo', async (req, res) => {
	if (!requireUser(req, res)) return;
	try {
		await startDriver();
		res.json(servoState());
	} catch {
		res.status(500).json({ error: 'could not start the servo driver' });
	}
});

robotRouter.put('/servo', async (req, res) => {
	if (!requireUser(req, res)) return;
	const channel = parseChannel(req.body?.channel);
	const speed = parseSpeed(req.body?.speed);
	if (channel == null) {
		res.status(400).json({ error: 'channel must be 0, 1, 2, or 3' });
		return;
	}
	if (speed == null) {
		res.status(400).json({ error: 'speed must be an integer from -100 to 100' });
		return;
	}
	try {
		await startDriver();
		res.json(commandSpeed(channel, speed));
	} catch {
		res.status(500).json({ error: 'could not set the servo' });
	}
});

const IDLE_MS = 30_000;
let relayOn = false;
let idleTimer = null;
let idleDeadline = 0;

function clearIdle() {
	clearTimeout(idleTimer);
	idleTimer = null;
	idleDeadline = 0;
}

// A drive event, including the page's repeat while a stick is held, pushes
// this deadline out. Quiet for IDLE_MS cuts the relay.
function touchIdle() {
	if (!relayOn || clients.size === 0) {
		clearIdle();
		return;
	}
	idleDeadline = Date.now() + IDLE_MS;
	if (idleTimer) return;
	const tick = () => {
		idleTimer = null;
		if (!relayOn || clients.size === 0) return;
		const wait = idleDeadline - Date.now();
		if (wait > 0) {
			idleTimer = setTimeout(tick, wait);
			idleTimer.unref();
			return;
		}
		enqueueServo(() => idleCutoff()).catch((err) => console.error(err));
	};
	idleTimer = setTimeout(tick, IDLE_MS);
	idleTimer.unref();
}

async function idleCutoff() {
	if (!relayOn || clients.size === 0 || Date.now() < idleDeadline) {
		if (relayOn && clients.size > 0) touchIdle();
		return;
	}
	try {
		stopAimReturn();
		flushPose();
		const state = await writePin(false);
		relayOn = false;
		clearIdle();
		commandSpeeds(speeds.map(() => 0));
		await drainDone;
		const notice = { ...state, idle: true };
		for (const socket of clients) socket.emit('relay', notice);
	} catch (err) {
		console.error(err);
		if (relayOn) touchIdle();
	}
}

async function applyRelay(on) {
	const state = await writePin(on);
	relayOn = Boolean(state.on);
	if (relayOn) {
		touchIdle();
		settleAim();
	} else clearIdle();
	return state;
}

async function releaseControls() {
	if (clients.size > 0) return;
	clearIdle();
	stopAimReturn();
	flushPose();
	await writePin(false);
	relayOn = false;
	if (clients.size > 0) return;
	commandSpeeds(speeds.map(() => 0));
	await drainDone;
}

export async function shutdownRobot() {
	clearIdle();
	stopRobotCamera();
	const open = [...clients];
	clients.clear();
	for (const socket of open) socket.disconnect(true);
	await enqueueServo(() => releaseControls());
}

async function sendState(socket) {
	const relay = await readPin();
	relayOn = Boolean(relay.on);
	if (relayOn) touchIdle();
	socket.emit('state', { relay, servo: servoState() });
}

export function attachRobot(io) {
	const nsp = io.of('/robot');
	nsp.use((socket, next) => {
		const user = userFromCookie(socket.handshake.headers.cookie);
		if (!user) {
			next(new Error('sign in required'));
			return;
		}
		socket.data.user = user;
		next();
	});

	nsp.on('connection', (socket) => {
		clients.add(socket);
		sendState(socket).catch((err) => {
			console.error(err);
			socket.emit('problem', { error: 'could not read the robot' });
		});

		socket.on('servo', (msg) => {
			const channel = parseChannel(msg?.channel);
			const speed = parseSpeed(msg?.speed);
			if (channel == null) {
				socket.emit('problem', { error: 'channel must be 0, 1, 2, or 3' });
				return;
			}
			if (speed == null) {
				socket.emit('problem', { error: 'speed must be an integer from -100 to 100' });
				return;
			}
			startDriver()
				.then(() => {
					socket.emit('servo', commandSpeed(channel, speed));
				})
				.catch(() => {
					socket.emit('problem', { error: 'could not set the servo' });
				});
		});

		socket.on('softTrim', (msg) => {
			const next = parseSoftTrimUpdate(msg);
			if (!next) {
				socket.emit('problem', { error: 'soft trim must be four integers from -20 to 20' });
				return;
			}
			const before = softTrims.join(',');
			let softTrim;
			try {
				softTrim = setSoftTrims(next);
			} catch (err) {
				console.error(err);
				socket.emit('problem', { error: 'could not set the soft trim' });
				return;
			}
			if (softTrim.join(',') === before) return;
			for (const client of clients) {
				if (client !== socket) client.emit('softTrim', { softTrim });
			}
			if (relayOn) touchIdle();
			startDriver().catch(() => {
				socket.emit('problem', { error: 'could not set the servo' });
			});
		});

		socket.on('aim', (msg) => {
			if (msg?.calibrate === true) {
				stopAimReturn();
				const nextCenter = nextAimCenter(aimCenter, aim, { pan: PAN_SIGN, tilt: TILT_SIGN });
				try {
					saveAimCenter(nextCenter);
				} catch (err) {
					console.error(err);
					socket.emit('problem', { error: 'could not save the camera center' });
					return;
				}
				commandAim({ pan: 0, tilt: 0 }, true);
				flushPose();
				if (relayOn) touchIdle();
				startDriver().catch(() => {
					socket.emit('problem', { error: 'could not aim the camera' });
				});
				return;
			}
			if (msg?.home === true) {
				startAimReturn();
				if (relayOn) touchIdle();
				startDriver().catch(() => {
					socket.emit('problem', { error: 'could not aim the camera' });
				});
				return;
			}
			const next = nextAim(aim, msg);
			if (!next) {
				socket.emit('problem', { error: 'aim pan and tilt must be -1, 0, or 1' });
				return;
			}
			stopAimReturn();
			commandAim(next);
			if (relayOn) touchIdle();
			startDriver().catch(() => {
				socket.emit('problem', { error: 'could not aim the camera' });
			});
		});

		socket.on('drive', (msg) => {
			const forward = parseAxis(msg?.forward);
			const strafe = parseAxis(msg?.strafe);
			const rotate = parseAxis(msg?.rotate);
			if (forward == null || strafe == null || rotate == null) {
				socket.emit('problem', { error: 'drive axes must be numbers from -1 to 1' });
				return;
			}
			startDriver()
				.then(() => {
					commandSpeeds(mecanumSpeeds(forward, strafe, rotate));
					if (relayOn) touchIdle();
				})
				.catch(() => {
					socket.emit('problem', { error: 'could not drive the robot' });
				});
		});

		socket.on('relay', (msg) => {
			if (typeof msg?.on !== 'boolean') {
				socket.emit('problem', { error: 'on must be true or false' });
				return;
			}
			enqueueServo(() => applyRelay(msg.on))
				.then((state) => socket.emit('relay', state))
				.catch(() => socket.emit('problem', { error: 'could not set the relay' }));
		});

		socket.on('disconnect', () => {
			clients.delete(socket);
			if (clients.size > 0) return;
			enqueueServo(() => releaseControls()).catch((err) => console.error(err));
		});
	});

	if (process.env.NODE_ENV === 'production') {
		enqueueServo(() => releaseControls()).catch((err) => console.error(err));
	}
}

robotRouter.put('/', async (req, res) => {
	if (!requireUser(req, res)) return;
	if (typeof req.body?.on !== 'boolean') {
		res.status(400).json({ error: 'on must be true or false' });
		return;
	}
	try {
		res.json(await enqueueServo(() => applyRelay(req.body.on)));
	} catch {
		res.status(500).json({ error: 'could not set GPIO 17' });
	}
});
